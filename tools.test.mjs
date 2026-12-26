import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPayload } from "sic-escrow-mcp";
import { taskTools } from "./tools.mjs";

function fixture(options = {}, overrides = {}) {
  const common = { chainId: 31337, escrow: "local", usdc: "mock" };
  let row = {
    id: 1n,
    poster: "alice",
    worker: "bob",
    deadline: 100n,
    amount: 25000000n,
    specHash: hashPayload("job"),
  };
  const tx = (statusName) => {
    row.statusName = statusName;
    return { taskId: 1n };
  };
  const poster = {
    ...common,
    account: "alice",
    postTask: () => tx("Open"),
    readTask: async () => ({ ...row }),
    postAndAssign: () => tx("Assigned"),
    acceptTask: () => tx("Accepted"),
    ...overrides,
  };
  const worker = {
    ...common,
    account: "bob",
    claimTask: () => tx("Assigned"),
    submitResult: (_, result) => {
      row.resultHash = hashPayload(result);
      return tx("Submitted");
    },
  };
  return {
    row,
    ...taskTools(poster, worker, 100n, {
      allowWrites: true,
      expectedResult: "ok",
      ...options,
    }),
  };
}
test("no production networks", () =>
  assert.throws(() => fixture({}, { chainId: 8453 }), /Local/));
test("reject a different escrow", () =>
  assert.throws(() => fixture({}, { escrow: "other" }), /deployment/));
test("reject identical roles", () =>
  assert.throws(() => fixture({}, { account: "BOB" }), /different/));
test("host budget is enforced", () => {
  for (const amount of [0n, -1n, 25000001n, 1])
    assert.throws(() => fixture({ amount }), /Budget/);
});
test("default and nonboolean settings do not enable writes", async () => {
  const a = {
    chainId: 31337,
    escrow: "local",
    usdc: "mock",
    account: "a",
    quoteFee: async () => ({ fee: 1n }),
  };
  for (const opts of [undefined, { allowWrites: "true" }]) {
    const session = taskTools(a, { ...a, account: "b" }, 100n, opts);
    for (const role of Object.values(session)) {
      assert.deepEqual(Object.keys(role), [
        "quote",
        "list",
        "inspect",
        "preview",
      ]);
      assert.deepEqual(await role.quote.execute({}), { fee: "1" });
      await assert.rejects(role.inspect.execute({}), /No bound/);
    }
  }
});
test("worker cannot accept or claim before post", async () => {
  const { worker } = fixture();
  assert.equal(worker.accept, undefined);
  await assert.rejects(worker.claim.execute({}), /sequence/);
});
test("reject model-supplied amount and concurrent duplicates", async () => {
  const { poster } = fixture();
  await assert.rejects(poster.post.execute({ spec: "job", amount: 100 }));
  const one = poster.post.execute({ spec: "job" });
  await assert.rejects(poster.post.execute({ spec: "job" }), /sequence/);
  assert.equal((await one).status, "Open");
});
test("mismatched receipt halts session", async () => {
  const { poster } = fixture(
    {},
    { readTask: async () => ({ statusName: "Cancelled" }) },
  );
  await assert.rejects(poster.post.execute({ spec: "job" }), /receipt/);
  await assert.rejects(poster.post.execute({ spec: "job" }), /halted/);
});
test("wrong answer is refused before sending, then a valid answer can settle", async () => {
  const { poster, worker } = fixture();
  await poster.post.execute({ spec: "job" });
  await worker.claim.execute({});
  await assert.rejects(
    worker.submit.execute({ result: "wrong" }),
    /Unapproved/,
  );
  await worker.submit.execute({ result: "ok" });
  assert.equal((await poster.accept.execute({})).status, "Accepted");
  await assert.rejects(poster.accept.execute({}), /sequence/);
});
test("changed on-chain result prevents payout", async () => {
  let paid = false;
  const { poster, worker, row } = fixture(
    {},
    {
      acceptTask: () => {
        paid = true;
      },
    },
  );
  await poster.hire.execute({ spec: "job" });
  await worker.submit.execute({ result: "ok" });
  row.resultHash = hashPayload("changed");
  await assert.rejects(poster.accept.execute({}), /Unapproved/);
  assert.equal(paid, false);
});
test("refuse a different worker after direct hire", async () => {
  const { poster, worker, row } = fixture();
  await poster.hire.execute({ spec: "job" });
  row.worker = "another";
  await assert.rejects(worker.submit.execute({ result: "ok" }), /receipt/);
});
