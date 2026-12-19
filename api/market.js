// GET /api/market?net=testnet|mainnet[&owner=0x…]
// Reads the HourMarket listings, the Hourglass series they belong to and (optionally) one wallet's
// hour-token balances, so the Market page makes one request to this site instead of calling the chain.
// Keep the addresses in step with config.js.
const NETS = {
  mainnet: { rpc: "https://rpc.mainnet.chain.robinhood.com", hourglass: "0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E",
    market: "0xAd488e6A54c96c27EB1570B10480B2f0117B09a8" },
  testnet: { rpc: "https://rpc.testnet.chain.robinhood.com", hourglass: "0x4C2A8c4284959dF38FB46aA58C6510231a1a37dD",
    market: "0xBA327C9c80B1AADF2b63478FBCD6B831A593d3aF" },
};
const SEL = { getListings: "0xc4b04518", listingCount: "0xa9b07c26", feeBps: "0x24a9d853", paused: "0x5c975abb",
  seriesCount: "0xd7f2c0ef", series: "0xdc22cb6a", quote: "0xed1bd76c", symbol: "0x95d89b41", balanceOf: "0x70a08231" };

const pad = (h) => h.replace(/^0x/, "").padStart(64, "0");
const u256 = (n) => pad(BigInt(n).toString(16));
const words = (h) => ((h || "").replace(/^0x/, "").match(/.{64}/g) || []);
const big = (w) => BigInt("0x" + (w || "0"));
const addr = (w) => "0x" + (w || "").slice(24);
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
function decodeString(hex) {
  const h = (hex || "").replace(/^0x/, "");
  const len = parseInt(h.slice(64, 128), 16) || 0;
  return Buffer.from(h.slice(128, 128 + len * 2), "hex").toString("utf8");
}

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

module.exports = async (req, res) => {
  const u = new URL(req.url, "http://x");
  const netName = u.searchParams.get("net") === "testnet" ? "testnet" : "mainnet";
  const owner = u.searchParams.get("owner");
  const n = NETS[netName];
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  if (!n.market) { res.statusCode = 200; return res.end(JSON.stringify({ network: netName, market: "", listings: [], series: [] })); }
  try {
    const [cntHex, feeHex, pausedHex, scHex] = await batchCall(n.rpc, [{ to: n.market, data: SEL.listingCount },
      { to: n.market, data: SEL.feeBps }, { to: n.market, data: SEL.paused }, { to: n.hourglass, data: SEL.seriesCount }]);
    if (cntHex == null || scHex == null) throw new Error("chain read failed");
    const count = Number(big(words(cntHex)[0])), sc = Number(big(words(scHex)[0]));

    // Listings, 200 at a time. getListings returns a dynamic array of 7-word structs.
    const pages = [];
    for (let i = 0; i < count; i += 200) pages.push({ to: n.market, data: SEL.getListings + u256(i) + u256(200) });
    const listings = [];
    (await batchCall(n.rpc, pages)).forEach((hex, p) => {
      const w = words(hex);
      const len = Number(big(w[1]));
      for (let k = 0; k < len; k++) {
        const o = 2 + k * 7;
        listings.push({ id: p * 200 + k, seller: addr(w[o]), seriesId: Number(big(w[o + 1])), token: addr(w[o + 2]),
          expiry: Number(big(w[o + 3])), amount: big(w[o + 4]).toString(), price: big(w[o + 5]).toString(), open: big(w[o + 6]) === 1n });
      }
    });

    // Series: token, gpu, expiry, symbol and today's mint price.
    const sCalls = [];
    for (let i = 0; i < sc; i++) sCalls.push({ to: n.hourglass, data: SEL.series + u256(i) }, { to: n.hourglass, data: SEL.quote + u256(i) });
    const sRes = await batchCall(n.rpc, sCalls);
    const series = [];
    for (let i = 0; i < sc; i++) {
      const w = words(sRes[2 * i]);
      if (!w.length) continue;
      const q = sRes[2 * i + 1];
      series.push({ id: i, token: addr(w[0]), gpu: Number(big(w[1])), expiry: Number(big(w[3])), quote: q && words(q).length ? big(words(q)[0]).toString() : null });
    }
    const symRes = await batchCall(n.rpc, series.map((s) => ({ to: s.token, data: SEL.symbol })));
    series.forEach((s, i) => { s.symbol = symRes[i] ? decodeString(symRes[i]) : "series " + s.id; });

    let balances = null;
    if (isAddr(owner)) {
      const bRes = await batchCall(n.rpc, series.map((s) => ({ to: s.token, data: SEL.balanceOf + pad(owner) })));
      balances = {};
      series.forEach((s, i) => { balances[s.id] = bRes[i] ? big(words(bRes[i])[0]).toString() : "0"; });
    }
    res.statusCode = 200;
    res.end(JSON.stringify({ network: netName, market: n.market, feeBps: feeHex ? Number(big(words(feeHex)[0])) : 0,
      paused: pausedHex ? big(words(pausedHex)[0]) === 1n : false, listings, series, balances }));
  } catch (e) {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: String((e && e.message) || e) }));
  }
};
