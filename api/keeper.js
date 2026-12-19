// Hourglass keeper bot, for testnet and mainnet. Every call takes ?net=testnet|mainnet (testnet if missing).
// A network can have an older Hourglass contract next to the current one (see _lib/nets.js); ?hg=0x… picks it.
//   GET  /api/keeper                     run a tick on every contract: re-post stale prices (current contract
//                                        only), settle sessions whose hours ran out, shut down their GPUs
//   GET  /api/keeper?action=status       bot address, gas balance, roles, price ages (current contract, or ?hg=)
//   GET  /api/keeper?action=sessions&user=0x…   that wallet's sessions on every contract
//   POST /api/keeper?action=stop&hg=0x…  {id, sig}   stop a session; sig is the user's signature of stopMessage
// The bot signs with KEEPER_KEY_TESTNET or KEEPER_KEY_MAINNET: a wallet used only by this bot that holds the
// keeper and operator roles. On mainnet the bot refuses to run if that wallet is also the contract owner.
// Settling pays the operator (the bot wallet) the reserve share for used hours, in USDG.
// "Used" is the wall-clock time since the session started, billed per started minute. If a GPU was launched for
// the session (api/gpu.js), stopping or running out of hours also terminates it.
const evm = require("./_lib/evm");
const rp = require("./_lib/runpod");
const nets = require("./_lib/nets");

const GPU_KEYS = ["rtx4090", "a100", "h100", "h200", "b200"];   // contract GPU ids 0..4
const SEL = {
  owner: "0x8da5cb5b", keeper: "0xaced1661", operator: "0x570ca735", paused: "0x5c975abb",
  marketPrice: "0x81bb4381", priceUpdatedAt: "0x1faedb33", postPrice: "0x5defc311",
  sessionCount: "0x73cd8336", sessions: "0x83c4b7a3", settle: "0x9a9c29f6",
};
const REPOST_AFTER = 6 * 3600;    // seconds; the daily cron always re-posts, well inside the contract's 26 h limit
const MAX_STEP = 0.145;           // the contract rejects keeper moves over 15%
const SCAN = 300;                 // how many recent sessions to look at

const u256 = (n) => BigInt(n).toString(16).padStart(64, "0");
const words = (h) => ((h || "").replace(/^0x/, "").match(/.{64}/g) || []);
const big = (w) => BigInt("0x" + (w || "0"));
const addrOf = (w) => evm.checksum("0x" + w.slice(24));

