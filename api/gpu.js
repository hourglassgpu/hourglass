// GPU launcher (RunPod) for testnet and mainnet. Every call takes ?net=testnet|mainnet (testnet if missing)
// and optionally ?hg=0x… to pick an older Hourglass contract on that network (see _lib/nets.js).
//   GET  /api/gpu?action=status                 is the RunPod key set and accepted (never returns it)
//   GET  /api/gpu?action=pods&ids=1,2,3         public status of the GPUs for those sessions
//   POST /api/gpu?action=launch {id, sig, sshKey?}  start the GPU for an open session
//   POST /api/gpu?action=access {id, sig}           Jupyter link, password and SSH command
// sig is the session owner's signature of useMessage(id). Stopping is /api/keeper?action=stop, which
// settles on-chain and terminates the GPU. Every GPU also has stopAt set to the end of its locked hours.
// On mainnet, launching needs the mainnet bot to hold the keeper and operator roles (so sessions can be settled),
// and MAINNET_SESSIONS must not be "off". status reports this as live.
const evm = require("./_lib/evm");
const rp = require("./_lib/runpod");
const nets = require("./_lib/nets");

const SEL = { sessions: "0x83c4b7a3", series: "0xdc22cb6a", sessionCount: "0x73cd8336", owner: "0x8da5cb5b", keeper: "0xaced1661", operator: "0x570ca735" };
const u256 = (n) => BigInt(n).toString(16).padStart(64, "0");
const words = (h) => ((h || "").replace(/^0x/, "").match(/.{64}/g) || []);
const big = (w) => BigInt("0x" + (w || "0"));

