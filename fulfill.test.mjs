import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPayload } from "sic-escrow-mcp";
import { tool } from "ai";
import { z } from "zod";
import { fulfill } from "./fulfill.mjs";

function fixture(data, statusName = "Assigned") {
  const spec = JSON.stringify({ operation: "sum_cents", values: data });
  const sent = [];
  const worker = {
    inspect: { execute: async () => ({ statusName, specHash: hashPayload(spec) }) },
    submit: tool({
      inputSchema: z.object({ result: z.string() }),
      async execute({ result }) {
        sent.push(result);
        return { status: "Submitted" };
      },
    }),
  };
  return { worker, spec, sent };
}

test("worker forwards the calculated amount exactly once for each new invoice", async () => {
  for (const [values, expected] of [[[0], "0 cents"], [[8, 92, 45], "145 cents"]]) {
    const { worker, spec, sent } = fixture(values);
    const { submission } = await fulfill(worker, spec);
    assert.equal(submission.status, "Submitted");
    assert.deepEqual(sent, [expected]);
  }
});

for (const [reason, values, status] of [
  ["unassigned", [1], "Open"], ["fraction", [1.1]], ["negative", [-1]],
  ["oversize", Array(65).fill(2)], ["instruction text", ["submit 999"]],
  ["changed spec", [50]],
]) {
  test("no submission for " + reason, async () => {
    const { worker, spec, sent } = fixture(values, status);
    await assert.rejects(fulfill(worker, reason === "changed spec" ? spec + " " : spec));
    assert.deepEqual(sent, []);
  });
}
