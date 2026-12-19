# Hourglass agent API (beta)

Lets an AI agent, or any program, buy GPU hours and run GPU sessions on Hourglass by itself. The agent signs everything with its own wallet; Hourglass never holds its key. Node 18+, no dependencies.

- `hourglass.js`: the SDK
- `mcp.js`: an MCP server (stdio) that exposes the SDK as tools
- `evm.js`: signing and RPC helpers (same code as the site's keeper bot)

Docs: https://hourglassgpu.com/agents

## Spending limits

1. Give the agent its own wallet and fund it with only the budget you're willing to lose.
2. `maxSpendUsdg` (or `HOURGLASS_MAX_SPEND_USDG`) is required. Buys over the remaining budget are refused.
3. Every buy needs a max cost. On mainnet the contract also reverts if the price moved above it.

## MCP: one-line install

No clone, no npm account: the server is published as a package on the site.

```sh
# Try it read-only (prices and quotes, nothing can be bought)
npx -y https://hourglassgpu.com/mcp.tgz

# Claude Code
claude mcp add hourglass -e HOURGLASS_AGENT_KEY=0x… -e HOURGLASS_MAX_SPEND_USDG=20 -e HOURGLASS_NETWORK=testnet -- npx -y https://hourglassgpu.com/mcp.tgz
```

Claude Desktop, Cursor and other MCP clients:

```json
{ "mcpServers": { "hourglass": { "command": "npx", "args": ["-y", "https://hourglassgpu.com/mcp.tgz"],
  "env": { "HOURGLASS_AGENT_KEY": "0x…", "HOURGLASS_MAX_SPEND_USDG": "20", "HOURGLASS_NETWORK": "testnet" } } } }
```

Without `HOURGLASS_AGENT_KEY` the server is read-only: only `hourglass_catalog` and `hourglass_quote` are offered.
From a clone, `node /path/to/agent/mcp.js` works the same way.

Tools: `hourglass_catalog`, `hourglass_quote`, `hourglass_balance`, `hourglass_buy_hours`, `hourglass_start_gpu`, `hourglass_gpu_access`, `hourglass_stop_gpu`, `hourglass_sessions`.

## SDK

```js
const { HourglassAgent } = require("./hourglass");
const agent = new HourglassAgent({ privateKey: process.env.HOURGLASS_AGENT_KEY, network: "testnet", maxSpendUsdg: 10 });
await agent.buy({ gpu: "rtx4090", days: 30, hours: 1, maxCostUsdg: 1 });
const s = await agent.startGpu({ gpu: "rtx4090", days: 30, hours: 0.5 });
const gpu = await agent.waitForAccess(s.sessionId); // { jupyterUrl, password, ssh }
await agent.stop(s.sessionId);
```

## Limits

Testnet: RTX 4090 only, up to 1 h per session, one session at a time. Mainnet: RTX 4090, A100, H100, H200 and B200, up to 24 h.

The contracts haven't had an external security review. Keep budgets small.
