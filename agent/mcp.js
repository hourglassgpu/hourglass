#!/usr/bin/env node
// Hourglass MCP server: gives an AI agent tools to buy GPU hours and run GPU sessions.
// No dependencies, Node 18+. Speaks MCP over stdio (newline-delimited JSON-RPC 2.0).
//
// One-line install (no clone needed):  npx -y https://hourglassgpu.com/mcp.tgz
//
// Environment:
//   HOURGLASS_AGENT_KEY       the agent's own wallet key. Fund it with only the budget you'll risk.
//                             Leave it out for read-only mode: prices and quotes work, nothing can be bought.
//   HOURGLASS_MAX_SPEND_USDG  the most this server may spend on hours while it runs (required with a key)
//   HOURGLASS_NETWORK         "testnet" (default) or "mainnet"
//
// Example client config:
//   { "mcpServers": { "hourglass": { "command": "npx", "args": ["-y", "https://hourglassgpu.com/mcp.tgz"],
//       "env": { "HOURGLASS_AGENT_KEY": "0x…", "HOURGLASS_MAX_SPEND_USDG": "20", "HOURGLASS_NETWORK": "testnet" } } } }
const { HourglassAgent, newAgentKey, GPUS } = require("./hourglass");

const VERSION = "0.2.0";
const log = (...a) => process.stderr.write(a.join(" ") + "\n");
const network = process.env.HOURGLASS_NETWORK || "testnet";
const hasKey = String(process.env.HOURGLASS_AGENT_KEY || "").trim() !== "";
let agent = null, setupError = null;
try {
  if (hasKey) {
    agent = new HourglassAgent({ privateKey: process.env.HOURGLASS_AGENT_KEY, network,
      maxSpendUsdg: process.env.HOURGLASS_MAX_SPEND_USDG == null || process.env.HOURGLASS_MAX_SPEND_USDG === "" ? NaN : Number(process.env.HOURGLASS_MAX_SPEND_USDG) });
    log(`Hourglass MCP ${VERSION}: ${agent.net.name}, agent wallet ${agent.address}, budget ${process.env.HOURGLASS_MAX_SPEND_USDG} USDG`);
  } else {
    // Read-only: a throwaway key that never holds funds, with a zero budget. Only catalog and quote are offered.
    agent = new HourglassAgent({ privateKey: newAgentKey().privateKey, network, maxSpendUsdg: 0 });
    log(`Hourglass MCP ${VERSION}: ${agent.net.name}, read-only (set HOURGLASS_AGENT_KEY to buy and run GPUs)`);
  }
} catch (e) { setupError = e.message; log("Hourglass MCP setup error:", setupError); }
const READ_ONLY_TOOLS = ["hourglass_catalog", "hourglass_quote"];
const READ_ONLY_MSG = "Read-only mode: this server has no agent wallet. Set HOURGLASS_AGENT_KEY (a wallet of the agent's own, " +
  "funded with only what you'll risk) and HOURGLASS_MAX_SPEND_USDG to buy hours and run GPUs. See https://hourglassgpu.com/agents";

