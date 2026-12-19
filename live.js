/* Hourglass live extras: test USDG faucet (testnet), on-chain sessions and keeper setup (testnet and mainnet).
   Loaded after app.js on the Buy, Sessions and Keeper pages. Does nothing while a network has no contract. */
(() => {
  const C = window.HOURGLASS_CONFIG;
  const PAGE = document.body.dataset.page || "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(C.HOURGLASS_ADDRESS || "")) {
    if (PAGE === "keeper") document.getElementById("keeper-root").innerHTML = `<div class="card empty">No contract on this network yet. <a href="?net=testnet">Switch to testnet</a>.</div>`;
    return;
  }
  const TESTNET = C.NETWORK === "testnet";

  const SEL = { usdgMint: "0x40c10f19", startSession: "0xd61a4bf8", setRoles: "0x54841e94" };
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (h) => h.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const u256 = (n) => BigInt(n).toString(16).padStart(64, "0");
  const short = (a) => (a ? a.slice(0, 6) + "…" + a.slice(-4) : "—");
  const hrs = (n) => (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 }) + " h";
  const eth = () => window.ethereum;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const NET = encodeURIComponent(C.NETWORK);
  // A network can have an earlier Hourglass contract next to the current one. Sessions are keyed "<contract>:<id>".
  const CUR = C.HOURGLASS_ADDRESS.toLowerCase();
  const keyOf = (hg, id) => `${(hg || CUR).toLowerCase()}:${id}`;
  const hgParam = (hg) => (hg && hg.toLowerCase() !== CUR ? `&hg=${hg}` : "");
  const hexOf = (text) => "0x" + Array.from(new TextEncoder().encode(text)).map((x) => x.toString(16).padStart(2, "0")).join("");

  function msg(el, text, kind) { if (!el) return; el.textContent = text; el.className = "msg show " + (kind || ""); }
  function toast(text) {
    let t = $(".toast");
    if (!t) { t = document.createElement("div"); t.className = "toast"; document.body.appendChild(t); }
    t.textContent = text; t.classList.add("show"); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("show"), 3200);
  }

  // ─── Wallet (shares the connection app.js makes) ───
  async function account() {
    if (!eth()) return null;
    try { const a = await eth().request({ method: "eth_accounts" }); return (a && a[0]) || null; } catch (e) { return null; }
  }
  async function needAccount() {
    let a = await account();
    if (a) return a;
    if (!eth()) { toast("No wallet found. Install MetaMask, Rabby or another EVM wallet."); return null; }
    try { a = (await eth().request({ method: "eth_requestAccounts" }))[0]; } catch (e) { toast("Wallet connection cancelled"); return null; }
    document.dispatchEvent(new CustomEvent("hg:wallet"));
    return a;
  }
  async function ensureChain() {
    const id = parseInt(await eth().request({ method: "eth_chainId" }), 16);
    if (id === C.CHAIN_ID) return;
    try { await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: C.CHAIN_HEX }] }); }
    catch (e) {
      if (e && (e.code === 4902 || /unrecognized|not been added/i.test(e.message || ""))) {
        await eth().request({ method: "wallet_addEthereumChain", params: [{ chainId: C.CHAIN_HEX, chainName: C.CHAIN_NAME,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [C.RPC_URL], blockExplorerUrls: [C.EXPLORER] }] });
      } else throw e;
    }
  }
  async function sendTx(from, to, data, value) {
    await ensureChain();
    const tx = { from, to, data };
    if (value) tx.value = "0x" + BigInt(value).toString(16);
    const hash = await eth().request({ method: "eth_sendTransaction", params: [tx] });
    return waitFor(hash);
  }
  async function waitFor(hash) {
    for (let i = 0; i < 90; i++) {
      await sleep(2000);
      const rc = await eth().request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null);
      if (rc) { if (rc.status !== "0x1") throw new Error("Transaction failed"); return hash; }
    }
    throw new Error("Timed out waiting for confirmation");
  }
  const errText = (e) => (e && (e.code === 4001 || /rejected|denied/i.test(e.message || "")) ? "Cancelled in your wallet." : (e && e.message) || "Something went wrong");
  const getJSON = async (url, opts) => { const r = await fetch(url, opts); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "HTTP " + r.status); return j; };

  // Ask the keeper bot to catch up (re-post stale prices, close finished sessions). At most every 10 minutes per browser.
  function nudgeKeeper(force) {
    let last = 0; try { last = Number(localStorage.getItem("hg_tick") || 0); } catch (e) { /* ignore */ }
    if (!force && Date.now() - last < 6e5) return Promise.resolve(null);
    try { localStorage.setItem("hg_tick", String(Date.now())); } catch (e) { /* ignore */ }
    return fetch(`/api/keeper?net=${NET}`).then((r) => r.json()).catch(() => null);
  }

  // ─── Buy page: faucet ───
  function faucet() {
    const bal = $("#usdg-bal");
    if (!bal) return;
    const box = document.createElement("div");
    box.style.cssText = "display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px";
    box.innerHTML = `<button class="btn small" id="faucet-btn">Get 1,000 test USDG</button><span class="note">Free on testnet. You also need a little test ETH for gas from the <a href="https://faucet.testnet.chain.robinhood.com" target="_blank" rel="noopener">Robinhood faucet</a>.</span>`;
    bal.after(box);
    const out = document.createElement("div"); out.className = "msg"; box.after(out);
    $("#faucet-btn").onclick = async () => {
      const a = await needAccount(); if (!a) return;
      const b = $("#faucet-btn"); b.disabled = true;
      try {
        msg(out, "Confirm in your wallet…");
        await sendTx(a, C.USDG_ADDRESS, SEL.usdgMint + pad(a) + u256(1000n * 10n ** 6n));
        msg(out, "1,000 test USDG added to your wallet.", "ok");
        document.dispatchEvent(new CustomEvent("hg:wallet"));
      } catch (e) {
        msg(out, /insufficient funds|gas/i.test(e.message || "") ? "You need a little test ETH for gas first. Get some from the Robinhood faucet, then try again." : errText(e), "err");
      } finally { b.disabled = false; }
    };
    nudgeKeeper();
  }

  // ─── Sessions page: real escrow on the contract, settled by the keeper bot ───
  function sessionsPage() {
    const grid = $("#session-form") && $("#session-form").parentElement;
    if (!grid) return;
    grid.style.display = "none";
    const root = document.createElement("div");
    root.className = "grid g2";
    root.style.cssText = "grid-template-columns:.85fr 1.15fr;align-items:start";
    root.innerHTML = `<div class="card pad-lg">
        <div class="field"><label for="lv-lot">Hours to use</label><select id="lv-lot"><option value="">Connect your wallet</option></select></div>
        <div class="field"><label for="lv-hours">Lock how many hours</label><input id="lv-hours" type="number" min="0.25" step="0.25" value="0.25"></div>
        <div class="field"><label for="lv-tpl">Template</label><select id="lv-tpl"><option>Jupyter Lab (PyTorch)</option><option>SSH (Ubuntu + CUDA)</option><option>Custom container image</option></select></div>
        <div class="field"><label for="lv-ssh">SSH public key <span class="muted">(optional, for terminal access)</span></label><input id="lv-ssh" placeholder="ssh-ed25519 AAAA… you@laptop" autocomplete="off" spellcheck="false"></div>
        <button class="btn primary block" id="lv-start">Start session</button>
        <div class="msg" id="lv-msg"></div>
        <p class="note" style="margin:14px 0 0" id="lv-note">The clock starts when your session starts. You're billed per started minute, and unused time comes back when you stop. If the hours run out, the keeper closes the session and shuts the GPU down.</p>
      </div>
      <div id="lv-list"><div class="card empty">Connect your wallet to see your sessions.</div></div>`;
    grid.after(root);

    const lot = $("#lv-lot"), hoursIn = $("#lv-hours"), out = $("#lv-msg"), list = $("#lv-list");
    let lots = [], sessions = [], botReady = false, me = null, busy = {}, pods = {}, gpuInfo = null;
    const accessCache = {};
    const sshKey = () => { try { return localStorage.getItem("hg_ssh") || ""; } catch (e) { return ""; } };
    $("#lv-ssh").value = sshKey();
    $("#lv-ssh").onchange = () => { try { localStorage.setItem("hg_ssh", $("#lv-ssh").value.trim()); } catch (e) { /* ignore */ } };
    // Mainnet: starting a session is only offered once GPUs can actually be launched and settled.
    const canStart = () => TESTNET || !!(gpuInfo && gpuInfo.live);
    getJSON(`/api/gpu?action=status&net=${NET}`).then((g) => {
      gpuInfo = g;
      if (g && g.accepted && g.limits && canStart()) $("#lv-note").textContent = `${TESTNET ? "Real GPUs on testnet" : "GPUs"}: ${g.limits.gpus.join(", ")}, up to ${g.limits.maxHours} h per session. ` + $("#lv-note").textContent;
      if (!canStart()) { $("#lv-start").disabled = true; msg(out, "GPU sessions open soon. Your hours stay in your wallet until then.", ""); }
      else $("#lv-start").disabled = !lots.length;
      draw();
    }).catch(() => {});
    const byKey = (k) => sessions.find((x) => x.key === k);
    async function signUse(s, a) {
      return eth().request({ method: "personal_sign", params: [hexOf(s.useMessage || `Hourglass ${C.NETWORK}: use session #${s.id}`), a] });
    }

    async function load() {
      me = await account();
      if (!me) {
        lot.innerHTML = `<option value="">Connect your wallet</option>`;
        list.innerHTML = `<div class="card empty">Connect your wallet to see your sessions.<br><br><button class="btn primary" id="lv-connect">Connect wallet</button></div>`;
        $("#lv-connect").onclick = needAccount;
        return;
      }
      try {
        const [ser, ses] = await Promise.all([getJSON(`/api/series?net=${NET}&owner=${me}`), getJSON(`/api/keeper?action=sessions&net=${NET}&user=${me}`)]);
        const groups = [{ hourglass: C.HOURGLASS_ADDRESS, series: ser.series || [] }, ...(ser.older || []).map((o) => ({ ...o, older: true }))];
        const symbols = {};
        lots = [];
        groups.forEach((g) => (g.series || []).forEach((s) => {
          symbols[keyOf(g.hourglass, s.id)] = s.symbol;
          if (s.balance > 0 && s.expiry > Date.now()) lots.push({ ...s, hg: g.hourglass, older: !!g.older, key: keyOf(g.hourglass, s.id) });
        }));
        sessions = (ses.sessions || []).map((s) => ({ ...s, key: keyOf(s.hourglass, s.id), older: !!s.hourglass && s.hourglass.toLowerCase() !== CUR,
          botReady: s.botReady != null ? s.botReady : !!ses.botReady, symbol: symbols[keyOf(s.hourglass, s.seriesId)] || "series " + s.seriesId }));
        botReady = sessions.filter((x) => x.open).every((x) => x.botReady) && !!ses.botReady;
        pods = {};
        const openBy = {};
        sessions.filter((x) => x.open).forEach((x) => (openBy[x.hourglass || CUR] = openBy[x.hourglass || CUR] || []).push(x.id));
        await Promise.all(Object.entries(openBy).map(async ([hg, ids]) => {
          const r = await getJSON(`/api/gpu?action=pods&net=${NET}${hgParam(hg)}&ids=${ids.join(",")}`).catch(() => ({ pods: {} }));
          Object.entries(r.pods || {}).forEach(([id, p]) => (pods[keyOf(hg, id)] = p));
        }));
      } catch (e) { msg(out, "Couldn't load from the chain: " + e.message, "err"); return; }
      const keep = lot.value;
      lot.innerHTML = lots.length ? lots.map((s) => `<option value="${s.key}">${esc(s.symbol)}${s.older ? " (earlier contract)" : ""} · ${hrs(s.balance)} available</option>`).join("")
        : `<option value="">No hour tokens yet: buy some first</option>`;
      const want = new URLSearchParams(location.search).get("lot") || "";   // from My hours: "s<id>" or "<contract>:s<id>"
      const m = /^(?:(0x[0-9a-fA-F]{40}):)?s(\d+)$/.exec(want);
      const pre = m ? keyOf(m[1], m[2]) : "";
      if (keep && lots.some((s) => s.key === keep)) lot.value = keep;
      else if (pre && lots.some((s) => s.key === pre)) lot.value = pre;
      $("#lv-start").disabled = !lots.length || !canStart();
      draw();
    }

    function draw() {
      if (!me) return;
      const now = Date.now();
      const open = sessions.filter((s) => s.open), closed = sessions.filter((s) => !s.open).slice(0, 8);
      const bot = botReady || !open.length ? "" : `<div class="msg show err" style="margin:0 0 12px">The keeper bot isn't connected yet, so sessions can't be stopped and settled. Your hours stay safe in escrow and come back automatically after 7 days if nobody settles.</div>`;
      list.innerHTML = bot + (open.length ? open.map((s) => {
        const used = Math.min(s.locked, Math.ceil(Math.max(1, (now - s.startedAt) / 6e4)) / 60);
        const ending = now >= s.startedAt + s.locked * 36e5;
        return `<div class="card" style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center">
          <div><b>Session #${s.id}</b> <span class="tag mono">${esc(s.symbol)}</span>${s.older ? ' <span class="tag">earlier contract</span>' : ""} <span class="pill live"><span class="dot"></span>${ending ? "Closing" : "Running"}</span></div>
          <button class="btn small" data-stop="${s.key}" ${!s.botReady || busy[s.key] || ending ? "disabled" : ""}>${busy[s.key] ? "Stopping…" : "Stop and settle"}</button></div>
          <div class="row"><span class="muted">Started</span><b>${new Date(s.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</b></div>
          <div class="row"><span class="muted">Used / locked</span><b>${hrs(used)} / ${hrs(s.locked)}</b></div>
          <div class="bar" style="margin:8px 0 12px"><i style="width:${Math.min(100, (used / s.locked) * 100)}%"></i></div>
          ${gpuBlock(s, ending)}</div>`;
      }).join("") : `<div class="card empty">No running sessions.</div>`) +
        (closed.length ? `<h3 style="margin-top:24px">Settled</h3><div class="card table-wrap"><table><thead><tr><th>Session</th><th>Token</th><th class="num">Locked</th><th>Started</th></tr></thead><tbody>
          ${closed.map((s) => `<tr><td class="mono">#${s.id}${s.older ? " <span class=\"tag\">earlier</span>" : ""}</td><td class="mono">${esc(s.symbol)}</td><td class="num">${hrs(s.locked)}</td><td>${new Date(s.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td></tr>`).join("")}
          </tbody></table></div><p class="note" style="margin-top:8px">Used hours are burned and the rest is back in your wallet. Check <a href="/hours">My hours</a>.</p>` : "");
      $$("[data-stop]", list).forEach((b) => (b.onclick = () => stop(b.dataset.stop)));
      $$("[data-launch]", list).forEach((b) => (b.onclick = () => launch(b.dataset.launch)));
      $$("[data-open]", list).forEach((b) => (b.onclick = () => openAccess(b.dataset.open)));
      $$("[data-copy]", list).forEach((b) => (b.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy); toast("Copied"); }));
    }

    function gpuBlock(s, ending) {
      const p = pods[s.key], a = accessCache[s.key];
      if (ending) return `<div class="note">Hours used up. The keeper is closing this session and shutting the GPU down.</div>`;
      if (!gpuInfo || !gpuInfo.accepted) return `<div class="note">GPU provider not connected yet. The session still runs on the contract.</div>`;
      if (!p) return `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn small primary" data-launch="${s.key}" ${busy["l" + s.key] ? "disabled" : ""}>${busy["l" + s.key] ? "Starting GPU…" : "Launch GPU"}</button><span class="note">Sign once in your wallet to start the GPU.</span></div>`;
      const st = String(p.status || "").toUpperCase();
      if (st === "FAILED") return `<div class="msg show err" style="margin:0">${esc(p.note || "No free GPU right now.")}</div>`;
      if (st !== "RUNNING") return `<div class="note"><span class="pill"><span class="dot"></span>starting</span> ${esc(p.note || "GPU is starting. This usually takes 1–3 minutes.")}</div>`;
      if (!a) return `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn small primary" data-open="${s.key}">Show access</button><span class="note">GPU is running${p.gpu ? " (" + esc(p.gpu) + ")" : ""}. Sign to see your login.</span></div>`;
      return `<div class="row"><span class="muted">Jupyter</span><b><a href="${esc(a.jupyterUrl)}" target="_blank" rel="noopener">Open Jupyter Lab</a></b></div>
        <div class="row"><span class="muted">Password</span><b class="mono">${esc(a.password)} <button class="btn small" data-copy="${esc(a.password)}">Copy</button></b></div>
        ${a.ssh ? `<div class="row"><span class="muted">SSH</span><b class="mono" style="font-size:12px;word-break:break-all">${esc(a.ssh)}</b></div>` : `<div class="note">For terminal access, add your SSH public key before starting a session.</div>`}`;
    }

    async function launch(k) {
      const s = byKey(k); if (!s) return;
      const a = await needAccount(); if (!a) return;
      busy["l" + k] = true; draw();
      try {
        const sig = await signUse(s, a);
        accessCache["sig" + k] = sig;
        const r = await getJSON(`/api/gpu?action=launch&net=${NET}${hgParam(s.hourglass)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id, sig, sshKey: sshKey() }) });
        pods[k] = r; toast("GPU requested. It usually takes 1–3 minutes.");
      } catch (e) { msg(out, errText(e), "err"); }
      finally { delete busy["l" + k]; draw(); }
    }
    async function openAccess(k) {
      const s = byKey(k); if (!s) return;
      const a = await needAccount(); if (!a) return;
      try {
        const sig = accessCache["sig" + k] || await signUse(s, a);
        accessCache["sig" + k] = sig;
        accessCache[k] = await getJSON(`/api/gpu?action=access&net=${NET}${hgParam(s.hourglass)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s.id, sig }) });
        draw();
      } catch (e) { msg(out, errText(e), "err"); }
    }

    $("#lv-start").onclick = async () => {
      const a = await needAccount(); if (!a) return;
      const s = lots.find((x) => x.key === lot.value);
      const want = Math.round((Number(hoursIn.value) || 0) * 4) / 4;
      if (!canStart()) return msg(out, "GPU sessions aren't open yet.", "err");
      if (!s) return msg(out, "Pick hours to use first.", "err");
      if (want < 0.25) return msg(out, "Minimum is 0.25 hours.", "err");
      if (want > s.balance) return msg(out, `You only have ${hrs(s.balance)} of ${s.symbol}.`, "err");
      // Don't lock hours for a GPU this network can't launch right now.
      const GPU_NAMES = ["RTX 4090", "A100 80GB", "H100", "H200", "B200"];
      const ok = gpuInfo && gpuInfo.limits && gpuInfo.limits.gpus;
      if (ok && !ok.includes(GPU_NAMES[s.gpu])) return msg(out, `${TESTNET ? "Testnet GPUs" : "GPUs"} are limited to ${ok.join(", ")} for now, so ${s.symbol} can't launch here yet. Your hours stay in your wallet.`, "err");
      const b = $("#lv-start"); b.disabled = true;
      try {
        msg(out, "Confirm in your wallet…");
        const amount = BigInt(Math.round(want * 4)) * 25n * 10n ** 16n;
        await sendTx(a, s.hg, SEL.startSession + u256(s.id) + u256(amount));
        msg(out, `Session started: ${hrs(want)} of ${s.symbol} locked in escrow.`, "ok");
        await load();
      } catch (e) { msg(out, errText(e), "err"); }
      finally { b.disabled = false; }
    };

    async function stop(k) {
      const s0 = byKey(k); if (!s0) return;
      const a = await needAccount(); if (!a) return;
      busy[k] = true; draw();
      try {
        const sig = await eth().request({ method: "personal_sign", params: [hexOf(s0.stopMessage || `Hourglass ${C.NETWORK}: stop session #${s0.id}`), a] });
        const r = await getJSON(`/api/keeper?action=stop&net=${NET}${hgParam(s0.hourglass)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: s0.id, sig }) });
        toast(`Stopping: ${hrs(r.used)} used, ${hrs(r.returned)} coming back`);
        for (let i = 0; i < 20; i++) { await sleep(2500); await load(); const s = byKey(k); if (s && !s.open) break; }
        toast("Settled. Unused hours are back in your wallet.");
      } catch (e) { msg(out, errText(e), "err"); }
      finally { delete busy[k]; draw(); }
    }

    document.addEventListener("hg:wallet", load);
    if (eth() && eth().on) eth().on("accountsChanged", () => setTimeout(load, 50));
    load();
    setInterval(draw, 5000);
    // Close sessions whose hours have run out, then refresh.
    setInterval(async () => {
      if (sessions.some((s) => s.open && Date.now() >= s.startedAt + s.locked * 36e5)) { await nudgeKeeper(true); await sleep(4000); load(); }
      else if (sessions.some((s) => s.open)) load();
    }, 15000);
    nudgeKeeper();
  }

  // ─── Keeper page: connect the bot (owner only) ───
  async function keeperPage() {
    const root = $("#keeper-root");
    const draw = async () => {
      root.innerHTML = `<div class="card empty">Loading the bot's status…</div>`;
      let st;
      try { st = await getJSON(`/api/keeper?action=status&net=${NET}`); } catch (e) { root.innerHTML = `<div class="card empty">Couldn't load: ${esc(e.message)}</div>`; return; }
      const me = await account();
      const isOwner = me && st.owner && me.toLowerCase() === st.owner.toLowerCase();
      const ok = (b) => (b ? `<span class="ck ok" style="width:20px;height:20px;font-size:11px">✓</span>` : `<span class="ck bad" style="width:20px;height:20px;font-size:11px">×</span>`);
      const lowGas = st.botEth != null && st.botEth < 0.0005;
      const ethName = TESTNET ? "test ETH" : "ETH";
      root.innerHTML = `<div class="grid g2" style="align-items:start">
        <div class="card pad-lg">
          <h3>Status</h3>
          <div class="row"><span class="muted">Bot wallet</span><b class="mono">${st.bot ? short(st.bot) : "not set up"}</b></div>
          <div class="row"><span class="muted">Bot gas (${ethName})</span><b>${st.botEth != null ? st.botEth.toFixed(5) : "—"} ${st.bot ? ok(!lowGas) : ""}</b></div>
          <div class="row"><span class="muted">Keeper role</span><b class="mono">${short(st.keeper)} ${st.bot ? ok(st.keeper === st.bot) : ""}</b></div>
          <div class="row"><span class="muted">Operator role</span><b class="mono">${short(st.operator)} ${st.bot ? ok(st.operator === st.bot) : ""}</b></div>
          <div class="row"><span class="muted">Owner</span><b class="mono">${short(st.owner)}</b></div>
          ${st.prices.map((p) => `<div class="row"><span class="muted">${esc(p.key.toUpperCase())} price</span><b>$${p.price.toFixed(4)} · ${p.ageHours != null ? p.ageHours + " h old" : "never"}</b></div>`).join("")}
          <div class="row"><span class="muted">Sessions on chain</span><b>${st.sessionCount}</b></div>
          <p class="note" style="margin:12px 0 0">${st.ownerIsBot ? "<b>The bot key is your owner wallet.</b> Use a separate, new wallet for the bot, so a leaked server key can't take over the contract or its surplus." : st.ready ? "The bot is running. It re-posts prices once they're 6 hours old (at least daily) and closes sessions whose hours ran out." + (TESTNET ? "" : " USDG for used hours is paid to the bot wallet.") : st.bot ? "Finish the steps to switch the bot on." : `The bot wallet's key hasn't been added to the site yet (KEEPER_KEY_${C.NETWORK.toUpperCase()} in Vercel).`}</p>
        </div>
        <div class="card pad-lg">
          <h3>Set up</h3>
          <p class="muted">${isOwner ? "You're connected as the contract owner." : me ? "Connect the owner wallet (" + short(st.owner) + ") to change roles." : "Connect the owner wallet to make changes."}</p>
          <div class="field"><label for="kp-eth">1. Send the bot ${ethName} for gas</label><input id="kp-eth" type="number" min="0" step="0.001" value="${TESTNET ? "0.002" : "0.001"}"></div>
          <button class="btn block" id="kp-fund" ${st.bot && !st.ownerIsBot ? "" : "disabled"}>Send ${ethName} to the bot</button>
          <div style="height:14px"></div>
          <label>2. Give the bot the keeper and operator roles</label>
          <button class="btn primary block" id="kp-roles" ${st.bot && isOwner && !st.ready && !st.ownerIsBot ? "" : "disabled"}>${st.ready ? "Roles already set" : "Make the bot keeper and operator"}</button>
          <p class="note" style="margin:8px 0 14px">Your wallet stays the owner, so you can still post prices from the deploy page and change roles back any time.</p>
          <label>3. Run the bot once</label>
          <button class="btn block" id="kp-run" ${st.ready ? "" : "disabled"}>Run keeper now</button>
          <div class="msg" id="kp-msg"></div>
        </div></div>`;
      const out = $("#kp-msg");
      $("#kp-fund").onclick = async () => {
        const a = await needAccount(); if (!a) return;
        const v = Number($("#kp-eth").value);
        if (!(v > 0)) return msg(out, "Enter an amount.", "err");
        try { msg(out, "Confirm in your wallet…"); await sendTx(a, st.bot, "0x", BigInt(Math.round(v * 1e9)) * 10n ** 9n); msg(out, "Sent.", "ok"); setTimeout(draw, 1500); }
        catch (e) { msg(out, errText(e), "err"); }
      };
      $("#kp-roles").onclick = async () => {
        const a = await needAccount(); if (!a) return;
        try {
          msg(out, "Confirm in your wallet…");
          await sendTx(a, C.HOURGLASS_ADDRESS, SEL.setRoles + pad(st.owner) + pad(st.bot) + pad(st.bot));
          msg(out, "Done. The bot is now keeper and operator.", "ok"); setTimeout(draw, 1500);
        } catch (e) { msg(out, errText(e), "err"); }
      };
      $("#kp-run").onclick = async () => {
        msg(out, "Running…");
        const r = await nudgeKeeper(true);
        if (!r) return msg(out, "Couldn't reach the bot.", "err");
        const lines = (r.done || []).map((d) => d.action === "postPrice" ? `Posted ${d.gpu} at $${d.price}` : `Settled session #${d.session}`);
        msg(out, (lines.length ? lines.join(" · ") : "Nothing to do: prices are fresh and no sessions have run out.") + ((r.errors || []).length ? " Problems: " + r.errors.join("; ") : ""), (r.errors || []).length ? "err" : "ok");
      };
    };
    document.addEventListener("hg:wallet", draw);
    draw();
  }

  if (PAGE === "buy") { if (TESTNET) faucet(); else nudgeKeeper(); }
  if (PAGE === "sessions") sessionsPage();
  if (PAGE === "keeper") keeperPage();
})();
