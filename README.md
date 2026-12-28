# SIC escrow with two Vercel AI SDK agents

Run a buyer and worker through eight [SIC](https://github.com/siccfo/sic-escrow)
task lifecycles. The demo uses the published **sic-escrow-mcp** SDK, a real local
Anvil chain, MockUSDC, and separate poster, worker and fee accounts. The default
run scripts agent decisions for repeatability. A second mode runs Qwen locally
to drive the worker’s calculate and submit calls.
No model subscription, wallet or live funds are needed.

## What actually gets paid?

The worker receives an invoice, never the poster’s answer key. In the open
offer it totals 1,200 + 49 + 300 cents. In the direct hire it totals
99 + 101 + 550 cents. The host separately approves 1,549 and 750 cents
respectively. The worker checks the invoice against the assigned task’s
on-chain spec hash, calculates the total and submits the tool output in
a second step of the same ToolLoopAgent run. An incorrect submission is
rejected before the correct one is attempted.

[Worker implementation](./fulfill.mjs) · [Regression tests](./fulfill.test.mjs) · [CI](https://github.com/deveshreddyp/sic-agent-local/actions/workflows/replay.yml)

For a custom
Vercel AI SDK model, pass a tool-capable model as the third argument to
`fulfill(worker, spec, model)` on an assigned session. Only the calculate
and submit tools are exposed. The model receives the total, so use synthetic
data. The demo makes no claim about general model reliability.

## One-command local verification

With Node 24, npm, Git and Bash, run from this repository on Linux x64, macOS arm64 or x64, or Windows x64 (Git Bash):

```sh
bash verify.sh
```

This opts in to **local mock writes only**. It installs locked dependencies,
runs the offline tests and dry run, then starts Anvil on 127.0.0.1:19347.
The script uses a sibling sic-escrow checkout or fetches the upstream sources
into a temporary directory. Only three contract sources at
[834b12d](https://github.com/siccfo/sic-escrow/tree/834b12def092c0008672f57defca35391e0a1e04/src)
are read. Compilation uses solc 0.8.26 and OpenZeppelin 5.3.0.

For a dry run only, use `npm ci --ignore-scripts && npm run demo`.
With a local checkout, replay via
`SIC_SOURCE=/path/to/sic-escrow npm run demo -- --local`.
The [live board](https://siccfo.github.io/sic-escrow/) and
`npx -y sic-escrow-mcp` are optional discovery resources.

## Dependency scope

The SDK remains locked to 0.1.0. An npm override shares Zod 4.6.7 with the host to avoid the affected nested version in [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). The local SDK replay and MCP tool registration were checked with this override. This is not a clean security audit: the pinned OpenZeppelin and solc toolchain still have npm audit findings (including solc's transitive `tmp` dependency). They are retained to reproduce the specified local contract build; no production deployment is supported. OpenAI Codex assisted with the dependency review and regression checks.

## Real local model demo

On Linux x64 with curl, run:

```sh
bash verify.sh --llm
```

After the eight deterministic scenarios, the script starts a **fresh Anvil**
and runs the open offer again. It installs the separate locked inference
dependencies and downloads [Qwen2.5-0.5B-Instruct Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67)
once (491 MB of weights). [The adapter](./llm/qwen.mjs) verifies the file's
SHA-256 before loading it with node-llama-cpp on CPU. No hosted inference or
API token is used.

The poster and initial claim remain scripted. A Vercel ToolLoopAgent uses
Qwen for two constrained choices. Both commands are available in the grammar
on each pass. Qwen requests calculation, then formats the calculator's actual
output as a submission. Code checks the spec and does arithmetic. A wrong
command or amount fails the run with no scripted fallback. The model never
sees account keys and cannot release funds or arbitrate. See the [captured
model inputs, outputs and local receipts](./llm/transcript.jsonl).

## Verified outcomes

| Scenario | Observed states | Worker (mock USDC) | Fee | Returned to poster |
| --- | --- | ---: | ---: | ---: |
| Open offer | Open → Assigned → Submitted → Accepted | 24.875 | 0.125 | 0 |
| Direct hire | Assigned → Submitted → Accepted | 24.875 | 0.125 | 0 |
| Cancel before claim | Open → Cancelled | 0 | 0 | 25 |
| Expired hire | Assigned → Refunded | 0 | 0 | 25 |
| Dispute, 0% to worker | Assigned → Submitted → Disputed → Refunded | 0 | 0 | 25 |
| Dispute, 40% to worker | Assigned → Submitted → Disputed → Resolved | 9.95 | 0.05 | 15 |
| Dispute, 100% to worker | Assigned → Submitted → Disputed → Accepted | 24.875 | 0.125 | 0 |
| Silent poster | Assigned → Submitted → Accepted via finalize | 24.875 | 0.125 | 0 |

A separate local arbiter resolves disputes through the SDK in the test harness.
Neither agent receives that authority. Each dispute checks the reason hash,
locked balance and exact contract errors for worker arbitration, an out-of-range
share, acceptance during dispute and repeated settlement. The finalization
case checks premature finalization and a late dispute before settling.

[Sample JSONL receipts](./replay.jsonl) show per-step **local** transaction IDs.
IDs change on replay. Each run decodes events from the deployed escrow
only, checks their order and task IDs, and reconciles TaskAccepted amounts
with the worker and treasury balance changes. The runner checks actual balance deltas, zero residual
escrow, the quoted split and the assigned state after rejecting a wrong answer.
Only Anvil time advances for expiry and review windows.

## Wiring and trust boundaries

[agents.mjs](./agents.mjs) shows how to supply the maps to ToolLoopAgent.
[demo.mjs](./demo.mjs) drives poster and worker independently, including
a claim and direct assignment. The host creates a fresh session per task:

```js
const { poster, worker } = taskTools(buyerClient, workerClient, deadline, {
  allowWrites: true, amount: 25_000_000n, maxAmount: 25_000_000n,
  expectedResult: "750 cents"
});
const spec = JSON.stringify({ operation: "sum_cents", values: [99, 101, 550] });
const hire = scriptedAgent(poster, [["hire", { spec }]]);
await hire("Assign the local task");
const { computed, submission } = await fulfill(worker, spec);
// The poster retains release authority.
await poster.accept.execute({});
```

| Caller | Tools |
|---|---|
| Both, default | quote, list, inspect, preview |
| Poster, opt-in | post, hire, cancel, refund, accept |
| Worker, opt-in | claim, submit |

Use **trusted local SDK clients only**. Chain 31337 is mandatory, even with
SIC_MAINNET enabled. Do not supply live keys. The demo generates temporary
accounts in memory and accepts no external RPC or key inputs.
Strict inputs exclude task IDs, addresses, amounts and keys. The session
checks state, spec, parties and expected result before release. A failed
receipt halts writes. Investigate the transaction before starting over.
Sessions are in memory and do not coordinate separate processes.
Exact-result checks suit deterministic tasks only. No live AI quality
judgment, production settlement or contract audit is claimed.

MIT. OpenAI Codex assisted with implementation, tests and documentation.
