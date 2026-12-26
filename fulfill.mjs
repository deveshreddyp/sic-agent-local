import { ToolLoopAgent, stepCountIs, tool } from "ai";
import { hashPayload } from "sic-escrow-mcp";
import { z } from "zod";
import { fulfillmentModel } from "./agents.mjs";

const job = z.object({
  operation: z.literal("sum_cents"),
  values: z.array(z.number().int().min(0).max(1000000)).min(1).max(64),
}).strict();

export async function fulfill(worker, spec, model = fulfillmentModel()) {
  let computed;
  const calculate = tool({
    description: "Check the assigned invoice and calculate its total in cents",
    inputSchema: z.object({}).strict(),
    async execute() {
      const row = await worker.inspect.execute({});
      if (row.statusName !== "Assigned" || row.specHash !== hashPayload(spec))
        throw Error("Assignment mismatch");
      const data = job.parse(JSON.parse(spec));
      computed = data.values.reduce((sum, value) => sum + value, 0) + " cents";
      return { result: computed };
    },
  });
  const agent = new ToolLoopAgent({
    model, tools: { calculate, submit: worker.submit },
    prepareStep: ({ stepNumber }) => ({
      activeTools: [stepNumber === 0 ? "calculate" : "submit"],
      toolChoice: "required",
    }),
    stopWhen: stepCountIs(2),
  });
  const run = await agent.generate({
    prompt: "Calculate the assigned invoice. Submit the exact result from calculate.",
  });
  const [first, second] = run.steps;
  if (!computed || first.toolResults.length !== 1 ||
      first.toolResults[0].toolName !== "calculate" ||
      second?.toolResults.length !== 1 || second.toolResults[0].toolName !== "submit" ||
      second.toolResults[0].input.result !== computed)
    throw Error("Incomplete fulfillment");
  return { computed, submission: second.toolResults[0].output };
}
