import { getLlama, LlamaChatSession } from "node-llama-cpp";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";

const digest = "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db";

export async function loadWorker() {
  const modelPath = fileURLToPath(new URL("./qwen.gguf", import.meta.url));
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(modelPath)) hash.update(chunk);
  if (hash.digest("hex") !== digest) throw Error("Wrong Qwen weights");
  const llama = await getLlama({ gpu: false, build: "never" });
  const weights = await llama.loadModel({ modelPath });
  const context = await weights.createContext({ contextSize: 1024, threads: 2 });
  const sequence = context.getSequence();
  // Both choices remain available on both passes. No fallback to scripted calls.
  const grammar = await llama.createGrammar({
    grammar: 'root ::= "calculate" | "submit:" [0-9]+ " cents"',
  });
  const model = {
    specificationVersion: "v3", provider: "local.cpu",
    modelId: "Qwen2.5-0.5B-Instruct-Q4_K_M", supportedUrls: {},
    async doGenerate({ prompt }) {
      const last = prompt.at(-1);
      const prior = last.role === "tool" ? last.content[0].output.value?.result : null;
      if (last.role !== "user" && !/^[0-9]+ cents$/.test(prior))
        throw Error("Missing invoice calculation");
      const request = prior
        ? "Return the completed invoice in the format submit:<amount> cents. The verified total is " + prior
        : "Invoice has no total yet. Choose the tool to calculate the total before submission.";
      await sequence.clearHistory();
      const session = new LlamaChatSession({ contextSequence: sequence });
      const answer = await session.prompt(request, { grammar, temperature: 0, maxTokens: 24 });
      session.dispose({ disposeSequence: false });
      if (answer !== (prior ? "submit:" + prior : "calculate"))
        throw Error("Model chose an invalid command or amount");
      console.log(JSON.stringify({ model: model.modelId, sha256: digest, request, answer }));
      const [toolName, result] = answer.split(":");
      return {
        content: [{ type: "tool-call", toolName, toolCallId: toolName,
          input: JSON.stringify(result ? { result } : {}) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: { inputTokens: { total: undefined }, outputTokens: { total: undefined } },
        warnings: [],
      };
    },
  };
  return { model, dispose: () => llama.dispose() };
}
