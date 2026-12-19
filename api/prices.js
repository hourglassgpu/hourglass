// Live GPU-hour prices for Hourglass.
// Sources (both CC BY 4.0, credited on the site):
//   GPUPerHour Cloud GPU Price Index  https://gpuperhour.com/gpu-price-index
//   GetDeploying GPU price dataset    https://getdeploying.com/dataset/gpu-prices
// Each GPU's market price = median of the sources that answered.

const GPUS = [
  { id: 0, key: "rtx4090", name: "RTX 4090", token: "hRTX4090", gd: "nvidia-rtx-4090", buyable: true,
    match: (n) => n.includes("4090") && !n.includes("laptop") },
  { id: 1, key: "a100", name: "A100 80GB", token: "hA100", gd: "nvidia-a100", buyable: true,
    match: (n) => n.includes("a100") && n.includes("80") },
  { id: 2, key: "h100", name: "H100", token: "hH100", gd: "nvidia-h100", buyable: true,
    match: (n) => n.includes("h100") && !n.includes("nvl") },
  { id: 3, key: "h200", name: "H200", token: "hH200", gd: "nvidia-h200", buyable: true,
    match: (n) => n.includes("h200") },
  { id: 4, key: "b200", name: "B200", token: "hB200", gd: "nvidia-b200", buyable: true,
    match: (n) => n.includes("b200") },
  { id: 5, key: "l40s", name: "L40S", token: "hL40S", gd: "nvidia-l40s", buyable: false,
    match: (n) => n.includes("l40s") },
  { id: 6, key: "rtx5090", name: "RTX 5090", token: "hRTX5090", gd: "nvidia-rtx-5090", buyable: false,
    match: (n) => n.includes("5090") && !n.includes("laptop") },
  { id: 7, key: "mi300x", name: "MI300X", token: "hMI300X", gd: "amd-mi300x", buyable: false,
    match: (n) => n.includes("mi300x") },
];

// Last known values (16 Dec 2026), used only if every source fails.
const FALLBACK = { rtx4090: 0.62, a100: 1.5, h100: 3.96, h200: 4.64, b200: 9.54 };   // h200/b200 from 19 Dec 2026

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
}

function median(xs) {
  const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

async function getText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { "user-agent": "hourglass-price-feed/1.0" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  } finally {
    clearTimeout(t);
  }
}

async function fromGpuPerHour() {
  const rows = parseCsv(await getText("https://api.gpuperhour.com/api/price-index/export.csv?days=30"));
  const out = { prices: {}, history: {}, providers: {}, date: null };
  for (const g of GPUS) {
    const mine = rows.filter((r) => g.match(((r.gpu_name || "") + " " + (r.gpu_slug || "")).toLowerCase()));
    const byDate = {}, provByDate = {};
    for (const r of mine) {
      const p = parseFloat(r.median_price_per_gpu);
      if (!r.snapshot_date || !Number.isFinite(p)) continue;
      (byDate[r.snapshot_date] = byDate[r.snapshot_date] || []).push(p);
      provByDate[r.snapshot_date] = (provByDate[r.snapshot_date] || 0) + (parseInt(r.provider_count, 10) || 0);
    }
    const dates = Object.keys(byDate).sort();
    if (!dates.length) continue;
    const last = dates[dates.length - 1];
    out.prices[g.key] = median(byDate[last]);
    out.providers[g.key] = provByDate[last] || null;
    out.history[g.key] = dates.map((d) => ({ date: d, price: round(median(byDate[d])) }));
    if (!out.date || last > out.date) out.date = last;
  }
  return out;
}

async function fromGetDeploying() {
  const out = { prices: {}, providers: {}, date: null };
  await Promise.all(GPUS.map(async (g) => {
    try {
      const rows = parseCsv(await getText(`https://getdeploying.com/dataset/gpu-prices/${g.gd}.csv`))
        .filter((r) => (r.billing_type || "").toUpperCase() === "ON_DEMAND" && !r.reservation_months)
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      const last = rows[rows.length - 1];
      const p = last && parseFloat(last.median_price);
      if (Number.isFinite(p) && p > 0) {
        out.prices[g.key] = p;
        out.providers[g.key] = parseInt(last.provider_count, 10) || null;
        if (!out.date || last.date > out.date) out.date = last.date;
      }
    } catch (e) { /* this GPU missing from this source */ }
  }));
  return out;
}

const round = (x) => (x == null ? null : Math.round(x * 10000) / 10000);

module.exports = async (req, res) => {
  const [a, b] = await Promise.allSettled([fromGpuPerHour(), fromGetDeploying()]);
  const gph = a.status === "fulfilled" ? a.value : null;
  const gd = b.status === "fulfilled" ? b.value : null;

  const gpus = GPUS.map((g) => {
    const s1 = gph && gph.prices[g.key];
    const s2 = gd && gd.prices[g.key];
    const live = median([s1, s2].filter(Boolean));
    const hist = (gph && gph.history[g.key]) || [];
    const vals = hist.map((h) => h.price).filter((x) => x > 0);
    const first = vals.length > 1 ? vals[0] : null;
    const price = live != null ? live : (FALLBACK[g.key] != null ? FALLBACK[g.key] : null);
    const provs = [gph && gph.providers[g.key], gd && gd.providers[g.key]].filter(Boolean);
    return {
      id: g.id, key: g.key, name: g.name, token: g.token, buyable: g.buyable,
      price: round(price),
      fallback: live == null,
      change30d: first ? round((vals[vals.length - 1] - first) / first) : null,
      low30d: vals.length ? round(Math.min(...vals)) : null,
      high30d: vals.length ? round(Math.max(...vals)) : null,
      providers: provs.length ? Math.max(...provs) : null,
      sources: { gpuperhour: round(s1 || null), getdeploying: round(s2 || null) },
    };
  }).filter((g) => g.price != null);

  const body = {
    updatedAt: new Date().toISOString(),
    unit: "USD per GPU-hour, on-demand median",
    gpus,
    history: (gph && gph.history) || {},
    sources: [
      { name: "GPUPerHour Cloud GPU Price Index", url: "https://gpuperhour.com/gpu-price-index", license: "CC BY 4.0",
        ok: !!(gph && Object.keys(gph.prices).length), date: gph && gph.date },
      { name: "GetDeploying GPU price dataset", url: "https://getdeploying.com/dataset/gpu-prices", license: "CC BY 4.0",
        ok: !!(gd && Object.keys(gd.prices).length), date: gd && gd.date },
    ],
  };

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
  res.statusCode = 200;
  res.end(JSON.stringify(body));
};

module.exports._test = { parseCsv, median, GPUS };