function forNet(NET) {
const stopMessage = (id) => nets.stopMessage(NET, id);
const GPUS = NET.version >= 3 ? [0, 1, 2, 3, 4] : [0, 1, 2];

async function batch(calls) {
  if (!calls.length) return [];
  const body = calls.map((c, i) => ({ jsonrpc: "2.0", id: i, method: "eth_call", params: [{ to: NET.hourglass, data: c }, "latest"] }));
  try {
    const r = await fetch(NET.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!Array.isArray(j)) throw new Error("no batch");
    const out = new Array(calls.length).fill(null);
    j.forEach((x) => { if (x && typeof x.id === "number" && !x.error) out[x.id] = x.result; });
    return out;
  } catch (e) {
    const out = [];
    for (const c of calls) out.push(await evm.rpc(NET.rpc, "eth_call", [{ to: NET.hourglass, data: c }, "latest"]).catch(() => null));
    return out;
  }
}

const bot = () => nets.bot(NET);

async function readState() {
  const [owner, keeper, operator, paused, count, ...px] = await batch([SEL.owner, SEL.keeper, SEL.operator, SEL.paused, SEL.sessionCount,
    ...GPUS.flatMap((g) => [SEL.marketPrice + u256(g), SEL.priceUpdatedAt + u256(g)])]);
  const now = Math.floor(Date.now() / 1000);
  return {
    owner: owner && addrOf(words(owner)[0]), keeper: keeper && addrOf(words(keeper)[0]), operator: operator && addrOf(words(operator)[0]),
    paused: paused ? big(words(paused)[0]) !== 0n : null, sessionCount: count ? Number(big(words(count)[0])) : 0,
    prices: GPUS.map((g) => {
      const price = px[g * 2] ? big(words(px[g * 2])[0]) : 0n, at = px[g * 2 + 1] ? Number(big(words(px[g * 2 + 1])[0])) : 0;
      return { gpu: g, key: GPU_KEYS[g], price: Number(price) / 1e6, raw: price, updatedAt: at, ageHours: at ? +((now - at) / 3600).toFixed(2) : null };
    }),
  };
}

async function readSessions(count) {
  const from = Math.max(0, count - SCAN);
  const ids = []; for (let i = from; i < count; i++) ids.push(i);
  const res = await batch(ids.map((i) => SEL.sessions + u256(i)));
  return ids.map((id, k) => {
    const w = words(res[k]);
    if (w.length < 5) return null;
    return { id, user: addrOf(w[0]), seriesId: Number(big(w[1])), lockedRaw: big(w[2]), locked: Number(big(w[2])) / 1e18,
      startedAt: Number(big(w[3])), open: big(w[4]) !== 0n };
  }).filter(Boolean);
}

// Hours used so far, billed per started minute, never more than what's locked (18 decimals).
function usedSoFar(s, now) {
  const minutes = BigInt(Math.max(1, Math.ceil((now - s.startedAt) / 60)));
  const used = (minutes * 10n ** 18n) / 60n;
  return used > s.lockedRaw ? s.lockedRaw : used;
}

// Sends transactions from the bot with consecutive nonces.
async function sender(b) {
  let nonce = BigInt(await evm.rpc(NET.rpc, "eth_getTransactionCount", [b.address, "pending"]));
  const gp = BigInt(await evm.rpc(NET.rpc, "eth_gasPrice", []));
  const gasPrice = (gp * 125n) / 100n + 1n;
  return async (data) => {
    const est = BigInt(await evm.rpc(NET.rpc, "eth_estimateGas", [{ from: b.address, to: NET.hourglass, data }]));
    const tx = evm.signTx({ nonce, gasPrice, gas: (est * 130n) / 100n + 10000n, to: NET.hourglass, data, chainId: NET.chainId }, b.key);
    const hash = await evm.rpc(NET.rpc, "eth_sendRawTransaction", [tx.raw]);
    nonce += 1n;
    return hash;
  };
}

// Terminate GPUs whose session is closed or out of hours. Runs even if the bot isn't ready, to protect credit.
async function cleanupGpus(sessions, only) {
  if (!rp.key()) return [];
  const out = [];
  const now = Math.floor(Date.now() / 1000);
  const byId = new Map(sessions.map((x) => [x.id, x]));
  for (const p of await rp.listPods()) {
    const sid = rp.sessionOf(NET.tag, p.name);
    if (sid == null || String(p.status || "").toUpperCase() === "TERMINATED" || (only != null && sid !== only)) continue;
    const s = byId.get(sid);
    if (only != null || !s || !s.open || now >= s.startedAt + Math.ceil(s.locked * 3600)) {
      try { await rp.terminate(p.id); out.push({ action: "terminateGpu", session: sid, pod: p.id }); }
      catch (e) { out.push({ action: "terminateGpu", session: sid, error: e.message }); }
    }
  }
  return out;
}

async function tick(req, b, st) {
  const done = [], errors = [];
  const now = Math.floor(Date.now() / 1000);
  const send = await sender(b);

  // 1. Prices (current contract only: an older contract no longer sells, so its prices are left to go stale)
  const stale = NET.current ? st.prices.filter((p) => !p.updatedAt || now - p.updatedAt > REPOST_AFTER) : [];
  if (stale.length) {
    let feed = null;
    try { feed = await (await fetch(`https://${req.headers.host}/api/prices`)).json(); } catch (e) { errors.push("price feed: " + e.message); }
    for (const p of stale) {
      const g = feed && (feed.gpus || []).find((x) => x.key === p.key);
      if (!g || !(g.price > 0)) { errors.push(`no market price for ${p.key}`); continue; }
      let target = g.price;
      if (p.price > 0) target = Math.min(p.price * (1 + MAX_STEP), Math.max(p.price * (1 - MAX_STEP), target));
      try {
        const hash = await send(SEL.postPrice + u256(p.gpu) + u256(Math.round(target * 1e6)));
        done.push({ action: "postPrice", gpu: p.key, price: +target.toFixed(6), hash });
      } catch (e) { errors.push(`postPrice ${p.key}: ${e.message}`); }
    }
  }

  // 2. Sessions whose locked hours have run out
  const sessions = await readSessions(st.sessionCount);
  for (const s of sessions.filter((x) => x.open && now >= x.startedAt + Math.ceil(x.locked * 3600)).slice(0, 10)) {
    try {
      const hash = await send(SEL.settle + u256(s.id) + u256(s.lockedRaw));
      done.push({ action: "settle", session: s.id, used: s.locked, hash });
    } catch (e) { errors.push(`settle #${s.id}: ${e.message}`); }
  }
  // 3. GPUs for sessions that are now closed or out of hours
  const after = sessions.map((x) => (done.some((d) => d.action === "settle" && d.session === x.id) ? { ...x, open: false } : x));
  try { done.push(...(await cleanupGpus(after))); } catch (e) { errors.push("gpu cleanup: " + e.message); }
  return { done, errors };
}

return async (req, res, u) => {
  const action = u.searchParams.get("action") || "tick";
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  const reply = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
  try {
    const b = bot();
    if (action === "sessions") {
      const user = u.searchParams.get("user") || "";
      if (!/^0x[0-9a-fA-F]{40}$/.test(user)) return reply(400, { error: "Pass ?user=0x…" });
      const st = await readState();
      const all = await readSessions(st.sessionCount);
      const now = Math.floor(Date.now() / 1000);
      const botReady = !!b && st.operator === b.address && !(NET.name === "mainnet" && st.owner === b.address);
      const mine = all.filter((s) => s.user.toLowerCase() === user.toLowerCase()).reverse().map((s) => ({
        id: s.id, seriesId: s.seriesId, locked: s.locked, startedAt: s.startedAt * 1000, open: s.open,
        usedSoFar: s.open ? Number(usedSoFar(s, now)) / 1e18 : null,
        hourglass: NET.hourglass, tag: NET.tag, current: NET.current, botReady,
        useMessage: nets.useMessage(NET, s.id), stopMessage: stopMessage(s.id) }));
      return reply(200, { network: NET.name, hourglass: NET.hourglass, tag: NET.tag, botReady, stopMessage: stopMessage("{id}"), sessions: mine });
    }

    const st = await readState();
    const ownerIsBot = !!b && NET.name === "mainnet" && st.owner === b.address;
    const ready = !!b && !ownerIsBot && st.keeper === b.address && st.operator === b.address;
    let eth = null;
    if (b) { try { eth = Number(BigInt(await evm.rpc(NET.rpc, "eth_getBalance", [b.address, "latest"]))) / 1e18; } catch (e) { /* ignore */ } }
    const status = { network: NET.name, hourglass: NET.hourglass, version: NET.version, tag: NET.tag, current: NET.current, configured: !!b, bot: b ? b.address : null, botEth: eth, ready, ownerIsBot,
      sessionsAllowed: nets.sessionsAllowed(NET),
      owner: st.owner, keeper: st.keeper, operator: st.operator, paused: st.paused, sessionCount: st.sessionCount,
      prices: st.prices.map(({ raw, ...p }) => p) };

    if (action === "status") return reply(200, status);

    if (action === "stop") {
      if (req.method !== "POST") return reply(405, { error: "Use POST" });
      if (!ready) return reply(503, { error: "The keeper bot isn't set up yet.", status });
      let body = req.body;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
      const id = Number(body && body.id);
      if (!Number.isInteger(id) || id < 0 || id >= st.sessionCount) return reply(400, { error: "Unknown session" });
      const [raw] = await batch([SEL.sessions + u256(id)]);
      const w = words(raw);
      const s = { id, user: addrOf(w[0]), lockedRaw: big(w[2]), locked: Number(big(w[2])) / 1e18, startedAt: Number(big(w[3])), open: big(w[4]) !== 0n };
      if (!s.open) return reply(409, { error: "This session is already closed." });
      const signer = evm.verifyMessage(stopMessage(id), String((body && body.sig) || ""));
      if (!signer || signer.toLowerCase() !== s.user.toLowerCase()) return reply(403, { error: "Only the wallet that started this session can stop it." });
      const used = usedSoFar(s, Math.floor(Date.now() / 1000));
      const send = await sender(b);
      const hash = await send(SEL.settle + u256(id) + u256(used));
      let gpu = [];
      try { gpu = await cleanupGpus([{ ...s, open: false }], id); } catch (e) { gpu = [{ action: "terminateGpu", session: id, error: e.message }]; }
      return reply(200, { hash, used: Number(used) / 1e18, returned: Number(s.lockedRaw - used) / 1e18, gpu });
    }

    // tick (also what the daily cron calls)
    if (!ready) {
      let gpu = []; try { gpu = await cleanupGpus(await readSessions(st.sessionCount)); } catch (e) { /* ignore */ }
      return reply(200, { ...status, note: "Bot not ready: only GPU cleanup ran.", done: gpu });
    }
    if (st.paused) return reply(200, { ...status, note: "Contract paused: nothing done." });
    const result = await tick(req, b, st);
    return reply(200, { ...status, ...result });
  } catch (e) {
    return reply(502, { error: String((e && e.message) || e) });
  }
};
}

