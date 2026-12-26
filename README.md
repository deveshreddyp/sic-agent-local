# SIC escrow with two Vercel AI SDK agents

Run a buyer and worker through four isolated [SIC](https://github.com/siccfo/sic-escrow)
task lifecycles. The demo uses the published **sic-escrow-mcp** SDK, a real local
Anvil chain, MockUSDC, and separate poster, worker and fee accounts. Both
ToolLoopAgent instances run scripted model decisions for reproducible tool calls.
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

The included model scripts tool selection for CI. It reads the calculation
from the tool response. It has no stored invoice answer. For a custom
Vercel AI SDK model, pass a tool-capable model as the third argument to
`fulfill(worker, spec, model)` on an assigned session. Only the calculate
and submit tools are exposed. The model receives the total, so use synthetic
data. CI uses no external provider and does not measure LLM reliability.

## One-command local verification

On Linux x64 with Node 24, npm, Git and Bash, run from this repository:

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

## Verified outcomes

| Scenario | Observed states | Worker (mock USDC) | Fee | Returned to poster |
| --- | --- | ---: | ---: | ---: |
| Open offer | Open → Assigned → Submitted → Accepted | 24.875 | 0.125 | 0 |
| Direct hire | Assigned → Submitted → Accepted | 24.875 | 0.125 | 0 |
| Cancel before claim | Open → Cancelled | 0 | 0 | 25 |
| Expired hire | Assigned → Refunded | 0 | 0 | 25 |

[Sample JSONL receipts](./replay.jsonl) show per-step **local** transaction IDs.
IDs change on replay. Each run decodes events from the deployed escrow
only, checks their order and task IDs, and reconciles TaskAccepted amounts
with the worker and treasury balance changes. The runner checks actual balance deltas, zero residual
escrow, the quoted split and the assigned state after rejecting a wrong answer.
Only the local clock advances for the expiry test.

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
