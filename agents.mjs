// Real AI SDK tool dispatch with scripted model decisions for reproducible CI.
import { ToolLoopAgent, stepCountIs } from "ai";
import { MockLanguageModelV3 } from "ai/test";

export function scriptedAgent(tools, calls) {
  const pending = [...calls];
  const model = new MockLanguageModelV3({
    async doGenerate() {
      if (!pending.length) throw Error("No scripted decision remaining");
      const [toolName, input] = pending.shift();
      return {
        content: [
          {
            type: "tool-call",
            toolCallId: toolName,
            toolName,
            input: JSON.stringify(input),
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } },
        warnings: [],
      };
    },
  });
  const agent = new ToolLoopAgent({ model, tools, stopWhen: stepCountIs(1) });
  return async (prompt) => {
    const result = await agent.generate({ prompt });
    if (result.toolResults.length !== 1)
      throw Error("Agent tool failed: " + prompt);
    return result.toolResults[0].output;
  };
}
