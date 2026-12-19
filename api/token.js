// GET /api/token
// $HRGL token facts for the Token page: supply, burned and circulating amounts read from the chain,
// plus the holder count from Blockscout (best effort). Cached for 5 minutes at the edge.
const HRGL = "0x4E25fc4cA42F79D59C5076D5c944eF69A111F086";
const RPC = "https://rpc.mainnet.chain.robinhood.com";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const DEAD = "0x000000000000000000000000000000000000dEaD";
const ZERO = "0x0000000000000000000000000000000000000000";
const SEL = { totalSupply: "0x18160ddd", balanceOf: "0x70a08231", decimals: "0x313ce567" };
const arg = (a) => a.replace(/^0x/, "").toLowerCase().padStart(64, "0");

async function rpc(calls) {
  const body = calls.map((data, id) => ({ jsonrpc: "2.0", id, method: "eth_call", params: [{ to: HRGL, data }, "latest"] }));
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  const out = [];
  (Array.isArray(j) ? j : [j]).forEach((x) => { if (x && !x.error) out[x.id] = BigInt(x.result === "0x" ? 0 : x.result); });
  return out;
}

async function holders() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`${EXPLORER}/api/v2/tokens/${HRGL}`, { signal: ctrl.signal, headers: { accept: "application/json", "user-agent": "hourglass-site/1.0 (+https://hourglassgpu.com)" } });
    if (!r.ok) return null;
    const j = await r.json();
    const n = parseInt(j.holders_count || j.holders, 10);
    return Number.isFinite(n) ? n : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}

// 18-decimal integer to a plain number of whole tokens (fine for display)
const toNum = (v, dec) => Number(v / 10n ** BigInt(Math.max(0, dec - 6))) / 1e6;

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  try {
    const [[supply, dead, zero, decRaw], holderCount] = await Promise.all([
      rpc([SEL.totalSupply, SEL.balanceOf + arg(DEAD), SEL.balanceOf + arg(ZERO), SEL.decimals]), holders()]);
    if (supply == null) throw new Error("chain read failed");
    const dec = decRaw != null ? Number(decRaw) : 18;
    const burnedRaw = (dead || 0n) + (zero || 0n);
    const total = toNum(supply, dec), burned = toNum(burnedRaw, dec);
    res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=3600");
    res.statusCode = 200;
    res.end(JSON.stringify({
      address: HRGL, name: "Hourglass", symbol: "HRGL", decimals: dec, chain: "Robinhood Chain", chainId: 4663,
      totalSupply: total, burned, burnedPct: total ? burned / total : 0, circulating: total - burned,
      holders: holderCount, burnAddresses: [DEAD, ZERO],
      links: { token: `${EXPLORER}/token/${HRGL}`, holders: `${EXPLORER}/token/${HRGL}?tab=holders`, burn: `${EXPLORER}/address/${DEAD}?tab=tokens` },
      updatedAt: new Date().toISOString(),
    }));
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.statusCode = 502;
    res.end(JSON.stringify({ error: String(e.message || e), address: HRGL }));
  }
};