const gpuArg = { type: "string", enum: GPUS.map((g) => g.key), description: "GPU model (H200 and B200 run on mainnet only)" };
const daysArg = { type: "integer", enum: [30, 90, 180], description: "Series length in days. Omit to use the open series that expires soonest." };
const TOOLS = [
  { name: "hourglass_catalog", description: "List every Hourglass GPU-hour series: GPU, days, today's price per hour in USDG, hours left and whether it's open.",
    inputSchema: { type: "object", properties: {} }, run: () => agent.catalog().then((c) => c.map(({ quoteRaw, token, v2, ...x }) => x)) },
  { name: "hourglass_quote", description: "Price for whole GPU hours at today's locked rate. Buys nothing.",
    inputSchema: { type: "object", properties: { gpu: gpuArg, days: daysArg, hours: { type: "integer", minimum: 1 } }, required: ["gpu", "hours"] },
    run: (a) => agent.quote(a) },
  { name: "hourglass_balance", description: "The agent wallet's address, USDG, gas (ETH), hour tokens held and remaining spend budget.",
    inputSchema: { type: "object", properties: {} }, run: () => agent.balance() },
  { name: "hourglass_buy_hours", description: "Buy whole GPU hours with USDG at today's price. Spends real money on mainnet. Fails if the cost is above max_cost_usdg or above the remaining budget.",
    inputSchema: { type: "object", properties: { gpu: gpuArg, days: daysArg, hours: { type: "integer", minimum: 1 }, max_cost_usdg: { type: "number", exclusiveMinimum: 0 } },
      required: ["gpu", "hours", "max_cost_usdg"] },
    run: (a) => agent.buy({ gpu: a.gpu, days: a.days, hours: a.hours, maxCostUsdg: a.max_cost_usdg }) },
  { name: "hourglass_start_gpu", description: "Lock hours the wallet already holds and start a GPU session (Jupyter, optional SSH). Billing is per started minute; unused time returns on stop.",
    inputSchema: { type: "object", properties: { gpu: gpuArg, days: daysArg, hours: { type: "number", minimum: 0.25, description: "Hours to lock, in 0.25 steps" },
      ssh_key: { type: "string", description: "Optional SSH public key" } }, required: ["gpu", "hours"] },
    run: (a) => agent.startGpu({ gpu: a.gpu, days: a.days, hours: a.hours, sshKey: a.ssh_key }) },
  { name: "hourglass_gpu_access", description: "Jupyter URL, password and SSH command for a running session. If the GPU is still starting, says so; try again in a minute.",
    inputSchema: { type: "object", properties: { session_id: { type: "integer", minimum: 0 } }, required: ["session_id"] },
    run: (a) => agent.access(a.session_id).catch((e) => { if (e.status === 409 || e.status === 404) return { status: "STARTING", message: e.message }; throw e; }) },
  { name: "hourglass_stop_gpu", description: "Stop a GPU session. Used time is burned, the rest of the locked hours go back to the wallet.",
    inputSchema: { type: "object", properties: { session_id: { type: "integer", minimum: 0 } }, required: ["session_id"] },
    run: (a) => agent.stop(a.session_id) },
  { name: "hourglass_sessions", description: "This wallet's GPU sessions, open and closed.",
    inputSchema: { type: "object", properties: {} }, run: () => agent.sessions() },
];

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
async function handle(m) {
  const { id, method, params } = m;
  if (id === undefined) return; // notification
  const ok = (result) => send({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "initialize") {
    return ok({ protocolVersion: (params && params.protocolVersion) || "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: "hourglass", version: VERSION },
      instructions: "Hourglass sells prepaid GPU hours on Robinhood Chain, paid in USDG. Quote before buying, always pass a max cost, and stop sessions when the work is done." +
        (hasKey ? "" : " This server is read-only: it can list prices and quote, but not buy or run GPUs.") });
  }
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS.filter((t) => hasKey || READ_ONLY_TOOLS.includes(t.name)).map(({ run, ...t }) => t) });
  if (method === "tools/call") {
    const t = TOOLS.find((x) => x.name === (params && params.name));
    if (!t) return fail(-32602, `Unknown tool ${params && params.name}`);
    if (setupError) return ok({ content: [{ type: "text", text: `Not set up: ${setupError}` }], isError: true });
    if (!hasKey && !READ_ONLY_TOOLS.includes(t.name)) return ok({ content: [{ type: "text", text: READ_ONLY_MSG }], isError: true });
    try {
      const out = await t.run((params && params.arguments) || {});
      return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } catch (e) {
      return ok({ content: [{ type: "text", text: String((e && e.message) || e) }], isError: true });
    }
  }
  return fail(-32601, `Method not found: ${method}`);
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch (e) { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue; }
    handle(m).catch((e) => log("handler error:", e.message));
  }
});
