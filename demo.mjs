import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import solc from "solc";
import { createWalletClient, publicActions, parseEventLogs, http, erc20Abi } from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSicClient, hashPayload } from "sic-escrow-mcp";
import { fulfill } from "./fulfill.mjs";
import { scriptedAgent } from "./agents.mjs";
import { taskTools } from "./tools.mjs";

if (process.argv.length === 2) {
  console.log(
    "Dry run: post -> claim -> submit -> accept. No RPC or keys used.",
  );
  process.exit(0);
}
const inference = process.argv[3] === "--llm";
assert.deepEqual(process.argv.slice(2), inference ? ["--local", "--llm"] : ["--local"]);
const localModel = inference ? await (await import("./llm/qwen.mjs")).loadWorker() : null;
const root = process.env.SIC_SOURCE || "../sic-escrow";
const rev = "834b12def092c0008672f57defca35391e0a1e04";
const sources = {};
for (const name of ["SICEscrow", "MockUSDC", "SicSupportedChain"]) {
  const file = "src/" + name + ".sol";
  sources[file] = {
    content: execFileSync("git", ["-C", root, "show", rev + ":" + file], {
      encoding: "utf8",
    }),
  };
}
const build = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources,
      settings: {
        optimizer: { enabled: true, runs: 200 },
        viaIR: true,
        evmVersion: "cancun",
        outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
      },
    }),
    {
      import: (path) => ({
        contents: readFileSync("node_modules/" + path, "utf8"),
      }),
    },
  ),
);
for (const err of build.errors || [])
  if (err.severity === "error") throw Error(err.formattedMessage);
