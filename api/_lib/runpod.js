// RunPod REST v2 helpers for the GPU launcher. The API key stays on the server (RUNPOD_API_KEY).
const crypto = require("crypto");
const API = "https://api.runpod.io/v2";

// Contract gpu id -> RunPod GPU type and cloud. Limits are per network:
//   testnet: GPU_ALLOWED (default RTX 4090 only), GPU_MAX_PODS (1), GPU_MAX_HOURS (1)
//   mainnet: GPU_ALLOWED_MAINNET (default all five), GPU_MAX_PODS_MAINNET (3), GPU_MAX_HOURS_MAINNET (24)
// Pods are named hg-<tag>-s<session>, where tag names the contract (see nets.js), so sessions on two
// contracts never share a GPU or a password.
const GPU = {
  0: { id: "NVIDIA GeForce RTX 4090", cloud: "COMMUNITY", name: "RTX 4090" },
  1: { id: "NVIDIA A100 80GB PCIe", cloud: "SECURE", name: "A100 80GB" },
  2: { id: "NVIDIA H100 80GB HBM3", cloud: "SECURE", name: "H100" },
  3: { id: "NVIDIA H200", cloud: "COMMUNITY", name: "H200" },
  4: { id: "NVIDIA B200", cloud: "COMMUNITY", name: "B200" },
};
const IMAGE = () => process.env.GPU_IMAGE || "runpod/pytorch:2.4.0-py3.11-cuda12.4.1-devel-ubuntu22.04";
const lim = (name, net, test, main) => process.env[net === "mainnet" ? name + "_MAINNET" : name] || (net === "mainnet" ? main : test);
const ALLOWED = (net) => String(lim("GPU_ALLOWED", net, "0", "0,1,2,3,4")).split(",").map((x) => Number(x.trim())).filter((x) => x in GPU);
const MAX_PODS = (net) => Number(lim("GPU_MAX_PODS", net, 1, 3));
const MAX_HOURS = (net) => Number(lim("GPU_MAX_HOURS", net, 1, 24));

const key = () => (process.env.RUNPOD_API_KEY || "").trim();
const podName = (tag, sessionId) => `hg-${tag}-s${sessionId}`;
const sessionOf = (tag, name) => { const m = new RegExp(`^hg-${tag}-s(\\d+)$`).exec(name || ""); return m ? Number(m[1]) : null; };
// Any Hourglass GPU on this network, whichever contract it belongs to (for the per-network pod limit).
const onNet = (net, name) => new RegExp(`^hg-${net}(-v\\d+)?-s\\d+$`).test(name || "");
// Per-session Jupyter password, derived from the server secret so nothing has to be stored.
const password = (net, sessionId) => crypto.createHmac("sha256", key()).update(`jupyter:${net}:${sessionId}`).digest("hex").slice(0, 20);

async function call(method, path, body) {
  const r = await fetch(API + path, { method, headers: { Authorization: `Bearer ${key()}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
  if (!r.ok) {
    const msg = (j && (j.message || j.error || (j.errors && JSON.stringify(j.errors)))) || text || "HTTP " + r.status;
    const err = new Error(`RunPod ${r.status}: ${String(msg).slice(0, 300)}`); err.status = r.status; throw err;
  }
  return j;
}
const listPods = async () => { const j = await call("GET", "/pods"); return Array.isArray(j) ? j : (j && (j.pods || j.data || j.items)) || []; };
const getPod = (id) => call("GET", `/pods/${encodeURIComponent(id)}`);
const terminate = (id) => call("DELETE", `/pods/${encodeURIComponent(id)}`).catch((e) => { if (e.status !== 404) throw e; });
const active = (p) => !["TERMINATED", "EXITED", "ERROR"].includes(String(p.status || "").toUpperCase());

// attempt 1-2 use the GPU's normal cloud; later attempts fall back to SECURE (data-centre machines).
function createPod({ net, sessionId, gpu, stopAt, sshKey, attempt = 1 }) {
  const g = GPU[gpu];
  const env = { JUPYTER_PASSWORD: password(net, sessionId), HG_ATTEMPT: String(attempt), HG_STOP_AT: String(stopAt) };
  if (sshKey) env.PUBLIC_KEY = sshKey;
  return call("POST", "/pods", {
    name: podName(net, sessionId), image: IMAGE(), gpu: { id: g.id, count: 1 }, cloud: attempt >= 3 ? "SECURE" : g.cloud,
    disk: 30, ports: ["8888/http", "22/tcp"], env, stopAt: new Date(stopAt * 1000).toISOString(),
  });
}

// RunPod can report RUNNING while the container never started (e.g. the host's GPU was taken).
// The Jupyter proxy answers only once the container is really up.
async function reachable(pod) {
  if (!pod || !pod.id || String(pod.status || "").toUpperCase() !== "RUNNING") return false;
  try {
    const r = await fetch(`https://${pod.id}-8888.proxy.runpod.net/`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(4000) });
    return r.status !== 404 && r.status < 500;
  } catch (e) { return false; }
}

// What the buyer sees: status and how to connect. Password only when asked for by the session owner.
function access(net, sessionId, pod, withSecret) {
  const p = pod || {};
  const ssh = p.ssh && (p.ssh.direct || p.ssh.proxy);
  return {
    podId: p.id || null, status: p.status || null, gpu: p.gpu && (p.gpu.displayName || p.gpu.id) || null, cost: p.cost ?? null,
    jupyterUrl: p.id ? `https://${p.id}-8888.proxy.runpod.net/lab` : null,
    password: withSecret ? password(net, sessionId) : undefined,
    ssh: withSecret && ssh ? (ssh.command || `ssh ${ssh.username || "root"}@${ssh.host} -p ${ssh.port}`) : undefined,
  };
}

// Recent log lines (system + container), read from the SSE stream for a few seconds. Secrets are redacted.
async function logs(podId, net, sessionId, tail = 60) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
  const lines = [];
  try {
    const r = await fetch(`${API}/pods/${encodeURIComponent(podId)}/logs?tail=${tail}`, { headers: { Authorization: `Bearer ${key()}` }, signal: ctl.signal });
    if (!r.ok) return [`(logs unavailable: HTTP ${r.status})`];
    const dec = new TextDecoder(); let buf = "";
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i; while ((i = buf.indexOf("\n")) >= 0) {
        const ln = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (ln.startsWith("data:")) { try { const d = JSON.parse(ln.slice(5)); lines.push(`${d.ts || ""} [${d.source || ""}] ${d.line || ""}`); } catch (e) { /* skip */ } }
      }
      if (lines.length >= tail) break;
    }
  } catch (e) { /* timeout ends the read */ } finally { clearTimeout(t); }
  const pw = password(net, sessionId);
  return lines.map((l) => l.split(pw).join("[redacted]").replace(/(token|password|PASSWORD|key)=\S+/g, "$1=[redacted]"));
}

module.exports = { onNet, reachable, logs, GPU, ALLOWED, MAX_PODS, MAX_HOURS, key, podName, sessionOf, listPods, getPod, terminate, active, createPod, access };
