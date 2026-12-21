// GET /api/basis?net=mainnet|testnet&owner=0x…
// What a wallet paid for its hours, per series, from its own on-chain purchases:
//   - Minted(buyer, seriesId, hoursBought, cost) on every Hourglass contract (bought from Hourglass)
//   - Bought(listingId, buyer, amount, cost, fee) on every HourMarket (bought from another holder)
// The My hours page uses this to show each lot's locked price and how it compares with renting the same GPU today.
// Hours received by plain transfer have no purchase price, so they are not counted here.
// Cached for 30 seconds at the edge.
const nets = require("./_lib/nets");

const TOPIC = {
  minted: "0x5a3358a3d27a5373c0df2604662088d37894d56b7cfd27f315770440f4e0d919", // Minted(address,uint256,uint256,uint256)
  bought: "0xaf6c8baebc55f540953b129965caf1e3f48010ed731c2cea5ed61e71ebc57153", // Bought(uint256,address,uint256,uint256,uint256)
};
const SEL_LISTINGS = "0xde74e57b"; // listings(uint256)
const USDG_DEC = 6;

const pad = (h) => h.replace(/^0x/, "").toLowerCase().padStart(64, "0");
const words = (h) => ((h || "").replace(/^0x/, "").match(/.{64}/g) || []);
const big = (w) => BigInt("0x" + (w || "0"));

async function withTimeout(p, ms) {
  let t;
  try { return await Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("timeout")), ms); })]); }
  finally { clearTimeout(t); }
}

async function rpcCall(rpc, method, params) {
  const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

// Where each contract was deployed, so log searches start there instead of at block 0
// (the chain node allows at most 10,000,000 blocks per search).
const FROM_BLOCK = {
  "0x9486a0d8cae28105d0e115ec659dba7152a69282": 141805146, // mainnet Hourglass v3
  "0x9f2816272ce0c7eab20a6c6121cf61ff7c6b1631": 141827317, // mainnet HourMarket v3
  "0x2a0294ba2970baba4dbea3ca0410bcea05d8357e": 140190848, // mainnet Hourglass v2
  "0xad488e6a54c96c27eb1570b10480b2f0117b09a8": 141406495, // mainnet HourMarket v2
};
const SPAN = 9999999;

// Logs for one contract and topic filter, read from the chain node in windows of at most SPAN blocks.
async function getLogs(n, address, topics, latest) {
  const known = FROM_BLOCK[address.toLowerCase()];
  let from = known != null ? known : Math.max(0, latest - SPAN); // unknown contract: the most recent window only
  const out = [];
  while (from <= latest) {
    const to = Math.min(latest, from + SPAN);
    const part = await withTimeout(rpcCall(n.rpc, "eth_getLogs", [{ address, topics,
      fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) }]), 9000);
    if (!Array.isArray(part)) throw new Error("Bad log response");
    out.push(...part);
    from = to + 1;
  }
  return out;
}

const add = (map, id, hours, cost) => {
  const s = map[id] || (map[id] = { hours: 0, cost: 0 });
  s.hours += hours; s.cost += cost;
};

async function forContract(n, owner) {
  const who = "0x" + pad(owner);
  const series = {};
  const latest = Number(BigInt(await rpcCall(n.rpc, "eth_blockNumber", [])));
  // Bought straight from Hourglass: hours are whole numbers, cost is in USDG base units.
  const minted = await getLogs(n, n.hourglass, [TOPIC.minted, who], latest);
  minted.forEach((l) => {
    const id = Number(BigInt(l.topics[2]));
    const w = words(l.data);
    add(series, id, Number(big(w[0])), Number(big(w[1])) / 10 ** USDG_DEC);
  });
  // Bought on the hour market: amount has 18 decimals; the listing tells us which series.
  if (/^0x[0-9a-fA-F]{40}$/.test(n.market || "")) {
    const bought = await getLogs(n, n.market, [TOPIC.bought, null, who], latest);
    const ids = [...new Set(bought.map((l) => BigInt(l.topics[1]).toString()))];
    const seriesOf = {};
    await Promise.all(ids.map(async (lid) => {
      const res = await rpcCall(n.rpc, "eth_call", [{ to: n.market, data: SEL_LISTINGS + pad(BigInt(lid).toString(16)) }, "latest"]);
      seriesOf[lid] = Number(big(words(res)[1]));
    }));
    bought.forEach((l) => {
      const lid = BigInt(l.topics[1]).toString();
      const w = words(l.data);
      const amount = Number(big(w[0]) / 10n ** 12n) / 1e6;
      add(series, seriesOf[lid], amount, Number(big(w[1])) / 10 ** USDG_DEC);
    });
  }
  return { hourglass: n.hourglass, version: n.version, current: n.current, series };
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  try {
    const u = new URL(req.url, "http://x");
    const owner = (u.searchParams.get("owner") || "").trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) { res.statusCode = 400; return res.end(JSON.stringify({ error: "Pass ?owner=0x… (a wallet address)." })); }
    const contracts = await Promise.all(nets.all(u).map((n) => forContract(n, owner)));
    res.setHeader("Cache-Control", "public, s-maxage=30, stale-while-revalidate=120");
    res.end(JSON.stringify({ owner, net: (nets.NETS[u.searchParams.get("net")] || nets.NETS.testnet).name, contracts, updatedAt: Date.now() }));
  } catch (e) {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: "Couldn't read purchases: " + (e.message || e) }));
  }
};
