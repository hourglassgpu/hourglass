// GET /api/series?net=testnet|mainnet[&owner=0x…][&fresh=1]
// Reads every Hourglass series (and optionally one wallet's balances) in batched JSON-RPC calls,
// so the browser makes one request to this site instead of dozens to the chain.
// `series` is the current contract. If the network also has older contracts (see _lib/nets.js), they come in
// `older`, each with its own series, so holders can still use and swap back those hours.
const nets = require("./_lib/nets");
const SEL = { decimals: "0x313ce567", seriesCount: "0xd7f2c0ef", series: "0xdc22cb6a", quote: "0xed1bd76c",
  symbol: "0x95d89b41", balanceOf: "0x70a08231", version: "0xffa1ad74" };

const pad = (h) => h.replace(/^0x/, "").padStart(64, "0");
const u256 = (n) => pad(BigInt(n).toString(16));
const words = (h) => ((h || "").replace(/^0x/, "").match(/.{64}/g) || []);
const big = (w) => BigInt("0x" + (w || "0"));
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
function decodeString(hex) {
  const h = (hex || "").replace(/^0x/, "");
  const len = parseInt(h.slice(64, 128), 16) || 0;
  return Buffer.from(h.slice(128, 128 + len * 2), "hex").toString("utf8");
}

// Batched eth_call: one HTTP request per batch. Falls back to single calls if the node refuses batches.
async function batchCall(rpc, calls) {
  if (!calls.length) return [];
  const body = calls.map((c, i) => ({ jsonrpc: "2.0", id: i, method: "eth_call", params: [{ to: c.to, data: c.data }, "latest"] }));
  try {
    const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!Array.isArray(j)) throw new Error("no batch");
    const out = new Array(calls.length).fill(null);
    j.forEach((x) => { if (x && typeof x.id === "number" && !x.error) out[x.id] = x.result; });
    return out;
  } catch (e) {
    const out = [];
    for (let i = 0; i < calls.length; i += 4) {
      const part = await Promise.all(calls.slice(i, i + 4).map((c) =>
        fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: c.to, data: c.data }, "latest"] }) })
          .then((r) => r.json()).then((x) => (x.error ? null : x.result)).catch(() => null)));
      out.push(...part);
    }
    return out;
  }
}

async function readContract(n, owner) {
    const [decHex, countHex, verHex] = await batchCall(n.rpc, [{ to: n.usdg, data: SEL.decimals }, { to: n.hourglass, data: SEL.seriesCount },
      { to: n.hourglass, data: SEL.version }]);
    const version = verHex && words(verHex).length ? Number(big(words(verHex)[0])) : 1; // v1 has no VERSION()
    if (countHex == null) throw new Error("Couldn't read seriesCount");
    const dec = decHex ? Number(big(words(decHex)[0])) : 6;
    const count = Number(big(words(countHex)[0]));
    const second = [];
    for (let i = 0; i < count; i++) {
      second.push({ to: n.hourglass, data: SEL.series + u256(i) }, { to: n.hourglass, data: SEL.quote + u256(i) });
    }
    const r2 = await batchCall(n.rpc, second);
    const series = [];
    for (let i = 0; i < count; i++) {
      const w = words(r2[i * 2]);
      if (w.length < 8) throw new Error("Couldn't read series " + i);
      series.push({ id: i, token: "0x" + w[0].slice(24), gpu: Number(big(w[1])), premiumBps: Number(big(w[2])),
        expiry: Number(big(w[3])) * 1000, cap: Number(big(w[4])), sold: Number(big(w[5])), active: big(w[7]) !== 0n,
        quote: r2[i * 2 + 1] ? Number(big(words(r2[i * 2 + 1])[0])) / 10 ** dec : null });
    }
    const third = series.map((s) => ({ to: s.token, data: SEL.symbol }));
    const withBal = isAddr(owner);
    if (withBal) series.forEach((s) => third.push({ to: s.token, data: SEL.balanceOf + pad(owner.toLowerCase()) }));
    const r3 = await batchCall(n.rpc, third);
    series.forEach((s, i) => {
      s.symbol = r3[i] ? decodeString(r3[i]) || "series " + i : "series " + i;
      if (withBal) s.balance = r3[count + i] ? Number(big(words(r3[count + i])[0])) / 1e18 : null;
    });
    return { hourglass: n.hourglass, version, tag: n.tag, market: n.market || "", decimals: dec, series };
}

module.exports = async (req, res) => {
  const u = new URL(req.url, "http://x");
  const netName = u.searchParams.get("net") === "testnet" ? "testnet" : "mainnet";
  u.searchParams.set("net", netName);
  const owner = u.searchParams.get("owner");
  const fresh = u.searchParams.get("fresh") === "1";
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", owner || fresh ? "no-store" : "public, s-maxage=15, stale-while-revalidate=60");
  const list = nets.all(u);
  if (!list.length) { res.statusCode = 200; return res.end(JSON.stringify({ network: netName, hourglass: "", series: [], older: [] })); }
  try {
    const [first, ...others] = await Promise.allSettled(list.map((n) => readContract(n, owner)));
    if (first.status !== "fulfilled") throw first.reason;
    const cur = first.value;
    const rest = others.map((r, i) => (r.status === "fulfilled" ? r.value : { hourglass: list[i + 1].hourglass, tag: list[i + 1].tag, error: String(r.reason && r.reason.message || r.reason), series: [] }));
    res.statusCode = 200;
    res.end(JSON.stringify({ network: netName, ...cur, updatedAt: new Date().toISOString(), older: rest }));
  } catch (e) {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: String((e && e.message) || e) }));
  }
};
