/* Hourglass deploy console. Runs entirely in the browser with the user's own wallet. */
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  const SOLC_URL = "https://binaries.soliditylang.org/bin/soljson-v0.8.24+commit.e11b9ed9.js";
  const NETS = {
    testnet: { id: 46630, hex: "0xb626", name: "Robinhood Chain Testnet", rpc: "https://rpc.testnet.chain.robinhood.com",
      explorer: "https://explorer.testnet.chain.robinhood.com", usdg: "" },
    mainnet: { id: 4663, hex: "0x1237", name: "Robinhood Chain", rpc: "https://rpc.mainnet.chain.robinhood.com",
      explorer: "https://robinhoodchain.blockscout.com", usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" },
  };
  // Hourglass v3: five GPUs out of the box (ids are fixed in the contract).
  const GPUS = [
    { id: 0, key: "rtx4090", name: "RTX 4090", sym: "RTX4090" },
    { id: 1, key: "a100", name: "A100 80GB", sym: "A100" },
    { id: 2, key: "h100", name: "H100", sym: "H100" },
    { id: 3, key: "h200", name: "H200", sym: "H200" },
    { id: 4, key: "b200", name: "B200", sym: "B200" },
  ];
  const TERMS = [{ days: 30, bps: 200 }, { days: 90, bps: 600 }, { days: 180, bps: 1200 }];
  const SERIES = [];
  GPUS.forEach((g) => TERMS.forEach((t) => SERIES.push({ gpu: g.id, gname: g.name, days: t.days, bps: t.bps,
    name: `Hourglass ${g.sym} ${t.days}d`, symbol: `h${g.sym}-${t.days}` })));

  const S = { net: null, provider: null, signer: null, addr: null, chainId: null, built: null };

  // ─── storage ───
  // v3 progress is kept apart from the earlier deploys, so this page starts fresh for v3.
  const STORE = "hg_deploy_v3";
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (e) { return {}; } };
  const save = (patch) => {
    const all = load(); const k = S.net || "testnet";
    all[k] = { ...(all[k] || {}), ...patch };
    try { localStorage.setItem(STORE, JSON.stringify(all)); } catch (e) { /* storage blocked */ }
  };
  const saved = () => (load()[S.net] || {});

  // ─── helpers ───
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test((a || "").trim());
  const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
  const net = () => NETS[S.net];
  const link = (kind, v) => `<a href="${net().explorer}/${kind}/${v}" target="_blank" rel="noopener">${kind === "tx" ? short(v) : v}</a>`;
  let logStarted = false;
  function log(html, cls) {
    const el = $("#d-log");
    if (!logStarted) { el.innerHTML = ""; logStarted = true; }
    const d = document.createElement("div");
    if (cls) d.className = cls;
    d.innerHTML = `${new Date().toLocaleTimeString()} · ${html}`;
    el.appendChild(d); el.scrollTop = el.scrollHeight;
  }
  const errText = (e) => {
    if (e && (e.code === "ACTION_REJECTED" || e.code === 4001)) return "You rejected it in your wallet.";
    return (e && (e.shortMessage || (e.info && e.info.error && e.info.error.message) || e.reason || e.message)) || String(e);
  };
  async function busy(btn, label, fn) {
    const old = btn.textContent; btn.disabled = true; btn.textContent = label;
    try { await fn(); } catch (e) { log(errText(e), "err"); }
    finally { btn.disabled = false; btn.textContent = old; refresh(); }
  }
  async function sendAndWait(promise, what) {
    const tx = await promise;
    log(`${what}: sent ${link("tx", tx.hash)}, waiting for confirmation…`);
    const rc = await tx.wait();
    if (!rc || rc.status !== 1) throw new Error(`${what} failed on-chain`);
    log(`${what}: confirmed`);
    return rc;
  }

  // ─── wallet ───
  const eth = () => window.ethereum;
  async function connect() {
    if (!eth()) { log("No wallet found. Open this page inside MetaMask, Rabby or another wallet's browser.", "err"); return; }
    if (!S.net) { log("Pick Testnet or Mainnet first.", "err"); return; }
    await eth().request({ method: "eth_requestAccounts" });
    await ensureChain();
    S.provider = new ethers.BrowserProvider(eth(), "any");
    S.signer = await S.provider.getSigner();
    S.addr = await S.signer.getAddress();
    S.chainId = Number((await S.provider.getNetwork()).chainId);
    const bal = await S.provider.getBalance(S.addr);
    $("#d-wallet").innerHTML = `${net().name} · ${link("address", S.addr)}<br>Balance: ${Number(ethers.formatEther(bal)).toFixed(5)} ETH`;
    $("#d-connect").textContent = short(S.addr);
    if (!$("#d-keeper").value) $("#d-keeper").value = saved().keeper || S.addr;
    if (!$("#d-operator").value) $("#d-operator").value = saved().operator || S.addr;
    log(`Connected ${short(S.addr)} on ${net().name}`);
    refresh();
  }
  async function ensureChain() {
    const n = net();
    const cur = parseInt(await eth().request({ method: "eth_chainId" }), 16);
    if (cur === n.id) return;
    try {
      await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: n.hex }] });
    } catch (e) {
      if (e && (e.code === 4902 || /unrecognized|not been added|unknown chain/i.test(e.message || ""))) {
        await eth().request({ method: "wallet_addEthereumChain", params: [{ chainId: n.hex, chainName: n.name,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [n.rpc], blockExplorerUrls: [n.explorer] }] });
      } else throw e;
    }
  }
  if (eth() && eth().on) {
    eth().on("accountsChanged", () => { if (S.addr) connect().catch((e) => log(errText(e), "err")); });
    eth().on("chainChanged", () => { if (S.addr) connect().catch((e) => log(errText(e), "err")); });
  }

  // ─── compile ───
  function compile() {
    return new Promise(async (resolve, reject) => {
      try {
        const [hg, mock] = await Promise.all([
          fetch("/contracts/HourglassV3.sol", { cache: "no-store" }).then((r) => r.text()),
          fetch("/contracts/MockUSDG.sol", { cache: "no-store" }).then((r) => r.text()),
        ]);
        const input = { language: "Solidity", sources: { "Hourglass.sol": { content: hg }, "MockUSDG.sol": { content: mock } },
          settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun",
            outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } } };
        const w = new Worker("/deploy-worker.js");
        const timer = setTimeout(() => { w.terminate(); reject(new Error("Compiler took too long. Check your connection and try again.")); }, 120000);
        w.onmessage = (e) => {
          clearTimeout(timer); w.terminate();
          if (!e.data.ok) return reject(new Error("Compiler failed to load: " + e.data.error));
          const out = JSON.parse(e.data.out);
          const errs = (out.errors || []).filter((x) => x.severity === "error");
          if (errs.length) return reject(new Error(errs.map((x) => x.formattedMessage || x.message).join("\n")));
          const pick = (f, c) => { const x = out.contracts[f][c]; return { abi: x.abi, bytecode: "0x" + x.evm.bytecode.object }; };
          resolve({ Hourglass: pick("Hourglass.sol", "Hourglass"), MockUSDG: pick("MockUSDG.sol", "MockUSDG"),
            HourToken: pick("Hourglass.sol", "HourToken"), source: hg });
        };
        w.onerror = (e) => { clearTimeout(timer); w.terminate(); reject(new Error("Compiler worker error: " + (e.message || "unknown"))); };
        w.postMessage({ id: 1, url: SOLC_URL, input });
      } catch (e) { reject(e); }
    });
  }

  // ─── contracts ───
  const hgAddr = () => ($("#d-hg").value || "").trim();
  const usdgAddr = () => ($("#d-usdg").value || "").trim();
  const hgC = (runner) => new ethers.Contract(hgAddr(), S.built.Hourglass.abi, runner || S.signer);

  async function readChain() {
    if (!S.built || !S.provider || !isAddr(hgAddr())) return null;
    try {
      const c = hgC(S.provider);
      const [count, markup, xfee, owner, version, ...px] = await Promise.all([c.seriesCount(), c.markupBps(), c.expiryFeeBps(), c.owner(),
        c.VERSION(), ...GPUS.map((g) => c.marketPrice(g.id))]);
      if (Number(version) < 3) return { error: "That address is an earlier Hourglass version. Deploy v3 here, or paste a v3 address." };
      return { count: Number(count), markup: Number(markup), xfee: Number(xfee), owner, prices: px.map((x) => Number(x) / 1e6) };
    } catch (e) { return { error: errText(e) }; }
  }

  // ─── UI state ───
  function renderSeries(count) {
    const caps = saved().caps || {};
    $("#d-series").innerHTML = SERIES.map((s, i) => `<div class="srow"><span><b>${s.gname}</b> · ${s.days} days <span class="muted mono" style="font-size:12px">${s.symbol}</span></span>
      <input data-cap="${i}" inputmode="numeric" value="${caps[i] || 500}" aria-label="Hour cap for ${s.symbol}" ${i < count ? "disabled" : ""}>
      <span class="st ${i < count ? "ok" : ""}">${i < count ? "Created" : "Not yet"}</span></div>`).join("");
    $$("[data-cap]").forEach((el) => (el.onchange = () => { const c = saved().caps || {}; c[el.dataset.cap] = el.value; save({ caps: c }); }));
  }

  async function refresh() {
    const on = (id, ok) => $(id).classList.toggle("locked", !ok);
    const done = (id, ok) => $(id).classList.toggle("done", !!ok);
    const connected = !!S.addr && S.chainId === (net() && net().id);
    done("#s1", connected);
    on("#s2", true); done("#s2", !!S.built);
    on("#s3", connected && !!S.built); done("#s3", isAddr(usdgAddr()));
    on("#s4", connected && !!S.built && isAddr(usdgAddr())); done("#s4", isAddr(hgAddr()));
    const st = await readChain();
    const ready = connected && !!S.built && isAddr(hgAddr()) && st && !st.error;
    on("#s5", ready); on("#s6", ready); on("#s7", ready); on("#s8", ready);
    if (st && st.error) $("#d-onchain").textContent = "Couldn't read the contract: " + st.error;
    if (ready) {
      const fresh = st.prices.every((p) => p > 0);
      done("#s5", fresh);
      $("#d-onchain").textContent = "On-chain prices: " + GPUS.map((g, i) => `${g.name} ${st.prices[i] ? "$" + st.prices[i].toFixed(3) : "not set"}`).join(" · ");
      done("#s6", st.count >= SERIES.length);
      renderSeries(st.count);
      $("#d-create").textContent = st.count >= SERIES.length ? `All ${SERIES.length} created` : st.count ? `Create remaining ${SERIES.length - st.count}` : "Create series";
      $("#d-create").disabled = st.count >= SERIES.length;
      done("#s7", true);
      if (document.activeElement !== $("#d-markup")) $("#d-markup").value = st.markup / 100;
      if (document.activeElement !== $("#d-xfee")) $("#d-xfee").value = st.xfee / 100;
      const sum = [
        `Network: ${net().name} (chain ${net().id})`,
        `Hourglass: ${hgAddr()}`,
        `USDG: ${usdgAddr()}${S.net === "testnet" ? " (test copy)" : ""}`,
        `Owner: ${st.owner}`,
        `Keeper: ${($("#d-keeper").value || "").trim()}`,
        `Operator: ${($("#d-operator").value || "").trim()}`,
        `Hourglass version: 3`,
        `Series created: ${st.count} of ${SERIES.length}`,
        `Markup: ${st.markup / 100}% · Swap-back fee: ${st.xfee / 100}%`,
      ].join("\n");
      $("#d-summary").textContent = sum;
      done("#s8", st.count >= SERIES.length && fresh);
    } else {
      renderSeries(0);
    }
  }

  function applyNet(k) {
    S.net = k;
    $$("#d-net button").forEach((b) => b.classList.toggle("on", b.dataset.net === k));
    const s = saved();
    const n = NETS[k];
    $("#d-usdg").value = n.usdg || s.usdg || (k === "testnet" ? "0xc492908b855e6CcAC633F5eb6C9eAa04BD7e810e" : "");   // the site's test USDG
    $("#d-usdg").readOnly = !!n.usdg;
    $("#d-usdg-acts").hidden = k === "mainnet";
    $("#d-usdg-text").textContent = k === "mainnet"
      ? "Mainnet uses real USDG. The address is filled in for you."
      : "On testnet there's no real USDG. The site's test copy is filled in, and anyone can mint it.";
    $("#d-hg").value = s.hourglass || "";
    $("#d-keeper").value = s.keeper || S.addr || "";
    $("#d-operator").value = s.operator || S.addr || "";
    $("#d-faucet").hidden = k === "mainnet";
    $("#d-mainwarn").hidden = $("#d-ackwrap").hidden = k !== "mainnet";
    try { localStorage.setItem("hg_deploy_net", k); } catch (e) { /* ignore */ }
    if (S.addr) connect().catch((e) => log(errText(e), "err")); else refresh();
  }

  // ─── actions ───
  $$("#d-net button").forEach((b) => (b.onclick = () => applyNet(b.dataset.net)));
  $("#d-connect").onclick = () => busy($("#d-connect"), "Connecting…", connect);

  $("#d-compile").onclick = () => busy($("#d-compile"), "Compiling…", async () => {
    log("Loading the Solidity 0.8.24 compiler…");
    S.built = await compile();
    const size = (b) => ((b.length - 2) / 2).toLocaleString();
    $("#d-compiled").hidden = false;
    $("#d-compiled").textContent = `Ready. Hourglass v3 ${size(S.built.Hourglass.bytecode)} bytes · MockUSDG ${size(S.built.MockUSDG.bytecode)} bytes · fingerprint ${ethers.keccak256(S.built.Hourglass.bytecode).slice(0, 18)}…`;
    log("Compiled HourglassV3.sol and MockUSDG.sol with no errors");
  });

  $("#d-mock").onclick = () => busy($("#d-mock"), "Deploying…", async () => {
    if (S.net !== "testnet") throw new Error("Test USDG is for testnet only.");
    const f = new ethers.ContractFactory(S.built.MockUSDG.abi, S.built.MockUSDG.bytecode, S.signer);
    log("Deploying test USDG. Approve it in your wallet.");
    const c = await f.deploy();
    log(`Test USDG: sent ${link("tx", c.deploymentTransaction().hash)}, waiting…`);
    await c.waitForDeployment();
    const a = await c.getAddress();
    $("#d-usdg").value = a; save({ usdg: a });
    log(`Test USDG deployed at ${link("address", a)}`);
  });

  $("#d-mint").onclick = () => busy($("#d-mint"), "Minting…", async () => {
    if (!isAddr(usdgAddr())) throw new Error("Deploy or paste the test USDG address first.");
    const c = new ethers.Contract(usdgAddr(), S.built.MockUSDG.abi, S.signer);
    await sendAndWait(c.mint(S.addr, 10000n * 1000000n), "Mint 10,000 test USDG");
  });

  $("#d-usdg").onchange = () => { if (isAddr(usdgAddr())) save({ usdg: usdgAddr() }); refresh(); };
  $("#d-hg").onchange = () => { if (isAddr(hgAddr())) save({ hourglass: hgAddr() }); refresh(); };
  $("#d-keeper").onchange = () => save({ keeper: $("#d-keeper").value.trim() });
  $("#d-operator").onchange = () => save({ operator: $("#d-operator").value.trim() });

  $("#d-deploy").onclick = () => busy($("#d-deploy"), "Deploying…", async () => {
    const k = $("#d-keeper").value.trim(), o = $("#d-operator").value.trim(), u = usdgAddr();
    if (![k, o, u].every(isAddr)) throw new Error("USDG, keeper and operator must all be valid 0x addresses.");
    if (S.net === "mainnet" && !$("#d-ack").checked) throw new Error("Tick the box to confirm you understand the contract is unaudited.");
    if (isAddr(hgAddr()) && !confirm("You already have a Hourglass v3 address here. Deploy a new one anyway?")) return;
    const f = new ethers.ContractFactory(S.built.Hourglass.abi, S.built.Hourglass.bytecode, S.signer);
    log("Deploying Hourglass v3. Approve it in your wallet.");
    const c = await f.deploy(u, k, o);
    log(`Hourglass: sent ${link("tx", c.deploymentTransaction().hash)}, waiting…`);
    await c.waitForDeployment();
    const a = await c.getAddress();
    $("#d-hg").value = a; save({ hourglass: a, keeper: k, operator: o });
    log(`Hourglass deployed at ${link("address", a)}`);
  });

  async function fillPrices() {
    try {
      const r = await fetch("/api/prices"); const j = await r.json();
      GPUS.forEach((g, i) => { const x = (j.gpus || []).find((y) => y.key === g.key); if (x && !$("#d-p" + i).value) $("#d-p" + i).value = x.price; });
    } catch (e) { /* user can type them */ }
  }

  $("#d-prices").onclick = () => busy($("#d-prices"), "Posting…", async () => {
    const vals = GPUS.map((g, i) => Number($("#d-p" + i).value));
    if (vals.some((v) => !(v > 0) || v > 1000)) throw new Error("Each price must be a number in dollars per hour, like 3.96.");
    const c = hgC();
    for (let i = 0; i < GPUS.length; i++) {
      const units = BigInt(Math.round(vals[i] * 1e6));
      await sendAndWait(c.postPrice(i, units), `${GPUS[i].name} price $${vals[i]}`);
    }
  });

  $("#d-create").onclick = () => busy($("#d-create"), "Creating…", async () => {
    const c = hgC();
    const start = Number(await c.seriesCount());
    if (start >= SERIES.length) { log(`All ${SERIES.length} series already exist.`); return; }
    for (let i = start; i < SERIES.length; i++) {
      const s = SERIES[i];
      const cap = parseInt(($(`[data-cap="${i}"]`) || {}).value || "500", 10);
      if (!(cap > 0)) throw new Error(`Cap for ${s.symbol} must be a whole number above 0.`);
      const now = Number((await S.provider.getBlock("latest")).timestamp);
      const expiry = now + s.days * 86400;
      await sendAndWait(c.createSeries(s.gpu, s.bps, expiry, cap, s.name, s.symbol), `Series ${i} ${s.symbol} (${cap} h)`);
      const n = Number(await c.seriesCount());
      if (n !== i + 1) throw new Error(`Expected ${i + 1} series on-chain but found ${n}. Stopping so the order stays right.`);
      renderSeries(n);
    }
  });

  $("#d-fees").onclick = () => busy($("#d-fees"), "Updating…", async () => {
    const m = Math.round(Number($("#d-markup").value) * 100), x = Math.round(Number($("#d-xfee").value) * 100);
    if (!(m >= 0 && m <= 5000)) throw new Error("Markup must be between 0% and 50%.");
    if (!(x >= 0 && x <= 2000)) throw new Error("Swap-back fee must be between 0% and 20%.");
    await sendAndWait(hgC().setFees(m, x), `Fees: markup ${m / 100}%, swap-back ${x / 100}%`);
  });

  $("#d-copy").onclick = async () => {
    const t = $("#d-summary").textContent;
    try { await navigator.clipboard.writeText(t); log("Details copied. Paste them into the chat."); }
    catch (e) { const a = document.createElement("textarea"); a.value = t; document.body.appendChild(a); a.select(); document.execCommand("copy"); a.remove(); log("Details copied."); }
  };

  // ─── boot ───
  let start = "testnet";
  try { start = localStorage.getItem("hg_deploy_net") || "testnet"; } catch (e) { /* ignore */ }
  applyNet(start === "mainnet" ? "mainnet" : "testnet");
  fillPrices();
  if (!window.ethers) log("Couldn't load the ethers library. Check your connection and reload.", "err");
  if (!eth()) log("No wallet detected in this browser. Open this page inside MetaMask, Rabby or another wallet app's browser.", "err");
})();
