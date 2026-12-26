import { tool } from "ai";
import { z } from "zod";
import { hashPayload } from "sic-escrow-mcp";

const empty = z.object({}).strict();
const text = z.string().trim().min(1).max(1024);
const posting = z.object({ spec: text }).strict();
const jsonSafe = (value) =>
  JSON.parse(
    JSON.stringify(value, (_, x) => (typeof x === "bigint" ? String(x) : x)),
  );

function read(description, query) {
  return tool({
    description,
    inputSchema: empty,
    async execute(input) {
      empty.parse(input);
      return jsonSafe(await query());
    },
  });
}

// One session owns one task. The host sets the budget, parties and expected
// result. No model input can increase the amount or authorize a new network.
export function taskTools(
  poster,
  worker,
  deadline,
  {
    allowWrites = false,
    amount = 25000000n,
    maxAmount = 25000000n,
    expectedResult,
  } = {},
) {
  if (poster.chainId !== 31337 || worker.chainId !== 31337)
    throw Error("Local Anvil only");
  if (
    poster.escrow !== worker.escrow ||
    poster.usdc !== worker.usdc ||
    !poster.escrow ||
    !poster.usdc
  )
    throw Error("Mismatched deployment");
  if (
    !poster.account ||
    !worker.account ||
    poster.account.toLowerCase() === worker.account.toLowerCase()
  )
    throw Error("Two different accounts required");
  if (
    typeof amount !== "bigint" ||
    typeof maxAmount !== "bigint" ||
    amount <= 0n ||
    amount > maxAmount
  )
    throw Error("Budget exceeded");
  let id,
    stage = "new",
    specHash;
  const current = () => {
    if (id == null) throw Error("No bound task");
    return poster.readTask(id);
  };
  const reads = {
    quote: read("Quote the fixed fee and worker payout in micro-USDC", () =>
      poster.quoteFee(amount),
    ),
    list: read("List local tasks", () => poster.listTasks()),
    inspect: read("Read the current task and its status", current),
    preview: read("Preview settlement of the current task", async () => {
      const task = await current();
      return poster.previewRelease(task.id);
    }),
  };
  if (allowWrites !== true)
    return { poster: { ...reads }, worker: { ...reads } };
  const approved = hashPayload(text.parse(expectedResult));
  async function verify(status) {
    const row = await current();
    if (
      row.id !== id ||
      row.statusName !== status ||
      row.poster !== poster.account ||
      row.specHash !== specHash ||
      row.deadline !== deadline ||
      (!["Open", "Cancelled"].includes(status) &&
        row.worker !== worker.account) ||
      (!["Accepted", "Cancelled", "Refunded"].includes(status) &&
        row.amount !== amount)
    )
      throw Error("Unexpected receipt state");
    if (
      ["Submitted", "Accepted"].includes(status) &&
      row.resultHash !== approved
    )
      throw Error("Unapproved result");
  }
  function step(description, from, to, inputSchema, run) {
    return tool({
      description,
      inputSchema,
      async execute(input) {
        if (stage !== from) throw Error("Out of sequence: " + stage);
        const args = inputSchema.parse(input);
        stage = "pending";
        try {
          if (from !== "new") await verify(from);
          const tx = await run(args);
          if (from === "new") {
            id = tx.taskId;
            specHash = hashPayload(args.spec);
          }
          await verify(to);
          stage = to;
          return { task: String(id), status: stage, transaction: tx.hash };
        } catch (e) {
          stage = "halted"; // Never blindly retry an ambiguous write.
          throw e;
        }
      },
    });
  }
  return {
    poster: {
      ...reads,
      post: step("Open a task", "new", "Open", posting, ({ spec }) =>
        poster.postTask(amount, deadline, spec),
      ),
      hire: step(
        "Assign directly to the configured worker",
        "new",
        "Assigned",
        posting,
        ({ spec }) =>
          poster.postAndAssign(amount, deadline, spec, worker.account),
      ),
      cancel: step("Cancel before claim", "Open", "Cancelled", empty, () =>
        poster.cancelTask(id),
      ),
      refund: step(
        "Recover an expired assignment",
        "Assigned",
        "Refunded",
        empty,
        () => poster.refundTask(id),
      ),
      accept: step(
        "Release only the host-approved result",
        "Submitted",
        "Accepted",
        empty,
        () => poster.acceptTask(id),
      ),
    },
    worker: {
      ...reads,
      claim: step("Claim the open task", "Open", "Assigned", empty, () =>
        worker.claimTask(id),
      ),
      submit: step(
        "Submit the expected deliverable",
        "Assigned",
        "Submitted",
        z
          .object({
            result: text.refine(
              (x) => hashPayload(x) === approved,
              "Unapproved result",
            ),
          })
          .strict(),
        ({ result }) => worker.submitResult(id, result),
      ),
    },
  };
}
