# SIC local task tools for the Vercel AI SDK

Two role-scoped AI SDK tool sets drive one fictional task through the published
[sic-escrow-mcp](https://github.com/siccfo/sic-escrow) package. The demo invokes
the tool handlers deterministically, without a model, provider account or real funds.
The [task board](https://siccfo.github.io/sic-escrow/) and `npx -y sic-escrow-mcp`
are for discovery only. Neither is needed during the demo.

## Run on Linux x64 with Git and Node 24

From this directory, install dependencies and fetch the matching Solidity sources once.

```sh
npm ci --ignore-scripts
git clone https://github.com/siccfo/sic-escrow.git ../sic-escrow
npm test
npm run demo
```

The default is a dry run. Explicitly start the isolated mock lifecycle with one command.

```sh
npm run demo -- --local
```

The demo reads three source files from the pinned Git revision in demo.mjs.
Set SIC_SOURCE to use an existing clone containing that revision. It compiles
with solc 0.8.26 and OpenZeppelin 5.3.0, starts its own Anvil on loopback port
19347, creates ephemeral accounts, deploys MockUSDC and SICEscrow locally,
and checks both final token balances. Chain ID 31337 only. There is no
mainnet mode. No keys are read from the environment or printed.

## Expected local output

```text
{ task: '1', status: 'Open' }
{ task: '1', status: 'Assigned' }
{ task: '1', status: 'Submitted' }
{ task: '1', status: 'Accepted' }
Verified 24.875 mock USDC to worker, 0.125 fee.
```

## Using the tools

Use the returned poster and worker maps separately as the AI SDK `tools`
option for two agents. The poster alone can post and accept. The worker can
claim and submit. The fixed amount is 25 mock USDC. Tool inputs never select
a different task or destination. A failed receipt halts the session, so inspect
the local state before starting over. The scripted acceptance is only appropriate
for this test fixture. No autonomous quality judgment is implemented.

MIT license. Built with OpenAI Codex assistance.