function forNet(NET) {
const T = NET.tag;   // names this contract's GPUs and signed messages
const useMessage = (id) => nets.useMessage(NET, id);
const label = NET.name === "mainnet" ? "" : "Testnet ";
const ethCall = (data) => evm.rpc(NET.rpc, "eth_call", [{ to: NET.hourglass, data }, "latest"]);

async function readSession(id) {
  const count = Number(big(words(await ethCall(SEL.sessionCount))[0]));
  if (!Number.isInteger(id) || id < 0 || id >= count) return null;
  const w = words(await ethCall(SEL.sessions + u256(id)));
  const s = { id, user: evm.checksum("0x" + w[0].slice(24)), seriesId: Number(big(w[1])), lockedRaw: big(w[2]),
    locked: Number(big(w[2])) / 1e18, startedAt: Number(big(w[3])), open: big(w[4]) !== 0n };
  s.gpu = Number(big(words(await ethCall(SEL.series + u256(s.seriesId)))[1]));
  s.endsAt = s.startedAt + Math.ceil(s.locked * 3600);
  return s;
}
// If a GPU hasn't come up after a while because the machine had no free GPU, replace it (up to 3 tries,
// the last one on Secure Cloud). Returns the pod to show, with status STARTING until Jupyter answers.
const STUCK_AFTER = 150; // seconds
async function checkPod(sid, p) {
  const view = { ...p };
  if (await rp.reachable(p)) return view;
  view.status = String(p.status || "").toUpperCase() === "RUNNING" ? "STARTING" : p.status;
  const age = (Date.now() - Date.parse(p.createdAt || p.startedAt || 0)) / 1000;
  if (!(age > STUCK_AFTER)) return view;
  const lines = await rp.logs(p.id, T, sid, 20).catch(() => []);
  // Retry elsewhere if the machine had no free GPU, or if the container keeps failing to start there.
  if (!lines.some((l) => /not enough GPUs free|no longer any instances available|insufficient capacity|error starting container|OCI runtime create failed/i.test(l))) return view;
  const full = await rp.getPod(p.id).catch(() => p);
  const env = full.env || {};
  const attempt = Number(env.HG_ATTEMPT || 1) + 1, stopAt = Number(env.HG_STOP_AT || 0);
  await rp.terminate(p.id);
  if (attempt > 3 || !(stopAt - Date.now() / 1000 > 180)) return { ...view, status: "FAILED", note: "No free GPU right now. Stop the session to get your hours back." };
  const s = await readSession(sid);
  if (!s || !s.open) return { ...view, status: "TERMINATED" };
  const np = await rp.createPod({ net: T, sessionId: sid, gpu: s.gpu, stopAt, sshKey: env.PUBLIC_KEY || "", attempt });
  return { ...np, status: "STARTING", note: attempt >= 3 ? "Retrying on a data-centre GPU." : "That machine was busy. Trying another one." };
}

const findPod = async (id) => (await rp.listPods()).find((p) => p.name === rp.podName(T, id) && rp.active(p)) || null;

// Can sessions on this network be settled? Testnet keeps its old behaviour; mainnet needs the bot in both roles.
async function botReady() {
  if (NET.name !== "mainnet") return true;
  const b = nets.bot(NET);
  if (!b || !nets.sessionsAllowed(NET)) return false;
  const [o, k, op] = await Promise.all([SEL.owner, SEL.keeper, SEL.operator].map((x) => ethCall(x).then((h) => evm.checksum("0x" + words(h)[0].slice(24))).catch(() => null)));
  return !!o && o !== b.address && k === b.address && op === b.address;
}

return async (req, res, u) => {
  const action = u.searchParams.get("action") || "status";
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  const reply = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
  try {
    if (action === "status") {
      if (!rp.key()) return reply(200, { network: NET.name, hourglass: NET.hourglass, tag: T, provider: "runpod", configured: false, accepted: false, live: false });
      try {
        const [pods, ready] = await Promise.all([rp.listPods(), botReady()]);
        return reply(200, { network: NET.name, hourglass: NET.hourglass, tag: T, provider: "runpod", configured: true, accepted: true, botReady: ready, live: ready,
          running: pods.filter((p) => rp.onNet(NET.name, p.name) && rp.active(p)).length,
          limits: { gpus: rp.ALLOWED(NET.name).map((g) => rp.GPU[g].name), maxPods: rp.MAX_PODS(NET.name), maxHours: rp.MAX_HOURS(NET.name) } });
      } catch (e) { return reply(200, { network: NET.name, provider: "runpod", configured: true, accepted: false, live: false, httpStatus: e.status || null }); }
    }
    if (!rp.key()) return reply(503, { error: "GPU provider isn't connected." });

    if (action === "pods") {
      const ids = (u.searchParams.get("ids") || "").split(",").map(Number).filter((x) => Number.isInteger(x) && x >= 0).slice(0, 50);
      const pods = await rp.listPods();
      const out = {};
      for (const p of pods) {
        const sid = rp.sessionOf(T, p.name);
        if (sid == null || !ids.includes(sid) || !rp.active(p)) continue;
        const v = await checkPod(sid, p);
        out[sid] = { ...rp.access(T, sid, v, false), status: v.status, note: v.note };
      }
      return reply(200, { network: NET.name, hourglass: NET.hourglass, pods: out });
    }

    if (action === "logs") {
      const sid = Number(u.searchParams.get("id"));
      const pod = await findPod(sid);
      if (!pod) return reply(404, { error: "No GPU for this session." });
      return reply(200, { podId: pod.id, status: pod.status, lines: await rp.logs(pod.id, T, sid) });
    }

    if (action !== "launch" && action !== "access") return reply(400, { error: "Unknown action" });
    if (req.method !== "POST") return reply(405, { error: "Use POST" });
    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const id = Number(body && body.id);
    const s = await readSession(id);
    if (!s) return reply(400, { error: "Unknown session" });
    const signer = evm.verifyMessage(useMessage(id), String((body && body.sig) || ""));
    if (!signer || signer.toLowerCase() !== s.user.toLowerCase()) return reply(403, { error: "Only the wallet that started this session can use it." });

    if (action === "access") {
      const pod = await findPod(id);
      if (!pod) return reply(404, { error: "No GPU is running for this session." });
      const full = await rp.getPod(pod.id).catch(() => pod);
      if (!(await rp.reachable(full))) {
        const v = await checkPod(id, full).catch(() => null);
        return reply(409, { error: (v && v.note) || "The GPU is still starting. Try again in a minute.", status: (v && v.status) || "STARTING" });
      }
      return reply(200, rp.access(T, id, full, true));
    }

    // launch
    if (!s.open) return reply(409, { error: "This session is closed." });
    const existing = await findPod(id);
    if (existing) return reply(200, rp.access(T, id, existing, false));
    if (!(await botReady())) return reply(503, { error: "GPU sessions aren't open on this network yet." });
    if (!rp.ALLOWED(NET.name).includes(s.gpu)) return reply(400, { error: `${label}GPUs are limited to ${rp.ALLOWED(NET.name).map((g) => rp.GPU[g].name).join(", ")} for now.` });
    if (s.locked > rp.MAX_HOURS(NET.name)) return reply(400, { error: `${label}GPU sessions are limited to ${rp.MAX_HOURS(NET.name)} h. Start a shorter session.` });
    const now = Math.floor(Date.now() / 1000);
    if (s.endsAt - now < 120) return reply(400, { error: "Less than 2 minutes left in this session." });
    const running = (await rp.listPods()).filter((p) => rp.onNet(NET.name, p.name) && rp.active(p));
    if (running.length >= rp.MAX_PODS(NET.name)) return reply(429, { error: "All GPUs are busy right now. Try again in a few minutes." });
    let sshKey = String((body && body.sshKey) || "").trim();
    if (sshKey && !/^(ssh-(ed25519|rsa)|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/=]+( [^\n]{0,100})?$/.test(sshKey)) return reply(400, { error: "That doesn't look like an SSH public key." });
    const pod = await rp.createPod({ net: T, sessionId: id, gpu: s.gpu, stopAt: s.endsAt + 60, sshKey });
    return reply(201, rp.access(T, id, pod, false));
  } catch (e) {
    return reply(502, { error: String((e && e.message) || e) });
  }
};
}

const handlers = {};
module.exports = (req, res) => {
  const u = new URL(req.url, "http://x");
  const NET = nets.pick(u);
  return (handlers[NET.tag] = handlers[NET.tag] || forNet(NET))(req, res, u);
};
