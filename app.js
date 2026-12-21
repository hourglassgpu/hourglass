/* Hourglass front end. No build step, no dependencies. */
(() => {
  const C = window.HOURGLASS_CONFIG;
  const LIVE = /^0x[0-9a-fA-F]{40}$/.test(C.HOURGLASS_ADDRESS || "");
  const PAGE = document.body.dataset.page || "home";

  // Contract GPU ids 0..4. Contracts before v3 only know the first three.
  const GPU_LIST = [
    { id: 0, key: "rtx4090", name: "RTX 4090", token: "hRTX4090", blurb: "24GB · inference and image models" },
    { id: 1, key: "a100", name: "A100 80GB", token: "hA100", blurb: "80GB · fine-tuning workhorse" },
    { id: 2, key: "h100", name: "H100", token: "hH100", blurb: "80GB · training and large models" },
    { id: 3, key: "h200", name: "H200", token: "hH200", blurb: "141GB · large models, long context" },
    { id: 4, key: "b200", name: "B200", token: "hB200", blurb: "180GB · Blackwell, fastest training" },
  ];
  const GPUS = GPU_LIST.slice(0, (C.HOURGLASS_VERSION || 2) >= 3 ? 5 : 3);   // sold on the current contract
  const gpuOf = (id) => GPU_LIST[id] || GPU_LIST[0];
  const FALLBACK = { rtx4090: 0.62, a100: 1.5, h100: 3.96, h200: 4.64, b200: 9.54 };

  // Function selectors (keccak-256, first 4 bytes)
  const SEL = {
    approve: "0x095ea7b3", allowance: "0xdd62ed3e", balanceOf: "0x70a08231", decimals: "0x313ce567",
    symbol: "0x95d89b41", mint: "0x1b2ef1ca", quote: "0xed1bd76c", seriesCount: "0xd7f2c0ef",
    series: "0xdc22cb6a", startSession: "0xd61a4bf8", swapExpired: "0x31b647dd", transfer: "0xa9059cbb",
  };

  // ─── Small helpers ───
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } },
  };
  const usd = (n, dp) => (n == null || !isFinite(n) ? "—" : "$" + Number(n).toLocaleString("en-US", {
    minimumFractionDigits: dp != null ? dp : n < 1 ? 3 : 2, maximumFractionDigits: dp != null ? dp : n < 1 ? 3 : 2 }));
  const hrs = (n) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " h";
  const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
  const day = (d) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const daysLeft = (ts) => Math.ceil((ts - Date.now()) / 864e5);
  // "26d left", amber in the last 7 days.
  const leftTag = (ts) => { const d = daysLeft(ts); return d <= 0 ? "expired" : `<span style="${d <= 7 ? "color:var(--ember);font-weight:600" : ""}">${d}d left</span>`; };

  function toast(text) {
    let t = $(".toast");
    if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
    t.textContent = text; t.classList.add("show");
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 2600);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast("Copied"); }
    catch (e) { const a = document.createElement("textarea"); a.value = text; document.body.appendChild(a); a.select(); document.execCommand("copy"); a.remove(); toast("Copied"); }
  }
  function msg(el, text, kind) { el.textContent = text; el.className = "msg show " + (kind || ""); }

  // ─── Theme ───
  const sysDark = () => !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  function setTheme(mode) {
    const t = mode === "system" ? (sysDark() ? "dark" : "light") : mode;
    document.documentElement.dataset.theme = t;
    store.set("hg_theme", t); store.set("hg_mode", mode);
    $$(".theme-radio button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === mode)));
  }
  if (store.get("hg_mode", "") === "system") setTheme("system");
  if (window.matchMedia) { try { window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (store.get("hg_mode", "") === "system") setTheme("system"); }); } catch (e) { /* old browser */ } }

  // ─── Layout ───
  const NAV = [["home", "/", "Home"], ["buy", "/buy", "Buy hours"], ["hours", "/hours", "My hours"],
    ["sessions", "/sessions", "Sessions"], ["market", "/market", "Market"], ["stake", "/stake", "Stake"], ["roadmap", "/roadmap", "Roadmap"], ["docs", "/docs", "Docs"]];

  function layout() {
    const header = document.createElement("header");
    header.className = "top";
    header.innerHTML = `<div class="wrap">
      <a class="brand" href="/"><img src="/logo.svg" alt="">Hourglass</a>
      <nav class="nav" id="nav">${NAV.map(([k, h, t]) => `<a href="${h}" class="${k === PAGE ? "on" : ""}">${t}</a>`).join("")}</nav>
      <div class="top-actions">
        <button class="icon-btn" id="theme-btn" aria-label="Switch light or dark mode" title="Light / dark"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/></svg></button>
        <button class="btn small primary" id="wallet-btn">Connect</button>
        <button class="icon-btn menu-btn" id="menu-btn" aria-label="Menu">☰</button>
      </div></div>`;
    document.body.prepend(header);
    if (!LIVE) {
      const bar = document.createElement("div");
      bar.className = "demo-bar";
      bar.innerHTML = `<div class="wrap"><span class="pill demo"><span class="dot"></span>Demo mode</span>
        <span>Prices are live. Contracts aren't deployed yet, so purchases and GPU sessions are simulated in your browser and nothing is charged.</span></div>`;
      header.after(bar);
    }
    const footer = document.createElement("footer");
    const social = [C.X_URL && `<a href="${esc(C.X_URL)}" target="_blank" rel="noopener">X</a>`,
      C.TELEGRAM_URL && `<a href="${esc(C.TELEGRAM_URL)}" target="_blank" rel="noopener">Telegram</a>`].filter(Boolean).join("");
    footer.innerHTML = `<div class="wrap">
      <div class="cols">
        <div><a class="brand" href="/" style="margin-bottom:10px"><img src="/logo.svg" alt="">Hourglass</a>
          <p style="margin:0 0 10px;max-width:300px">Prepaid GPU hours on ${esc(C.CHAIN_NAME)}. Lock today's price, pay in USDG, use the hours whenever.</p>${social ? `<div class="links">${social}</div>` : ""}
          <div class="theme-radio" role="radiogroup" aria-label="Theme">
            <button role="radio" data-mode="light" aria-label="Light"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></button>
            <button role="radio" data-mode="dark" aria-label="Dark"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/></svg></button>
            <button role="radio" data-mode="system" aria-label="System"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg></button>
          </div></div>
        <div><h4>Product</h4><a href="/buy">Buy hours</a><a href="/hours">My hours</a><a href="/sessions">Sessions</a><a href="/market">Market</a></div>
        <div><h4>Project</h4><a href="/stake">Stake $HRGL</a><a href="/roadmap">Roadmap</a><a href="/docs">Docs</a><a href="/docs#risks">Risks</a></div>
        <div><h4>Developers</h4><a href="/api/prices">Price API</a><a href="/contracts/HourglassV3.sol">Contract source</a><a href="/contracts/README.md">Deploy notes</a></div>
      </div>
      <div class="legal"><span>Price data: <a href="https://gpuperhour.com/gpu-price-index" target="_blank" rel="noopener">GPUPerHour</a> and
      <a href="https://getdeploying.com/gpus" target="_blank" rel="noopener">GetDeploying</a>, used under
      <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>.</span><span>© 2026 Hourglass. Prepaid compute, not investment advice.</span></div></div><div class="giant" aria-hidden="true">hourglass</div>`;
    document.body.appendChild(footer);

    $("#theme-btn").onclick = () => setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
    $$(".theme-radio button").forEach((b) => (b.onclick = () => setTheme(b.dataset.mode)));
    const mode = store.get("hg_mode", "") || document.documentElement.dataset.theme || "light";
    $$(".theme-radio button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === mode)));
    $("#menu-btn").onclick = () => $("#nav").classList.toggle("open");
    $("#wallet-btn").onclick = () => (W.addr ? copy(W.addr) : connect());
  }

  // ─── Chain reads (public RPC) and writes (wallet) ───
  const pad = (hex) => hex.replace(/^0x/, "").padStart(64, "0");
  const u256 = (n) => pad(BigInt(n).toString(16));
  const addrArg = (a) => pad(a.toLowerCase());
  const words = (hex) => (hex.replace(/^0x/, "").match(/.{64}/g) || []);
  const big = (w) => BigInt("0x" + (w || "0"));

  async function rpc(method, params) {
    const r = await fetch(C.RPC_URL, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }) });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || "RPC error");
    return j.result;
  }
  const call = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);
  function decodeString(hex) {
    const h = hex.replace(/^0x/, "");
    const len = parseInt(h.slice(64, 128), 16);
    const bytes = (h.slice(128, 128 + len * 2).match(/.{2}/g) || []).map((b) => parseInt(b, 16));
    return new TextDecoder().decode(new Uint8Array(bytes));
  }
  let USDG_DEC = null;
  async function usdgDecimals() {
    if (USDG_DEC == null) { try { USDG_DEC = Number(big(words(await call(C.USDG_ADDRESS, SEL.decimals))[0])); } catch (e) { USDG_DEC = 6; } }
    return USDG_DEC;
  }
  async function usdgBalance(addr) {
    const dec = await usdgDecimals();
    const raw = big(words(await call(C.USDG_ADDRESS, SEL.balanceOf + addrArg(addr)))[0]);
    return Number(raw) / 10 ** dec;
  }

  // ─── Wallet ───
  const W = { addr: null, chainId: null };
  const eth = () => window.ethereum;
  function renderWallet() {
    const b = $("#wallet-btn");
    if (!b) return;
    if (W.addr) { b.textContent = short(W.addr); b.classList.remove("primary"); b.title = "Copy address"; }
    else { b.textContent = "Connect"; b.classList.add("primary"); }
    document.dispatchEvent(new CustomEvent("hg:wallet"));
  }
  async function connect() {
    if (!eth()) { toast("No wallet found. Install MetaMask, Rabby or another EVM wallet."); return null; }
    try {
      const a = await eth().request({ method: "eth_requestAccounts" });
      W.addr = a[0] || null;
      W.chainId = parseInt(await eth().request({ method: "eth_chainId" }), 16);
      renderWallet();
      return W.addr;
    } catch (e) { toast("Wallet connection cancelled"); return null; }
  }
  async function ensureChain() {
    if (W.chainId === C.CHAIN_ID) return;
    try {
      await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: C.CHAIN_HEX }] });
    } catch (e) {
      if (e && (e.code === 4902 || /unrecognized|not been added/i.test(e.message || ""))) {
        await eth().request({ method: "wallet_addEthereumChain", params: [{ chainId: C.CHAIN_HEX, chainName: C.CHAIN_NAME,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [C.RPC_URL], blockExplorerUrls: [C.EXPLORER] }] });
      } else throw e;
    }
    W.chainId = C.CHAIN_ID;
  }
  async function sendTx(to, data) {
    await ensureChain();
    const hash = await eth().request({ method: "eth_sendTransaction", params: [{ from: W.addr, to, data }] });
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const rc = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
      if (rc) { if (rc.status !== "0x1") throw new Error("Transaction failed"); return hash; }
    }
    throw new Error("Timed out waiting for confirmation");
  }
  function initWallet() {
    if (!eth()) return;
    eth().request({ method: "eth_accounts" }).then(async (a) => {
      if (a && a[0]) { W.addr = a[0]; W.chainId = parseInt(await eth().request({ method: "eth_chainId" }), 16); renderWallet(); }
    }).catch(() => {});
    if (eth().on) {
      eth().on("accountsChanged", (a) => { W.addr = (a && a[0]) || null; renderWallet(); });
      eth().on("chainChanged", (c) => { W.chainId = parseInt(c, 16); });
    }
  }

  // ─── Prices ───
  let PRICES = null;
  async function loadPrices() {
    if (PRICES) return PRICES;
    try {
      const r = await fetch("/api/prices");
      if (!r.ok) throw new Error("HTTP " + r.status);
      PRICES = await r.json();
    } catch (e) {
      PRICES = { gpus: GPUS.map((g) => ({ ...g, price: FALLBACK[g.key], fallback: true })), history: {}, sources: [] };
    }
    return PRICES;
  }
  const marketPrice = (key) => { const g = PRICES && PRICES.gpus.find((x) => x.key === key); return g ? g.price : FALLBACK[key]; };
  const perHour = (key, premiumBps) => marketPrice(key) * (1 + (C.MARKUP_BPS + premiumBps) / 10000);

  function sparkline(points) {
    if (!points || points.length < 2) return "";
    const v = points.map((p) => p.price);
    const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
    const xy = v.map((p, i) => [(i / (v.length - 1)) * 300, 62 - ((p - lo) / span) * 54]);
    const d = xy.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join("");
    return `<svg class="spark" viewBox="0 0 300 70" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="#f6c453"/><stop offset="1" stop-color="#e9773a"/></linearGradient></defs>
      <path d="${d}" fill="none" stroke="url(#sg)" stroke-width="2.2" vector-effect="non-scaling-stroke"/></svg>`;
  }

  // ─── Series: demo lots or on-chain ───
  const TERMS = C.TERMS;
  let CHAIN_SERIES = null;
  async function loadChainSeries(opts) {
    if (!LIVE) return [];
    const fresh = !!(opts && opts.fresh);
    if (CHAIN_SERIES && !fresh) return CHAIN_SERIES;
    // Fast path: this site's own endpoint reads every series in one batched call.
    try {
      const r = await fetch(`/api/series?net=${encodeURIComponent(C.NETWORK || "mainnet")}${fresh ? "&fresh=1" : ""}`);
      const j = await r.json();
      if (r.ok && j.hourglass && j.hourglass.toLowerCase() === C.HOURGLASS_ADDRESS.toLowerCase() && Array.isArray(j.series)) {
        CHAIN_SERIES = j.series.map((s) => ({ ...s, gpuKey: gpuOf(s.gpu).key }));
        return CHAIN_SERIES;
      }
    } catch (e) { /* fall back to reading the chain directly */ }
    // Fallback: all lookups run in parallel. Token symbols never change, so they're cached in the browser.
    const cacheKey = "hg_sym_" + C.CHAIN_ID + "_" + C.HOURGLASS_ADDRESS.toLowerCase();
    const symCache = store.get(cacheKey, {});
    const [dec, countHex] = await Promise.all([usdgDecimals(), call(C.HOURGLASS_ADDRESS, SEL.seriesCount)]);
    const n = Number(big(words(countHex)[0]));
    const out = await Promise.all(Array.from({ length: n }, async (_, i) => {
      const [sHex, qHex] = await Promise.all([
        call(C.HOURGLASS_ADDRESS, SEL.series + u256(i)),
        call(C.HOURGLASS_ADDRESS, SEL.quote + u256(i)).catch(() => null),
      ]);
      const w = words(sHex);
      const token = "0x" + w[0].slice(24);
      const s = { id: i, token, gpu: Number(big(w[1])), premiumBps: Number(big(w[2])), expiry: Number(big(w[3])) * 1000,
        cap: Number(big(w[4])), sold: Number(big(w[5])), active: big(w[7]) !== 0n };
      s.gpuKey = gpuOf(s.gpu).key;
      s.quote = qHex ? Number(big(words(qHex)[0])) / 10 ** dec : null;
      const hit = symCache[i];
      if (hit && hit.token === token) s.symbol = hit.symbol;
      else { try { s.symbol = decodeString(await call(token, SEL.symbol)); } catch (e) { s.symbol = "series " + i; } }
      return s;
    }));
    const next = {};
    out.forEach((s) => { if (!/^series /.test(s.symbol)) next[s.id] = { token: s.token, symbol: s.symbol }; });
    store.set(cacheKey, next);
    CHAIN_SERIES = out;
    return out;
  }

  const lots = () => store.get("hg_lots", []);
  const saveLots = (l) => store.set("hg_lots", l);
  const sessions = () => store.get("hg_sessions", []);
  const saveSessions = (s) => store.set("hg_sessions", s);

  // ─── Pages ───
  const pages = {};

  const pct = (x) => (x == null ? "—" : (x > 0 ? "+" : "") + (x * 100).toFixed(1) + "%");
  const cls = (x) => (x == null ? "muted" : x > 0 ? "up" : x < 0 ? "down" : "muted");

  pages.home = async () => {
    await loadPrices();
    const all = PRICES.gpus || [];
    const buyable = GPUS.map((g) => ({ ...g, ...(all.find((x) => x.key === g.key) || { price: FALLBACK[g.key] }) }));

    // Ticker (content doubled for a seamless loop)
    const items = all.map((g) => `<span><b>${esc(g.name)}</b>${usd(g.price)}/hr <span class="${cls(g.change30d)}">${pct(g.change30d)}</span></span>`).join("");
    $("#ticker").innerHTML = items + items;

    // Stats
    $("#st-gpus").textContent = all.length || "—";
    const provs = all.map((g) => g.providers).filter(Boolean);
    $("#st-providers").textContent = provs.length ? Math.max(...provs) : "—";
    const h = all.find((g) => g.key === "h100");
    $("#st-h100").textContent = h && h.low30d != null ? `${usd(h.low30d)}–${usd(h.high30d)}` : "—";

    // Hero: word-by-word reveal
    const ht = $("#hero-title");
    if (ht) {
      const words = ht.textContent.trim().split(/\s+/);
      const brk = words.findIndex((w) => /\.$/.test(w));
      ht.innerHTML = words.map((w, i) => `<span class="w${i > brk ? " grad" : ""}" style="animation-delay:${(i * 0.07).toFixed(2)}s">${esc(w)}</span>${i === brk ? "<br>" : " "}`).join("");
    }

    // Hero example card: cycles through three sample locks
    const exBody = $("#ex-body");
    const exs = [
      { req: "Lock 100 H100 hours", sub: "90-day series", gpu: "h100", hours: 100, term: 1,
        rows: [["ok", "Price feed age", "2 h"], ["ok", "Series cap", "140 of 500 h sold"], ["ok", "Reserve coverage", "112%"]],
        res: ["approved", "Approved"] },
      { req: "Lock 500 A100 hours", sub: "30-day series", gpu: "a100", hours: 500, term: 0,
        rows: [["ok", "Price feed age", "5 h"], ["warn", "Series cap", "380 of 500 h sold"], ["ok", "Reserve coverage", "118%"]],
        res: ["reduced", "Reduced to 120 h"] },
      { req: "Lock 50 B200 hours", sub: "90-day series", gpu: "b200", hours: 50, term: 1,
        rows: [["ok", "Price feed age", "2 h"], ["ok", "Series cap", "60 of 500 h sold"], ["bad", "Price moved", "over your max cost"]],
        res: ["declined", "Declined"] },
    ];
    let exI = 0;
    const drawEx = () => {
      const e = exs[exI % exs.length];
      const ph = perHour(e.gpu, TERMS[e.term].premiumBps);
      const hrsOk = e.res[0] === "reduced" ? 120 : e.hours;
      const right = e.res[0] === "declined" ? "Nothing charged" : `${hrsOk} h at ${usd(ph)}/hr`;
      exBody.innerHTML = `<div class="ex-req"><small>You request</small><b>${e.req}</b><span>${e.sub}</span></div>
        ${e.rows.map(([k, l, v]) => `<div class="ex-row"><span><span class="ck ${k}">${k === "ok" ? "✓" : k === "warn" ? "!" : "×"}</span>${l}</span><code>${v}</code></div>`).join("")}
        <div class="ex-res"><b class="${e.res[0]}">${e.res[1]}</b><span class="muted">${right}</span></div>`;
    };
    if (exBody) {
      drawEx();
      setInterval(() => { exBody.classList.add("fade"); setTimeout(() => { exI++; drawEx(); exBody.classList.remove("fade"); }, 350); }, 4200);
    }

    // How it works: auto-advancing steps with a demo panel
    const acc = $$("#acc li"), panel = $("#acc-panel");
    const hp = perHour("h100", TERMS[1].premiumBps), hm = marketPrice("h100");
    const panels = [
      () => `<span class="ex-tag">Example</span><div class="gpu-pick">${GPUS.map((g) => `<div class="${g.key === "h100" ? "sel" : ""}"><b>${g.name}</b><span class="mono">${usd(marketPrice(g.key))}/hr</span></div>`).join("")}</div>
        <div class="pill-stats"><div><small>Lock for</small><b>90 days</b></div><div><small>Premium</small><b>+6%</b></div><div><small>Markup</small><b>+${C.MARKUP_BPS / 100}%</b></div></div>`,
      () => `<span class="ex-tag">Example · 100 hours</span><div class="row"><span class="muted">H100 market today</span><b>${usd(hm)}/hr</b></div>
        <div class="row"><span class="muted">Markup + premium</span><b>+${(C.MARKUP_BPS + TERMS[1].premiumBps) / 100}%</b></div><div class="row"><span class="muted">Your locked price</span><b>${usd(hp)}/hr</b></div>
        <div class="row"><span class="muted">Total</span><b>${usd(hp * 100, 2)} USDG</b></div>
        <div class="pill-stats"><div><small>You receive</small><b>100 hH100-90</b></div><div><small>Expires</small><b>in 90 days</b></div><div><small>Backed by</small><b>USDG reserve</b></div></div>`,
      () => `<span class="ex-tag">Example session</span><div class="row"><span class="muted">GPU</span><b>H100</b></div><div class="row"><span class="muted">Template</span><b>Jupyter Lab</b></div>
        <div class="row"><span class="muted">Locked in escrow</span><b>2.00 h</b></div><div class="row"><span class="muted">Status</span><b class="up">Running</b></div>
        <div class="pill-stats"><div><small>Access</small><b>Jupyter · SSH</b></div><div><small>Wallet</small><b>98 hH100 left</b></div><div><small>Stop</small><b>any time</b></div></div>`,
      () => `<span class="ex-tag">Example meter</span><div class="row"><span class="muted">Used so far</span><b>1 h 15 min</b></div>
        <div class="bar" style="margin:10px 0 14px;height:10px"><i style="width:62%"></i></div><div class="row"><span class="muted">Billed per</span><b>started minute</b></div>
        <div class="pill-stats"><div><small>Locked</small><b>2.00 h</b></div><div><small>Used</small><b>1.25 h</b></div><div><small>Left</small><b>0.75 h</b></div></div>`,
      () => `<span class="ex-tag">Example settlement</span><div class="row"><span class="muted">Burned</span><b>1.25 hH100</b></div><div class="row"><span class="muted">Returned to you</span><b class="up">0.75 hH100</b></div>
        <div class="row"><span class="muted">Wallet balance</span><b>98.75 hH100</b></div>
        <div class="pill-stats"><div><small>Use again</small><b>any time</b></div><div><small>Sell</small><b>on Market</b></div><div><small>Swap back</small><b>after expiry</b></div></div>`,
    ];
    let accI = 0, accT = null;
    const setAcc = (i, auto) => {
      accI = i;
      acc.forEach((li, j) => { li.classList.toggle("on", j === i); const pr = $(".prog", li); if (pr) { pr.style.animation = "none"; void pr.offsetWidth; pr.style.animation = ""; } });
      if (panel) panel.innerHTML = panels[i]();
      clearTimeout(accT);
      accT = setTimeout(() => setAcc((accI + 1) % acc.length, true), 6000);
    };
    acc.forEach((li, i) => ($("button", li).onclick = () => setAcc(i)));
    if (acc.length) setAcc(0);

    // Market board
    const maxHigh = Math.max(...all.map((g) => g.high30d || g.price));
    const canBuy = (k) => GPUS.some((x) => x.key === k);
    $("#board").innerHTML = all.map((g) => {
      const lo = g.low30d, hi = g.high30d;
      const bar = lo != null && hi != null
        ? `<span class="range" title="${usd(lo)} to ${usd(hi)}"><i style="left:${Math.max(0, Math.min(116, ((g.price - lo) / ((hi - lo) || 1)) * 116))}px"></i></span> <span class="muted mono" style="font-size:12px">${usd(lo)}–${usd(hi)}</span>`
        : `<span class="muted">—</span>`;
      return `<tr><td><div class="gpu"><img src="/logo.svg" alt="" width="18" height="18"><b>${esc(g.name)}</b>${canBuy(g.key) ? "" : '<span class="tag">Tracked</span>'}</div></td>
        <td class="num"><b>${usd(g.price)}</b></td><td class="num ${cls(g.change30d)}">${pct(g.change30d)}</td><td>${bar}</td>
        <td class="num">${g.providers || "—"}</td><td class="num">${canBuy(g.key) ? usd(perHour(g.key, TERMS[1].premiumBps)) : "—"}</td>
        <td style="text-align:right">${canBuy(g.key) ? `<a class="btn small primary" href="/buy?gpu=${g.key}">Lock</a>` : '<span class="tag">Coming later</span>'}</td></tr>`;
    }).join("") || `<tr><td colspan="7">Prices unavailable right now.</td></tr>`;
    const src = (PRICES.sources || []).filter((s) => s.ok).map((s) => s.name.split(" ")[0]).join(" + ");
    $("#board-note").textContent = src ? `Live from ${src} · updated ${new Date(PRICES.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Showing cached prices";

    // Calculator
    const cg = $("#c-gpu"), ch = $("#c-hours"), cm = $("#c-months"), cv = $("#c-move");
    cg.innerHTML = buyable.map((g) => `<option value="${g.key}" ${g.key === "h100" ? "selected" : ""}>${g.name}</option>`).join("");
    const calc = () => {
      const k = cg.value, hours = Number(ch.value), months = Number(cm.value), move = Number(cv.value) / 100;
      $("#c-hours-v").textContent = hours; $("#c-months-v").textContent = months; $("#c-move-v").textContent = (move > 0 ? "+" : "") + Math.round(move * 100) + "%";
      const total = hours * months, today = marketPrice(k);
      const payg = total * today * (1 + move / 2);
      const term = months <= 1 ? TERMS[0] : months <= 3 ? TERMS[1] : TERMS[2];
      const locked = total * perHour(k, term.premiumBps);
      const diff = payg - locked, mx = Math.max(payg, locked) || 1;
      const pb = $("#c-bar-pay"), lb = $("#c-bar-lock");
      pb.style.width = Math.max(18, (payg / mx) * 100) + "%"; pb.textContent = usd(payg, 0);
      lb.style.width = Math.max(18, (locked / mx) * 100) + "%"; lb.textContent = usd(locked, 0);
      $("#c-label").textContent = diff >= 0 ? `You save with a ${term.days}-day lock` : `Locking costs more by`;
      const sv = $("#c-save"); sv.textContent = usd(Math.abs(diff), 0); sv.className = "out-big " + (diff >= 0 ? "up" : "down");
    };
    [cg, ch, cm, cv].forEach((el) => (el.oninput = calc)); calc();

    // H100 chart
    const hist = (PRICES.history && PRICES.history.h100) || [];
    const box = $("#h100-chart");
    if (hist.length > 1) {
      const W = 1000, H = 300, L = 56, R = 20, T = 20, B = 36;
      const v = hist.map((p) => p.price), lo = Math.min(...v), hi = Math.max(...v), pad = (hi - lo) * 0.15 || 0.2;
      const y0 = lo - pad, y1 = hi + pad;
      const X = (i) => L + (i / (v.length - 1)) * (W - L - R), Y = (p) => T + (1 - (p - y0) / (y1 - y0)) * (H - T - B);
      const line = v.map((p, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(p).toFixed(1)).join("");
      const area = line + `L${X(v.length - 1)} ${H - B}L${X(0)} ${H - B}Z`;
      const ticks = [y0 + (y1 - y0) * 0.1, (y0 + y1) / 2, y1 - (y1 - y0) * 0.1];
      const lock = perHour("h100", TERMS[1].premiumBps);
      const lockY = lock >= y0 && lock <= y1 ? Y(lock) : null;
      const d = (s) => new Date(s + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
      box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="H100 median price over 30 days, from ${usd(lo)} to ${usd(hi)} per hour">
        <defs><linearGradient id="ar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9773a" stop-opacity=".28"/><stop offset="1" stop-color="#e9773a" stop-opacity="0"/></linearGradient>
        <linearGradient id="ln" x1="0" x2="1"><stop offset="0" stop-color="#e0a21f"/><stop offset="1" stop-color="#e9773a"/></linearGradient></defs>
        ${ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(--line)"/><text x="${L - 8}" y="${Y(t) + 4}" text-anchor="end" font-size="12" fill="var(--muted)" font-family="var(--mono)">${usd(t)}</text>`).join("")}
        <path d="${area}" fill="url(#ar)"/><path d="${line}" fill="none" stroke="url(#ln)" stroke-width="3" stroke-linejoin="round"/>
        <circle cx="${X(v.length - 1)}" cy="${Y(v[v.length - 1])}" r="5" fill="#e9773a"/>
        <text x="${L}" y="${H - 10}" font-size="12" fill="var(--muted)">${d(hist[0].date)}</text>
        <text x="${W - R}" y="${H - 10}" font-size="12" fill="var(--muted)" text-anchor="end">${d(hist[hist.length - 1].date)}</text>
      </svg>`;
      $("#chart-note").textContent = `Low ${usd(lo)} · high ${usd(hi)} · GPUPerHour daily median`;
    } else box.innerHTML = `<div class="empty">Chart data isn't available right now.</div>`;

    // Code tabs
    $$("#code-tabs button").forEach((b) => (b.onclick = () => {
      $$("#code-tabs button").forEach((x) => x.classList.toggle("on", x === b));
      $$("pre[data-code]").forEach((p) => (p.hidden = p.dataset.code !== b.dataset.t));
    }));

    // Transparency
    $("#r-contract").textContent = LIVE ? short(C.HOURGLASS_ADDRESS) : "Demo";
    $("#r-feed").textContent = src ? "Live" : "Cached";
    $("#r-updated").textContent = PRICES.updatedAt ? new Date(PRICES.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";

    renderCA($("#ca-box"));
    renderCA($("#hero-ca"));
  };

  function renderCA(el) {
    if (!el) return;
    if (/^0x[0-9a-fA-F]{40}$/.test(C.HRGL_ADDRESS || "")) {
      el.innerHTML = `<div class="ca"><span>${esc(C.HRGL_ADDRESS)}</span><button class="btn small">Copy</button></div>`;
      $("button", el).onclick = () => copy(C.HRGL_ADDRESS);
    } else el.innerHTML = `<div class="ca"><span class="muted">$HRGL contract address · not launched yet</span><button class="btn small" disabled>Copy</button></div>`;
  }

  pages.buy = async () => {
    // Start the chain lookup straight away, alongside the price feed, instead of after it.
    const seriesP = LIVE ? loadChainSeries().catch(() => null) : Promise.resolve([]);
    await loadPrices();
    const params = new URLSearchParams(location.search);
    let gpu = GPUS.find((g) => g.key === params.get("gpu")) || GPUS[2];
    let termIdx = 1;
    let chainSeries = [];
    let seriesState = LIVE ? "loading" : "ready";
    const intro = $(".page-head p");
    if (intro) intro.textContent = intro.textContent.replace(/\d+% markup/, `${C.MARKUP_BPS / 100}% markup`);

    const gpuSeg = $("#gpu-seg"), termSeg = $("#term-seg"), hoursIn = $("#hours"), out = $("#buy-msg");
    gpuSeg.innerHTML = GPUS.map((g) => `<button data-k="${g.key}">${g.name}<small>${usd(marketPrice(g.key))}/hr today</small></button>`).join("");
    if (GPUS.length > 3) { gpuSeg.style.gridAutoFlow = "row"; gpuSeg.style.gridTemplateColumns = "repeat(auto-fit, minmax(104px, 1fr))"; }

    function liveOptions() { return chainSeries.filter((s) => s.gpuKey === gpu.key && s.active && s.expiry > Date.now()); }
    function renderTerms() {
      if (LIVE) {
        const opts = liveOptions();
        if (seriesState === "ready") termIdx = Math.min(termIdx, Math.max(0, opts.length - 1));
        termSeg.innerHTML = seriesState === "loading" ? `<button disabled>Loading series from the chain…</button>`
          : seriesState === "error" ? `<button disabled>Couldn't reach the chain. Reload to try again.</button>`
          : opts.length ? opts.map((s, i) => `<button data-i="${i}">${esc(s.symbol)}<small>ends ${day(s.expiry)} · ${leftTag(s.expiry)}</small></button>`).join("")
          : `<button disabled>No open series for ${gpu.name}</button>`;
      } else {
        termSeg.innerHTML = TERMS.map((t, i) => `<button data-i="${i}">${t.days} days<small>+${t.premiumBps / 100}% premium</small></button>`).join("");
      }
      $$("button", termSeg).forEach((b) => b.classList.toggle("on", Number(b.dataset.i) === termIdx));
    }
    function quoteNow() {
      const h = Math.max(0, Math.floor(Number(hoursIn.value) || 0));
      let premium, ph, expiry, symbol;
      if (LIVE) {
        const s = liveOptions()[termIdx];
        if (!s) return { h, ph: null };
        premium = s.premiumBps; ph = s.quote != null ? s.quote : perHour(gpu.key, premium); expiry = s.expiry; symbol = s.symbol;
      } else {
        const t = TERMS[termIdx]; premium = t.premiumBps; ph = perHour(gpu.key, premium);
        expiry = Date.now() + t.days * 864e5; symbol = `${gpu.token}-${t.days}`;
      }
      return { h, ph, premium, expiry, symbol, total: ph * h };
    }
    function render() {
      $$("button", gpuSeg).forEach((b) => b.classList.toggle("on", b.dataset.k === gpu.key));
      const q = quoteNow();
      $("#q-market").textContent = usd(marketPrice(gpu.key)) + "/hr";
      $("#q-markup").textContent = "+" + C.MARKUP_BPS / 100 + "%";
      $("#q-premium").textContent = q.premium != null ? "+" + q.premium / 100 + "%" : "—";
      $("#q-ph").textContent = q.ph != null ? usd(q.ph) + "/hr" : "—";
      $("#q-expiry").innerHTML = q.expiry ? `${day(q.expiry)} · ${leftTag(q.expiry)}` : "—";
      $("#q-token").textContent = q.symbol || "—";
      $("#q-total").textContent = q.ph != null ? usd(q.total, 2) : "—";
      $("#buy-btn").disabled = !(q.h > 0 && q.ph != null);
    }
    gpuSeg.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; gpu = GPUS.find((g) => g.key === b.dataset.k); termIdx = 1; renderTerms(); render(); };
    termSeg.onclick = (e) => { const b = e.target.closest("button[data-i]"); if (!b) return; termIdx = Number(b.dataset.i); renderTerms(); render(); };
    hoursIn.oninput = render;
    $$("[data-h]").forEach((b) => (b.onclick = () => { hoursIn.value = b.dataset.h; render(); }));

    async function showBalance() {
      const el = $("#usdg-bal");
      if (!W.addr) { el.textContent = "Connect a wallet to see your USDG"; return; }
      try { el.textContent = "USDG balance: " + usd(await usdgBalance(W.addr), 2); } catch (e) { el.textContent = "Couldn't read USDG balance"; }
    }
    document.addEventListener("hg:wallet", showBalance);
    showBalance();

    $("#buy-btn").onclick = async () => {
      const q = quoteNow();
      if (!(q.h > 0)) return;
      if (!LIVE) {
        const l = lots();
        l.push({ id: Date.now(), gpu: gpu.key, symbol: q.symbol, hours: q.h, perHour: q.ph, expiry: q.expiry, at: Date.now() });
        saveLots(l);
        msg(out, `Simulated: ${q.h} ${gpu.name} hours locked at ${usd(q.ph)}/hr. Nothing was charged.`, "ok");
        return;
      }
      if (!W.addr && !(await connect())) return;
      const s = liveOptions()[termIdx];
      const btn = $("#buy-btn"); btn.disabled = true;
      try {
        const dec = await usdgDecimals();
        const cost = BigInt(Math.ceil(q.total * 1.01 * 10 ** dec)); // 1% headroom for a price update
        const allowed = big(words(await call(C.USDG_ADDRESS, SEL.allowance + addrArg(W.addr) + addrArg(C.HOURGLASS_ADDRESS)))[0]);
        if (allowed < cost) {
          msg(out, "Step 1 of 2: approve USDG in your wallet…");
          await sendTx(C.USDG_ADDRESS, SEL.approve + addrArg(C.HOURGLASS_ADDRESS) + u256(cost));
        }
        msg(out, "Step 2 of 2: confirm the purchase in your wallet…");
        const hash = await sendTx(C.HOURGLASS_ADDRESS, SEL.mint + u256(s.id) + u256(q.h));
        msg(out, `Done: ${q.h} hours of ${gpu.name} are in your wallet. Tx ${short(hash)}`, "ok");
        showBalance();
        loadChainSeries({ fresh: true }).then((s) => { chainSeries = s; renderTerms(); render(); }).catch(() => {});
      } catch (e) {
        msg(out, (e && e.message) || "Transaction failed", "err");
      } finally { btn.disabled = false; render(); }
    };
    renderTerms(); render();
    if (LIVE) {
      const s = await seriesP;
      if (s) { chainSeries = s; seriesState = "ready"; } else seriesState = "error";
      renderTerms(); render();
    }
  };

  pages.hours = async () => {
    await loadPrices();
    const box = $("#holdings");
    // What this wallet paid for each series, from its own purchases on-chain (see /api/basis).
    const basisOf = (addr) => fetch(`/api/basis?net=${encodeURIComponent(C.NETWORK || "mainnet")}&owner=${addr}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    async function withBasis(rows, p) {
      const b = await Promise.race([p, new Promise((ok) => setTimeout(() => ok(null), 7000))]);
      if (!b || !Array.isArray(b.contracts)) return rows;
      const cur = b.contracts.find((c) => c.current);
      rows.forEach((r) => {
        const c = r.hg ? b.contracts.find((x) => x.hourglass.toLowerCase() === r.hg.toLowerCase()) : cur;
        const s = c && c.series && c.series[r.seriesId];
        if (s && s.hours > 0 && s.cost > 0) { r.perHour = s.cost / s.hours; r.basisHours = Math.min(r.hours, s.hours); }
      });
      return rows;
    }
    async function draw() {
      if (LIVE) {
        if (!W.addr) { box.innerHTML = `<div class="card empty">Connect your wallet to see your hour tokens.<br><br><button class="btn primary" id="c2">Connect wallet</button></div>`; $("#c2").onclick = connect; return; }
        box.innerHTML = `<div class="card empty">Loading your hours…</div>`;
        const basisP = basisOf(W.addr);
        try {
          const r = await fetch(`/api/series?net=${encodeURIComponent(C.NETWORK || "mainnet")}&owner=${W.addr}`);
          const j = await r.json();
          if (r.ok && Array.isArray(j.series) && j.series.every((s) => s.balance != null)) {
            const rows = j.series.filter((s) => s.balance > 0).map((s) => ({ symbol: s.symbol, gpu: gpuOf(s.gpu).key,
              hours: s.balance, perHour: null, expiry: s.expiry, seriesId: s.id, token: s.token }));
            // Hours on an older Hourglass contract still work: they can be used on a GPU and swapped back.
            (j.older || []).forEach((o) => (o.series || []).filter((s) => s.balance > 0).forEach((s) => rows.push({ symbol: s.symbol,
              gpu: gpuOf(s.gpu).key, hours: s.balance, perHour: null, expiry: s.expiry, seriesId: s.id, hg: o.hourglass, token: s.token })));
            table(await withBasis(rows, basisP));
            return;
          }
        } catch (e) { /* fall back to reading the chain directly */ }
        const all = await loadChainSeries();
        const bals = await Promise.all(all.map((s) => call(s.token, SEL.balanceOf + addrArg(W.addr))
          .then((h) => Number(big(words(h)[0])) / 1e18).catch(() => 0)));
        const rows = [];
        all.forEach((s, i) => { if (bals[i] > 0) rows.push({ symbol: s.symbol, gpu: s.gpuKey, hours: bals[i], perHour: null, expiry: s.expiry, seriesId: s.id, token: s.token }); });
        table(await withBasis(rows, basisP));
      } else table(lots());
    }
    function table(rows) {
      if (!rows.length) { box.innerHTML = `<div class="card empty">No hours yet.<br><br><a class="btn primary" href="/buy">Buy hours</a></div>`; return; }
      const totalH = rows.reduce((a, r) => a + r.hours, 0);
      const value = rows.reduce((a, r) => a + r.hours * marketPrice(r.gpu), 0);
      // Locked price vs renting the same GPU today, for unexpired hours with a known purchase price.
      const edge = (r) => {
        if (!r.perHour || daysLeft(r.expiry) <= 0) return null;
        const h = r.basisHours != null ? r.basisHours : r.hours;
        return { h, paid: r.perHour * h, saved: (marketPrice(r.gpu) - r.perHour) * h, pct: marketPrice(r.gpu) / r.perHour - 1 };
      };
      const edges = rows.map(edge).filter(Boolean);
      const paid = edges.reduce((a, e) => a + e.paid, 0), saved = edges.reduce((a, e) => a + e.saved, 0);
      $("#sum-hours").textContent = hrs(totalH);
      $("#sum-value").textContent = usd(value, 2);
      if ($("#sum-paid")) $("#sum-paid").textContent = edges.length ? usd(paid, 2) : "—";
      if ($("#sum-saved")) {
        const el = $("#sum-saved");
        el.textContent = edges.length ? (saved >= 0 ? "+" : "−") + usd(Math.abs(saved), 2) : "—";
        el.className = "total " + (edges.length ? cls(saved) : "");
        $("#sum-saved-l").textContent = edges.length ? `vs renting today (${pct(paid ? saved / paid : 0)})` : "vs renting today";
      }
      if ($("#sum-lots")) $("#sum-lots").textContent = rows.length;
      box.innerHTML = `<div class="card table-wrap"><table><thead><tr><th>Token</th><th>GPU</th><th class="num">Hours</th><th class="num">Locked price</th><th class="num">Today</th><th class="num">vs today</th><th>Expires</th><th></th></tr></thead><tbody>
        ${rows.map((r, i) => {
          const g = GPU_LIST.find((x) => x.key === r.gpu) || GPU_LIST[0];
          const left = daysLeft(r.expiry), expired = left <= 0;
          const e = edge(r);
          return `<tr><td class="mono">${esc(r.symbol)}${r.hg ? ' <span class="tag" title="Bought on the earlier Hourglass contract. It still works the same way.">earlier contract</span>' : ""}</td><td>${g.name}</td><td class="num">${hrs(r.hours)}</td>
            <td class="num">${r.perHour ? usd(r.perHour) : '<span class="muted" title="No purchase found for this wallet, for example hours sent to you">—</span>'}</td><td class="num">${usd(marketPrice(g.key))}</td>
            <td class="num">${e ? `<span class="${cls(e.saved)}" title="(Today − locked price) × ${hrs(e.h)}">${e.saved >= 0 ? "+" : "−"}${usd(Math.abs(e.saved), 2)}<br><small>${pct(e.pct)}</small></span>` : '<span class="muted">—</span>'}</td>
            <td>${expired ? '<span class="tag">Expired</span>' : `${day(r.expiry)} <span class="muted">·</span> ${leftTag(r.expiry)}`}</td>
            <td style="text-align:right;white-space:nowrap">${expired
              ? (LIVE && r.token ? `<button class="btn small primary" data-swap="${i}">Swap back to USDG</button>` : `<button class="btn small" disabled title="Not available in demo mode">Swap back</button>`)
              : `${LIVE && r.token ? `<button class="btn small" data-send="${i}">Send</button> ` : ""}<a class="btn small primary" href="/sessions?lot=${encodeURIComponent(r.id != null ? r.id : (r.hg ? r.hg + ":" : "") + "s" + r.seriesId)}">Use on a GPU</a>`}</td></tr>`;
        }).join("")}</tbody></table></div>
        <p class="note" style="margin-top:10px">“Today” is the market price to rent the same GPU now. “vs today” is what you save (green) or overpay (red) by holding these hours instead of renting at today's price. Locked price is the average you paid in your own purchases, from Hourglass or the market; hours sent to you have no purchase price. Expired hours swap back to USDG at the market price minus 5%, capped at what was paid before markup. Send hands hours to any wallet, such as a teammate or your AI agent.</p>`;
      // Send hours to another wallet: a plain token transfer, signed in the user's own wallet.
      $$("[data-send]", box).forEach((b) => (b.onclick = () => {
        const i = Number(b.dataset.send), r = rows[i], tr = b.closest("tr");
        const open = $(".send-row", box);
        if (open) { const was = open.dataset.for; open.remove(); if (was === String(i)) return; }
        const row = document.createElement("tr");
        row.className = "send-row"; row.dataset.for = String(i);
        row.innerHTML = `<td colspan="8"><div style="position:sticky;left:0;width:min(100%, calc(100vw - 84px))"><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:6px 0">
          <b style="margin-right:4px">Send ${esc(r.symbol)}</b>
          <input class="mono" data-to placeholder="Recipient wallet 0x…" spellcheck="false" autocomplete="off" style="flex:2 1 300px;min-width:220px">
          <input data-amt type="number" min="0" step="0.25" placeholder="Hours" style="flex:0 1 110px">
          <button class="btn small" data-max>Max ${hrs(r.hours)}</button>
          <button class="btn small primary" data-go>Send hours</button></div>
          <div class="muted" data-note style="font-size:13px">Transfers can't be undone. The other wallet can then use, sell or swap back these hours.</div></div></td>`;
        tr.after(row);
        const to = $("[data-to]", row), amt = $("[data-amt]", row), go = $("[data-go]", row), note = $("[data-note]", row);
        let raw = null, confirmed = "";
        const say = (t, bad) => { note.textContent = t; note.style.color = bad ? "var(--ember)" : ""; };
        $("[data-max]", row).onclick = async () => {
          try { raw = big(words(await call(r.token, SEL.balanceOf + addrArg(W.addr)))[0]); amt.value = String(Number(raw) / 1e18); } catch (e) { say("Couldn't read your balance. Try again.", true); }
        };
        const hint = note.textContent; // back to the plain note once the user edits after a warning
        amt.oninput = () => { raw = null; say(hint); };
        to.oninput = () => { confirmed = ""; go.textContent = "Send hours"; say(hint); };
        to.focus();
        go.onclick = async () => {
          const dest = to.value.trim();
          if (!/^0x[0-9a-fA-F]{40}$/.test(dest)) return say("Enter a full wallet address (0x and 40 characters).", true);
          if (dest.toLowerCase() === String(W.addr).toLowerCase()) return say("That's your own wallet.", true);
          // Exact amount: Max uses the raw balance; typed hours are parsed as an 18-decimal number without floating point.
          let value = raw;
          if (value == null) {
            const m = String(amt.value).trim().match(/^(\d*)(?:\.(\d{0,18}))?$/);
            if (!m || !(m[1] || m[2])) return say("Enter how many hours to send.", true);
            value = BigInt(m[1] || "0") * 10n ** 18n + BigInt((m[2] || "").padEnd(18, "0") || "0");
          }
          if (value <= 0n) return say("Enter how many hours to send.", true);
          go.disabled = true;
          try {
            const bal = big(words(await call(r.token, SEL.balanceOf + addrArg(W.addr)))[0]);
            if (value > bal) { go.disabled = false; return say(`You only have ${hrs(Number(bal) / 1e18)} of ${r.symbol}.`, true); }
            // Hours sent to a contract that can't use them are stuck, so ask twice for contract addresses.
            const code = await rpc("eth_getCode", [dest, "latest"]).catch(() => "0x");
            if (code && code !== "0x" && confirmed !== dest.toLowerCase()) {
              confirmed = dest.toLowerCase(); go.disabled = false; go.textContent = "Send anyway";
              return say("That address is a contract, not a wallet. Hours sent to a contract that can't use them are lost.", true);
            }
            go.textContent = "Confirm in wallet…";
            await sendTx(r.token, SEL.transfer + addrArg(dest) + u256(value));
            toast(`Sent ${hrs(Number(value) / 1e18)} of ${r.symbol} to ${short(dest)}`);
            setTimeout(draw, 1500);
          } catch (e) {
            go.disabled = false; go.textContent = "Send hours";
            say((e && e.message) || "Transaction failed", true);
          }
        };
      }));
      // Swap expired hours back to USDG: the whole balance of that series, read exactly from the chain.
      $$("[data-swap]", box).forEach((b) => (b.onclick = async () => {
        const r = rows[Number(b.dataset.swap)];
        const label = b.textContent;
        b.disabled = true; b.textContent = "Confirm in wallet…";
        try {
          const raw = big(words(await call(r.token, SEL.balanceOf + addrArg(W.addr)))[0]);
          if (raw <= 0n) throw new Error("No hours left in " + r.symbol);
          await sendTx(r.hg || C.HOURGLASS_ADDRESS, SEL.swapExpired + u256(r.seriesId) + u256(raw));
          toast(`Swapped ${r.symbol} back to USDG`);
          setTimeout(draw, 1500);
        } catch (e) {
          const m = (e && e.message) || "Transaction failed";
          toast(/price stale/i.test(m) ? "Price update pending for this GPU. Try again later." : m);
          b.disabled = false; b.textContent = label;
        }
      }));
    }
    document.addEventListener("hg:wallet", draw);
    draw();
  };

  pages.sessions = async () => {
    await loadPrices();
    const form = $("#session-form"), out = $("#session-msg"), list = $("#session-list");
    if (LIVE) {
      form.innerHTML = `<p class="muted">GPU sessions open once the provider integration is live. Your hour tokens are safe in your wallet until then.</p>`;
    }
    const pick = $("#lot"), amt = $("#lock-hours");
    function fill() {
      if (!pick) return;
      const l = lots().filter((x) => x.hours > 0 && x.expiry > Date.now());
      const want = new URLSearchParams(location.search).get("lot");
      pick.innerHTML = l.length ? l.map((x) => `<option value="${x.id}" ${String(x.id) === want ? "selected" : ""}>${esc(x.symbol)} · ${hrs(x.hours)} left</option>`).join("")
        : `<option value="">No hours yet: buy some first</option>`;
      $("#start-btn").disabled = !l.length;
    }
    function draw() {
      const s = sessions();
      const open = s.filter((x) => x.open), done = s.filter((x) => !x.open).slice(-5).reverse();
      list.innerHTML = (open.length ? open.map((x) => {
        const used = Math.min(x.locked, (Date.now() - x.start) / 36e5);
        const g = GPU_LIST.find((y) => y.key === x.gpu) || GPU_LIST[0];
        return `<div class="card" style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div><b>${g.name}</b> <span class="tag mono">${esc(x.symbol)}</span> <span class="pill live"><span class="dot"></span>Running</span></div>
          <button class="btn small" data-stop="${x.id}">Stop and settle</button></div>
          <div class="row"><span class="muted">Template</span><b>${esc(x.template)}</b></div>
          <div class="row"><span class="muted">Used / locked</span><b>${hrs(used)} / ${hrs(x.locked)}</b></div>
          <div class="bar" style="margin:8px 0 12px"><i style="width:${(used / x.locked) * 100}%"></i></div>
          <div class="note">Demo session: no GPU is attached. Real sessions get SSH or Jupyter access details here once a provider is connected.</div></div>`;
      }).join("") : `<div class="card empty">No running sessions.</div>`) +
        (done.length ? `<h3 style="margin-top:24px">Recent</h3><div class="card table-wrap"><table><thead><tr><th>Token</th><th class="num">Used</th><th class="num">Returned</th><th>Ended</th></tr></thead><tbody>
          ${done.map((x) => `<tr><td class="mono">${esc(x.symbol)}</td><td class="num">${hrs(x.used)}</td><td class="num">${hrs(x.locked - x.used)}</td><td>${new Date(x.end).toLocaleString()}</td></tr>`).join("")}
          </tbody></table></div>` : "");
      $$("[data-stop]", list).forEach((b) => (b.onclick = () => settle(Number(b.dataset.stop))));
    }
    function settle(id) {
      const s = sessions(); const x = s.find((y) => y.id === id); if (!x || !x.open) return;
      x.used = Math.min(x.locked, Math.ceil((Date.now() - x.start) / 6e4) / 60); // billed per started minute
      x.open = false; x.end = Date.now();
      const l = lots(); const lot = l.find((y) => y.id === x.lot);
      if (lot) lot.hours += x.locked - x.used; else l.push({ id: Date.now(), gpu: x.gpu, symbol: x.symbol, hours: x.locked - x.used, perHour: null, expiry: Date.now() + 30 * 864e5, at: Date.now() });
      saveLots(l); saveSessions(s); fill(); draw();
      toast(`Settled: ${hrs(x.used)} used, ${hrs(x.locked - x.used)} returned`);
    }
    if (!LIVE) {
      fill();
      $("#start-btn").onclick = () => {
        const l = lots(); const lot = l.find((x) => String(x.id) === pick.value);
        const want = Math.round((Number(amt.value) || 0) * 4) / 4;
        if (!lot) return msg(out, "Pick hours to use first.", "err");
        if (want < 0.25) return msg(out, "Minimum is 0.25 hours.", "err");
        if (want > lot.hours) return msg(out, `You only have ${hrs(lot.hours)} in ${lot.symbol}.`, "err");
        lot.hours -= want; saveLots(l);
        const s = sessions();
        s.push({ id: Date.now(), lot: lot.id, gpu: lot.gpu, symbol: lot.symbol, locked: want, template: $("#template").value, start: Date.now(), open: true });
        saveSessions(s); fill(); draw();
        msg(out, `Session started: ${hrs(want)} locked in escrow. Unused time comes back when you stop.`, "ok");
      };
      setInterval(() => { if (sessions().some((x) => x.open)) draw(); }, 5000);
      // auto-settle sessions that used all their hours
      sessions().filter((x) => x.open && Date.now() - x.start >= x.locked * 36e5).forEach((x) => settle(x.id));
    }
    draw();
  };

  pages.market = async () => {
    await loadPrices();
    const rows = [];
    if (LIVE) {
      try { (await loadChainSeries()).forEach((s) => rows.push({ symbol: s.symbol, gpu: s.gpuKey, expiry: s.expiry, mint: s.quote })); } catch (e) { /* fall through */ }
    }
    if (!rows.length) GPUS.forEach((g) => TERMS.forEach((t) => rows.push({ symbol: `${g.token}-${t.days}`, gpu: g.key, days: t.days, mint: perHour(g.key, t.premiumBps) })));
    $("#market-table").innerHTML = rows.map((r) => {
      const g = GPU_LIST.find((x) => x.key === r.gpu) || GPU_LIST[0];
      const floor = marketPrice(g.key) * (1 - C.EXPIRY_FEE_BPS / 10000);
      return `<tr><td class="mono">${esc(r.symbol)}</td><td>${g.name}</td><td>${r.expiry ? `${day(r.expiry)} · ${leftTag(r.expiry)}` : r.days + " days from mint"}</td>
        <td class="num">${usd(marketPrice(g.key))}</td><td class="num">${usd(r.mint)}</td><td class="num">${usd(floor)}</td>
        <td>${!LIVE ? '<span class="tag">Demo</span>' : r.expiry && r.expiry <= Date.now() ? '<span class="tag">Expired</span>' : '<span class="tag">Open</span>'}</td></tr>`;
    }).join("");
  };

  pages.stake = async () => { renderCA($("#ca-box")); };
  pages.docs = async () => {
    await loadPrices();
    const el = $("#docs-sources");
    if (el) el.innerHTML = (PRICES.sources || []).map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a> (${esc(s.license)}) · ${s.ok ? "answering, data from " + esc(s.date || "today") : "not answering right now"}</li>`).join("")
      || "<li>Sources unavailable right now. Cached prices are shown.</li>";
  };

  // ─── Boot ───
  layout();
  initWallet();
  (pages[PAGE] || (async () => {}))().catch((e) => console.error(e));
})();