const handlers = {};
const handlerFor = (NET) => (handlers[NET.tag] = handlers[NET.tag] || forNet(NET));

// Runs one contract's handler and returns its JSON instead of sending it.
function capture(NET, req, u) {
  return new Promise((resolve) => {
    const fake = { statusCode: 200, setHeader() {}, end(body) { let j = null; try { j = JSON.parse(body); } catch (e) { j = { error: String(body) }; } resolve({ code: this.statusCode, body: j }); } };
    Promise.resolve(handlerFor(NET)(req, fake, u)).catch((e) => resolve({ code: 502, body: { error: String((e && e.message) || e) } }));
  });
}

module.exports = async (req, res) => {
  const u = new URL(req.url, "http://x");
  const action = u.searchParams.get("action") || "tick";
  const list = nets.all(u);
  // With ?hg=, or with a single contract on the network, behave exactly as before.
  if (u.searchParams.get("hg") || list.length < 2 || (action !== "tick" && action !== "sessions")) return handlerFor(nets.pick(u))(req, res, u);
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  const results = [];
  for (const NET of list) results.push({ NET, ...(await capture(NET, req, u)) });   // one at a time: they share the bot's nonce
  const [cur, ...older] = results;
  if (action === "sessions") {
    if (cur.code !== 200) { res.statusCode = cur.code; return res.end(JSON.stringify(cur.body)); }
    const sessions = results.flatMap((r) => (r.code === 200 && r.body.sessions) || []);
    res.statusCode = 200;
    return res.end(JSON.stringify({ ...cur.body, sessions }));
  }
  res.statusCode = cur.code;
  res.end(JSON.stringify({ ...cur.body, older: older.map((r) => ({ hourglass: r.NET.hourglass, tag: r.NET.tag, code: r.code,
    done: r.body.done || [], errors: r.body.errors || (r.body.error ? [r.body.error] : []), note: r.body.note })) }));
};
