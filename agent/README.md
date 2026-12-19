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

## MCP

```json
{ "mcpServers": { "hourglass": { "command": "node", "args": ["/path/to/agent/mcp.js"],
  "env": { "HOURGLASS_AGENT_KEY": "0x…", "HOURGLASS_MAX_SPEND_USDG": "20", "HOURGLASS_NETWORK": "testnet" } } } }
```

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

Testnet: RTX 4090 only, up to 1 h per session, one session at a time. Mainnet: RTX 4090, A100 and H100, up to 24 h.

The contracts haven't had an external security review. Keep budgets small.
