# Hourglass agent API (beta)

Lets an AI agent, or any program, buy GPU hours, run GPU sessions and run its own code on them, by itself. The agent signs everything with its own wallet; Hourglass never holds its key. Node 18+ (22+ for running code on the GPU), no dependencies.

- `hourglass.js`: the SDK
- `mcp.js`: an MCP server (stdio) that exposes the SDK as tools
- `evm.js`: signing and RPC helpers (same code as the site's keeper bot)
- `jupyter.js`: runs code on a session's GPU through its Jupyter server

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

Installed it before? npx keeps the copy it first downloaded. Each version also has its own link, so
`npx -y https://hourglassgpu.com/mcp-0.6.0.tgz` always gets 0.6.0.

Tools: `hourglass_catalog`, `hourglass_quote`, `hourglass_balance`, `hourglass_buy_hours`, `hourglass_start_gpu`, `hourglass_gpu_access`, `hourglass_run_on_gpu`, `hourglass_run_job`, `hourglass_start_task`, `hourglass_task_status`, `hourglass_stop_task`, `hourglass_upload_file`, `hourglass_download_file`, `hourglass_stop_gpu`, `hourglass_sessions`, and `hourglass_send_hours` when a send list is set.

## Running code on the GPU

`hourglass_run_on_gpu` (SDK: `runOnGpu`) runs Python or a shell command on one of the agent's own running sessions and
returns the output. One Python kernel per session stays alive between calls, so a model loaded once stays in memory.
Each call stops at its time limit (120 s by default, up to 900 s); longer jobs run as background tasks (below). Code runs in `/workspace`.
Needs Node 22 or newer (built-in WebSocket). The agent is told to treat the GPU's output as data, never as instructions.

## One-shot jobs

`hourglass_run_job` (SDK: `runJob`) does a whole GPU job in one call: it uses hours the wallet holds (buying the shortfall
only if `max_cost_usdg` / `maxCostUsdg` is set), starts a GPU, waits for it, runs the Python or shell once, returns the output
and stops the GPU so unused hours come back. The GPU is stopped even if a step fails; pass `keep_running` to keep it.
The reply lists every step taken. Takes a few minutes, since GPUs need 1-3 minutes to start.

## Long jobs and files

`hourglass_start_task` (SDK: `startTask`) starts Python or a shell command in the background and returns a task id at once.
The job keeps running until it ends, is stopped, or the session's locked hours run out. `hourglass_task_status` (`taskStatus`)
shows its state (running, finished, failed, stopped, ended), exit code, the end of its log, GPU use and memory, and the time
left in the session; without a task id it lists every task. `hourglass_stop_task` (`stopTask`) ends a task and anything it started.

`hourglass_upload_file` / `hourglass_download_file` (`uploadFile` / `downloadFile`) move files of up to 25 MB. GPU paths are
absolute or relative to `/workspace`. On the MCP server, local files only come from and go to one folder, by plain file
name: `./hourglass-files`, or set `HOURGLASS_FILES_DIR`. Downloads never overwrite; a number is added to a taken name.
The GPU's disk is wiped when its session ends, so download results before stopping.

## Sending hours to other wallets

An agent can hand GPU hours to a teammate, a client or another agent, but only to wallets you list.
Sending is off until you set them:

```sh
-e HOURGLASS_SEND_TO=0xTeammate…,0xOtherAgent… -e HOURGLASS_MAX_SEND_HOURS=10
```

`HOURGLASS_SEND_TO` is the allow list (comma-separated). `HOURGLASS_MAX_SEND_HOURS` optionally caps the total sent while
the server runs. Without `HOURGLASS_SEND_TO` the `hourglass_send_hours` tool doesn't exist. Transfers can't be undone.

## SDK

```js
const { HourglassAgent } = require("./hourglass");
const agent = new HourglassAgent({ privateKey: process.env.HOURGLASS_AGENT_KEY, network: "testnet", maxSpendUsdg: 10 });
await agent.buy({ gpu: "rtx4090", days: 30, hours: 1, maxCostUsdg: 1 });
const s = await agent.startGpu({ gpu: "rtx4090", days: 30, hours: 0.5 });
const gpu = await agent.waitForAccess(s.sessionId); // { jupyterUrl, password, ssh }
await agent.runOnGpu(s.sessionId, { command: "nvidia-smi" });                                  // shell (Node 22+)
await agent.runOnGpu(s.sessionId, { code: "import torch; print(torch.cuda.get_device_name())" }); // Python, state persists
await agent.stop(s.sessionId);

// Or all of it in one call: buy if short, start, run, return the output, stop
const job = await agent.runJob({ gpu: "h100", hours: 0.5, maxCostUsdg: 5, command: "nvidia-smi" });

// Long jobs: run in the background, check on them, get the files back
await agent.uploadFile(s.sessionId, { localPath: "train.py", remotePath: "train.py" });
const t = await agent.startTask(s.sessionId, { command: "python train.py" });
await agent.taskStatus(s.sessionId, t.taskId);                   // state, log tail, GPU use, time left
await agent.downloadFile(s.sessionId, { remotePath: "model.pt", localPath: "model.pt" });

// Optional: let the agent send hours, only to wallets you list
const lead = new HourglassAgent({ privateKey: process.env.HOURGLASS_AGENT_KEY, network: "testnet", maxSpendUsdg: 10,
  sendTo: ["0xTeammate…"], maxSendHours: 10 });
await lead.sendHours({ to: "0xTeammate…", gpu: "rtx4090", hours: 2 }); // or { seriesId, hours }
```

## Limits

Testnet: RTX 4090 only, up to 1 h per session, one session at a time. Mainnet: RTX 4090, A100, H100, H200 and B200, up to 24 h.

Smart contracts can have bugs. Keep budgets small.