const port = 19347;
const rpcUrl = "http://127.0.0.1:" + port;
const target = {
  "linux-x64": "linux-amd64/bin/anvil",
  "darwin-arm64": "darwin-arm64/bin/anvil",
  "darwin-x64": "darwin-amd64/bin/anvil",
  "win32-x64": "win32-amd64/bin/anvil.exe",
}[process.platform + "-" + process.arch];
assert.ok(target, "Unsupported Anvil platform");
const node = spawn(
  "node_modules/@foundry-rs/anvil-" + target,
  ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337"],
  { stdio: ["ignore", "pipe", "ignore"] },
);
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Local node timeout")), 5000);
    node.once("error", reject);
    node.once("exit", () => reject(Error("Anvil stopped")));
    node.stdout.on("data", (chunk) => {
      if (String(chunk).includes("Listening on")) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const keys = Array.from({ length: 3 }, () => generatePrivateKey());
  const [owner, worker, arbiter] = keys.map((k) => privateKeyToAccount(k));
  const chain = createWalletClient({
    account: owner,
    chain: foundry,
    transport: http(rpcUrl),
  }).extend(publicActions);
  assert.equal(await chain.getChainId(), 31337);
  for (const account of [owner, worker, arbiter])
    await chain.request({
      method: "anvil_setBalance",
      params: [account.address, "0x56bc75e2d63100000"],
    });
  async function receipt(hash) {
    const r = await chain.waitForTransactionReceipt({
      hash,
      pollingInterval: 50,
    });
    assert.equal(r.status, "success");
    return r;
  }
  async function deploy(name, args) {
    const c = build.contracts["src/" + name + ".sol"][name];
    return (
      await receipt(
        await chain.deployContract({
          abi: c.abi,
          bytecode: "0x" + c.evm.bytecode.object,
          args,
        }),
      )
    ).contractAddress;
  }
  const usdc = await deploy("MockUSDC", []);
  const treasury = privateKeyToAccount(generatePrivateKey());
  const escrow = await deploy("SICEscrow", [
    usdc,
    treasury.address,
    arbiter.address,
    50,
    259200n,
    false,
  ]);
  await receipt(
    await chain.writeContract({
      address: usdc,
      abi: build.contracts["src/MockUSDC.sol"].MockUSDC.abi,
      functionName: "mint",
      args: [owner.address, 200000000n],
    }),
  );
  const clients = await Promise.all(
    keys.map((privateKey) =>
      createSicClient({ privateKey, rpcUrl, usdc, escrow }),
    ),
  );
  const [buyer, seller, judge] = clients;
  assert.equal(await buyer.decimals(), 6);
  const balance = async (account) =>
    chain.readContract({
      address: usdc,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [account.address],
    });
  const shares = { reject: 0, split: 4000, uphold: 10000 };
  const run = async (mode) => {
    const share = shares[mode];
    const reason = "Invoice requires manual review";
    const disputeEvents = ["TaskPosted", "TaskAssigned", "ResultSubmitted",
      "TaskDisputed", "DisputeResolved"];
    const direct = mode === "hire";
    const values = direct ? [99, 101, 550] : [1200, 49, 300];
    const spec = JSON.stringify({ operation: "sum_cents", values });
    const result = direct ? "750 cents" : "1549 cents";
    let computed;
    const deadline = (await chain.getBlock()).timestamp + 86400n;
    const { poster: p, worker: w } = taskTools(buyer, seller, deadline, {
      allowWrites: true,
      expectedResult: result,
    });
    const before = await balance(worker);
    const available = await balance(owner);
    const feesBefore = await balance(treasury);
    const fee = await p.quote.execute({});
    assert.deepEqual(fee, { workerNet: "24875000", fee: "125000" });
    const open = mode === "claim" || mode === "cancel";
    const post = scriptedAgent(p, [
      [open ? "post" : "hire", { spec }],
      ["accept", {}],
    ]);
    const work = scriptedAgent(w, [["claim", {}]]);
    const stages = [await post(mode)];
    if (mode === "cancel") stages.push(await p.cancel.execute({}));
    else if (mode === "refund") {
      await chain.request({ method: "evm_increaseTime", params: [86401] });
      await chain.request({ method: "evm_mine", params: [] });
      stages.push(await p.refund.execute({}));
    } else {
      if (open) stages.push(await work("claim"));
      await assert.rejects(
        w.submit.execute({ result: "1 cents" }),
        /Unapproved/,
      );
      assert.equal((await p.inspect.execute({})).statusName, "Assigned");
      const execution = await fulfill(w, spec, localModel?.model);
      computed = execution.computed;
      assert.equal(computed, result);
      stages.push(execution.submission);
      assert.equal((await p.preview.execute({})).workerNet, fee.workerNet);
      const id = BigInt(execution.submission.task);
      const record = async (tx, expected) => {
        await receipt(tx.hash);
        const row = await buyer.readTask(id);
        assert.equal(row.statusName, expected);
        assert.equal(row.resultHash, hashPayload(result));
        stages.push({ task: String(id), status: expected, transaction: tx.hash });
      };
      // Simulation failures must be the named contract errors, not RPC failures.
      const refuse = (account, functionName, args, errorName) =>
        assert.rejects(chain.simulateContract({
          account: account.address, address: escrow,
          abi: build.contracts["src/SICEscrow.sol"].SICEscrow.abi,
          functionName, args,
        }), (err) => err.cause?.data?.errorName === errorName);
      if (share !== undefined) {
        await record(await buyer.disputeTask(id, reason), "Disputed");
        assert.equal((await buyer.readTask(id)).disputeReasonHash, hashPayload(reason));
        await refuse(worker, "resolveDispute", [id, share], "NotArbiter");
        await refuse(arbiter, "resolveDispute", [id, 10001], "ShareOutOfRange");
        await refuse(owner, "acceptTask", [id], "InvalidStatus");
        assert.equal(await balance({ address: escrow }), 25000000n);
        await record(await judge.resolveDispute(id, share),
          share === 0 ? "Refunded" : share === 10000 ? "Accepted" : "Resolved");
        await refuse(arbiter, "resolveDispute", [id, share], "InvalidStatus");
      } else if (mode === "finalize") {
        await refuse(worker, "finalizeTask", [id], "ReviewWindowNotElapsed");
        await chain.request({ method: "evm_increaseTime", params: [259201] });
        await chain.request({ method: "evm_mine", params: [] });
        await refuse(owner, "disputeTask", [id, hashPayload(reason)], "ReviewWindowElapsed");
        await record(await seller.finalizeTask(id), "Accepted");
      } else stages.push(await post("accept"));
    }
    const net = (await balance(worker)) - before;
    const gross = ["cancel", "refund"].includes(mode) ? 0n :
      25000000n * BigInt(share ?? 10000) / 10000n;
    const returned = 25000000n - gross;
    assert.equal(net, gross - gross / 200n);
    const paidFee = (await balance(treasury)) - feesBefore;
    assert.equal(paidFee, gross / 200n);
    assert.equal(available - (await balance(owner)), net + paidFee);
    assert.equal(await balance({ address: escrow }), 0n);
    const events = [];
    for (const step of stages) {
      const mined = await receipt(step.transaction);
      assert.equal(mined.to.toLowerCase(), escrow.toLowerCase());
      const logs = parseEventLogs({
        abi: build.contracts["src/SICEscrow.sol"].SICEscrow.abi,
        logs: mined.logs.filter((log) => log.address.toLowerCase() === escrow.toLowerCase()),
        strict: true,
      });
      for (const { eventName, args } of logs) {
        assert.equal(String(args.taskId), step.task);
        if (args.worker) assert.equal(args.worker, worker.address);
        if (args.poster) assert.equal(args.poster, owner.address);
        if (args.amount !== undefined) assert.equal(args.amount, 25000000n);
        if (eventName === "TaskDisputed") {
          assert.equal(args.caller, owner.address);
          assert.equal(args.reasonHash, hashPayload(reason));
        }
        if (eventName === "DisputeResolved") {
          assert.equal(args.arbiter, arbiter.address);
          assert.equal(args.workerShareBps, share);
          assert.equal(args.posterRefund, returned);
        }
        if (eventName === "TaskFinalized") assert.equal(args.caller, worker.address);
        if (["TaskAccepted", "TaskFinalized", "DisputeResolved"].includes(eventName)) {
          assert.equal(args.workerNet, net);
          assert.equal(args.fee, paidFee);
        }
        events.push(eventName);
      }
    }
    assert.deepEqual(events, {
      reject: disputeEvents, split: disputeEvents, uphold: disputeEvents,
      finalize: ["TaskPosted", "TaskAssigned", "ResultSubmitted", "TaskFinalized"],
      claim: ["TaskPosted", "TaskClaimed", "ResultSubmitted", "TaskAccepted"],
      hire: ["TaskPosted", "TaskAssigned", "ResultSubmitted", "TaskAccepted"],
      cancel: ["TaskPosted", "TaskCancelled"],
      refund: ["TaskPosted", "TaskAssigned", "TaskRefunded"],
    }[mode]);
    console.log(
      JSON.stringify({
        mode, values, computed, events,
        stages,
        posterRefundMicroUSDC: String(returned),
        workerMicroUSDC: String(net),
        feeMicroUSDC: String(paidFee),
      }),
    );
  };
  const modes = inference ? ["claim"] :
    ["claim", "hire", "cancel", "refund", "reject", "split", "uphold", "finalize"];
  for (const mode of modes) await run(mode);
  assert.equal((await buyer.listTasks()).length, modes.length);
} finally {
  node.kill();
  await localModel?.dispose();
}
