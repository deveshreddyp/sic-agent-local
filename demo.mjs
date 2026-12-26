import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import solc from "solc";
import { createWalletClient, publicActions, http, erc20Abi } from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSicClient } from "sic-escrow-mcp";
import { scriptedAgent } from "./agents.mjs";
import { taskTools } from "./tools.mjs";

if (process.argv.length === 2) {
  console.log(
    "Dry run: post -> claim -> submit -> accept. No RPC or keys used.",
  );
  process.exit(0);
}
assert.deepEqual(process.argv.slice(2), ["--local"]);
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
const node = spawn(
  "node_modules/@foundry-rs/anvil-linux-amd64/bin/anvil",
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
  const keys = [generatePrivateKey(), generatePrivateKey()];
  const [owner, worker] = keys.map((k) => privateKeyToAccount(k));
  const chain = createWalletClient({
    account: owner,
    chain: foundry,
    transport: http(rpcUrl),
  }).extend(publicActions);
  assert.equal(await chain.getChainId(), 31337);
  for (const account of [owner, worker])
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
    owner.address,
    50,
    259200n,
    false,
  ]);
  await receipt(
    await chain.writeContract({
      address: usdc,
      abi: build.contracts["src/MockUSDC.sol"].MockUSDC.abi,
      functionName: "mint",
      args: [owner.address, 100000000n],
    }),
  );
  const clients = await Promise.all(
    keys.map((privateKey) =>
      createSicClient({ privateKey, rpcUrl, usdc, escrow }),
    ),
  );
  const [buyer, seller] = clients;
  assert.equal(await buyer.decimals(), 6);
  const spec = "Count the data rows: apple, pear, lime";
  const result = "3 rows";
  const balance = async (account) =>
    chain.readContract({
      address: usdc,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [account.address],
    });
  const run = async (mode) => {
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
    const work = scriptedAgent(w, [
      ...(open ? [["claim", {}]] : []),
      ["submit", { result }],
    ]);
    const stages = [await post(mode)];
    if (mode === "cancel") stages.push(await p.cancel.execute({}));
    else if (mode === "refund") {
      await chain.request({ method: "evm_increaseTime", params: [86401] });
      await chain.request({ method: "evm_mine", params: [] });
      stages.push(await p.refund.execute({}));
    } else {
      if (open) stages.push(await work("claim"));
      await assert.rejects(
        w.submit.execute({ result: "4 rows" }),
        /Unapproved/,
      );
      assert.equal((await p.inspect.execute({})).statusName, "Assigned");
      stages.push(await work("submit"));
      assert.equal((await p.preview.execute({})).workerNet, fee.workerNet);
      stages.push(await post("accept"));
    }
    const net = (await balance(worker)) - before;
    assert.equal(net, ["cancel", "refund"].includes(mode) ? 0n : 24875000n);
    const paidFee = (await balance(treasury)) - feesBefore;
    assert.equal(paidFee, net ? 125000n : 0n);
    assert.equal(available - (await balance(owner)), net + paidFee);
    assert.equal(await balance({ address: escrow }), 0n);
    console.log(
      JSON.stringify({
        mode,
        stages,
        workerMicroUSDC: String(net),
        feeMicroUSDC: String(paidFee),
      }),
    );
  };
  for (const mode of ["claim", "hire", "cancel", "refund"]) await run(mode);
  assert.equal((await buyer.listTasks()).length, 4);
} finally {
  node.kill();
}
