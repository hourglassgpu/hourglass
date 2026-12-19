/* Hourglass hour-token market page. Reads listings from the HourMarket contract and lets a connected
   wallet list, buy and cancel. Does nothing (the indicative table stays) while MARKET_ADDRESS is empty. */
(() => {
  const C = window.HOURGLASS_CONFIG;
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
  if (!isAddr(C.MARKET_ADDRESS) || !isAddr(C.HOURGLASS_ADDRESS) || !window.ethers) return;
  const E = window.ethers;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const GPU = ["RTX 4090", "A100 80GB", "H100", "H200", "B200"];
  $("#mk-live").hidden = false;
  $("#mk-soon").hidden = true;

  const MK_ABI = [
    "function getListings(uint256,uint256) view returns (tuple(address seller,uint256 seriesId,address token,uint64 expiry,uint256 amount,uint256 price,bool open)[])",
    "function listingCount() view returns (uint256)", "function feeBps() view returns (uint16)", "function paused() view returns (bool)",
    "function list(uint256 seriesId,uint256 amount,uint256 price) returns (uint256)",
    "function buy(uint256 listingId,uint256 amount,uint256 maxCost) returns (uint256)",
    "function cancel(uint256 listingId)", "function costOf(uint256,uint256) pure returns (uint256)"];
  const HG_ABI = ["function seriesCount() view returns (uint256)", "function quote(uint256) view returns (uint256)",
    "function series(uint256) view returns (tuple(address token,uint8 gpu,uint16 premiumBps,uint64 expiry,uint256 capHours,uint256 soldHours,uint256 paidUsdg,bool active,uint256 reserve,uint16 markupBps,uint16 expiryFeeBps))"];
  const ERC = ["function symbol() view returns (string)", "function balanceOf(address) view returns (uint256)",
    "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];

  let series = [], listings = [], me = null, paused = false, feeBps = 0;
  const costOf = (amount, price) => (amount * price + 10n ** 18n - 1n) / 10n ** 18n;   // same rounding as the contract
  const hrs = (v) => Number(E.formatUnits(v, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 });
  const usd = (v) => "$" + Number(E.formatUnits(v, 6)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const date = (t) => new Date(Number(t) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const msg = (el, text, kind) => { el.textContent = text; el.className = "msg show " + (kind || ""); };
  const errText = (e) => (e && (e.code === "ACTION_REJECTED" || e.code === 4001 || /rejected|denied/i.test(e.message || ""))) ? "Cancelled in your wallet."
    : ((e && (e.reason || e.shortMessage || e.message)) || "Something went wrong").replace(/^execution reverted:?\s*/i, "").replace("HourMarket: ", "");

  async function load() {
    const r = await fetch(`/api/market?net=${encodeURIComponent(C.NETWORK)}${me ? "&owner=" + me : ""}`, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    const bal = j.balances || {};
    series = [];
    j.series.forEach((s) => { series[s.id] = { ...s, quote: s.quote == null ? null : BigInt(s.quote), bal: BigInt(bal[s.id] || 0) }; });
    listings = j.listings.map((l) => ({ ...l, amount: BigInt(l.amount), price: BigInt(l.price) }));
    paused = !!j.paused; feeBps = j.feeBps || 0;
  }
  const loadBalances = load;

  function renderForm() {
    const now = Date.now() / 1000;
    const live = series.filter((s) => s && s.expiry > now);
    const sel = $("#mk-series"), keep = sel.value;
    sel.innerHTML = live.length ? live.map((s) => `<option value="${s.id}">${esc(s.symbol)} · ${GPU[s.gpu] || "GPU"}${me ? " · you hold " + hrs(s.bal) + " h" : ""}</option>`).join("")
      : `<option value="">No open series</option>`;
    if (keep && live.some((s) => String(s.id) === keep)) sel.value = keep;
    hint();
  }
  function hint() {
    const s = series[Number($("#mk-series").value)];
    if (!s) return;
    const parts = [];
    if (s.quote != null) parts.push(`New hours of ${s.symbol} cost ${usd(s.quote)} / hr today.`);
    parts.push(me ? `You hold ${hrs(s.bal)} h.` : "Connect a wallet to see your hours.");
    if (paused) parts.push("The market is paused: listing and buying are off, cancelling still works.");
    $("#mk-hint").textContent = parts.join(" ");
    if (!$("#mk-price").value && s.quote != null) $("#mk-price").placeholder = "e.g. " + Number(E.formatUnits(s.quote, 6)).toFixed(3);
  }
  function renderRows() {
    const now = Date.now() / 1000;
    const onlyMine = $("#mk-onlymine").checked;
    const rows = listings.filter((l) => l.open && (!onlyMine || (me && l.seller.toLowerCase() === me.toLowerCase())))
      .filter((l) => onlyMine || Number(l.expiry) > now)
      .sort((a, b) => (a.seriesId === b.seriesId ? (a.price < b.price ? -1 : 1) : Number(a.seriesId) - Number(b.seriesId)));
    if (!rows.length) { $("#mk-rows").innerHTML = `<tr><td colspan="6">${onlyMine ? "You have no open listings." : "No hours listed yet. Be the first."}</td></tr>`; return; }
    $("#mk-rows").innerHTML = rows.map((l) => {
      const s = series[Number(l.seriesId)] || {};
      const mine = me && l.seller.toLowerCase() === me.toLowerCase();
      let vs = "—";
      if (s.quote) { const d = (Number(l.price) / Number(s.quote) - 1) * 100; vs = `<span class="${d <= 0 ? "mk-up" : "mk-down"}">${d > 0 ? "+" : ""}${d.toFixed(1)}%</span>`; }
      const expired = Number(l.expiry) <= now;
      const act = expired ? (mine ? `<button class="btn small" data-cancel="${l.id}">Cancel</button>` : `<span class="note">Expired</span>`)
        : (mine ? `<button class="btn small" data-cancel="${l.id}">Cancel</button>` : "") + `<input type="number" min="0.01" step="0.01" value="${Number(E.formatUnits(l.amount, 18))}" data-amt="${l.id}" aria-label="Hours to buy"><button class="btn small primary" data-buy="${l.id}">Buy</button>`;
      return `<tr><td><b>${esc(s.symbol || "series " + l.seriesId)}</b><div class="note" style="margin:0">${GPU[s.gpu] || ""}</div></td>
        <td class="num">${hrs(l.amount)}</td><td class="num">${usd(l.price)}</td><td class="num">${vs}</td><td>${date(l.expiry)}</td>
        <td class="num"><div class="mk-buy">${act}</div></td></tr>`;
    }).join("");
  }
  async function refresh() {
    try { await load(); renderForm(); renderRows(); }
    catch (e) { $("#mk-rows").innerHTML = `<tr><td colspan="6">Couldn't load the market: ${esc(errText(e))}</td></tr>`; }
  }

  // ─── Wallet ───
  async function signer() {
    if (!window.ethereum) throw new Error("No wallet found. Install MetaMask, Rabby or another EVM wallet.");
    const bp = new E.BrowserProvider(window.ethereum);
    const accts = await bp.send("eth_requestAccounts", []);
    const id = Number((await bp.getNetwork()).chainId);
    if (id !== C.CHAIN_ID) {
      try { await bp.send("wallet_switchEthereumChain", [{ chainId: C.CHAIN_HEX }]); }
      catch (e) {
        if (e && (e.code === 4902 || (e.error && e.error.code === 4902) || /unrecognized|not been added/i.test(e.message || ""))) {
          await bp.send("wallet_addEthereumChain", [{ chainId: C.CHAIN_HEX, chainName: C.CHAIN_NAME, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [C.RPC_URL], blockExplorerUrls: [C.EXPLORER] }]);
        } else throw e;
      }
      return signer();
    }
    if (!me || me.toLowerCase() !== accts[0].toLowerCase()) { me = accts[0]; document.dispatchEvent(new CustomEvent("hg:wallet")); }
    return bp.getSigner();
  }
  async function ensureAllowance(sg, token, spender, amount, label, el) {
    const t = new E.Contract(token, ERC, sg);
    const have = await t.allowance(await sg.getAddress(), spender);
    if (have >= amount) return;
    msg(el, `Approve ${label} in your wallet (one time for this amount)…`);
    await (await t.approve(spender, amount)).wait();
  }

  $("#mk-series").addEventListener("change", hint);
  $("#mk-onlymine").addEventListener("change", renderRows);

  $("#mk-list").addEventListener("click", async () => {
    const el = $("#mk-list-msg"), btn = $("#mk-list");
    const s = series[Number($("#mk-series").value)];
    let amount, price;
    try { amount = E.parseUnits(String($("#mk-hours").value || "0"), 18); price = E.parseUnits(String($("#mk-price").value || "0"), 6); }
    catch (e) { return msg(el, "Enter hours with up to 18 decimals and a price with up to 6.", "err"); }
    if (!s) return msg(el, "Pick an hour token.", "err");
    if (amount < 10n ** 16n) return msg(el, "List at least 0.01 hours.", "err");
    if (price <= 0n) return msg(el, "Set a price per hour.", "err");
    btn.disabled = true;
    try {
      const sg = await signer();
      await loadBalances();
      const held = (series[s.id] || s).bal;
      if (held < amount) throw new Error(`You hold ${hrs(held)} h of ${s.symbol}.`);
      await ensureAllowance(sg, s.token, C.MARKET_ADDRESS, amount, s.symbol, el);
      msg(el, "Confirm the listing in your wallet…");
      await (await new E.Contract(C.MARKET_ADDRESS, MK_ABI, sg).list(s.id, amount, price)).wait();
      msg(el, `Listed ${hrs(amount)} h of ${s.symbol} at ${usd(price)} / hr.`, "ok");
      $("#mk-hours").value = "";
      await refresh();
    } catch (e) { msg(el, errText(e), "err"); }
    btn.disabled = false;
  });

  $("#mk-rows").addEventListener("click", async (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    const el = $("#mk-buy-msg");
    const id = Number(b.dataset.buy ?? b.dataset.cancel);
    const l = listings.find((x) => x.id === id);
    if (!l) return;
    b.disabled = true;
    try {
      const sg = await signer();
      const mk = new E.Contract(C.MARKET_ADDRESS, MK_ABI, sg);
      if (b.dataset.cancel != null) {
        msg(el, "Confirm the cancel in your wallet…");
        await (await mk.cancel(id)).wait();
        msg(el, `Listing cancelled. ${hrs(l.amount)} h are back in your wallet.`, "ok");
      } else {
        const input = document.querySelector(`[data-amt="${id}"]`);
        let amount = E.parseUnits(String(input.value || "0"), 18);
        if (amount <= 0n) throw new Error("Enter how many hours to buy.");
        if (amount > l.amount) amount = l.amount;
        const left = l.amount - amount;
        if (left > 0n && left < 10n ** 16n) amount = l.amount;     // don't leave dust behind
        const cost = costOf(amount, l.price);
        await ensureAllowance(sg, C.USDG_ADDRESS, C.MARKET_ADDRESS, cost, "USDG", el);
        msg(el, `Confirm buying ${hrs(amount)} h for ${usd(cost)} in your wallet…`);
        await (await mk.buy(id, amount, cost)).wait();
        msg(el, `Bought ${hrs(amount)} h for ${usd(cost)}. They're in your wallet.`, "ok");
      }
      await refresh();
    } catch (e) { msg(el, errText(e), "err"); b.disabled = false; }
  });

  document.addEventListener("hg:wallet", () => {
    if (!window.ethereum) return;
    window.ethereum.request({ method: "eth_accounts" }).then((a) => { if (a && a[0] && a[0] !== me) { me = a[0]; refresh(); } }).catch(() => {});
  });

  (async () => {
    try {
      if (window.ethereum) { const a = await window.ethereum.request({ method: "eth_accounts" }).catch(() => []); me = (a && a[0]) || null; }
      await refresh();
      const fee = feeBps;
      $("#mk-foot").textContent = `"vs mint" compares a listing with today's price for new hours of the same series.` +
        (fee ? ` Market fee: ${fee / 100}% of each trade, paid by the seller.` : " No market fee.");
    } catch (e) { $("#mk-rows").innerHTML = `<tr><td colspan="6">Couldn't load the market: ${esc(errText(e))}</td></tr>`; }
    setInterval(refresh, 30000);
  })();
})();
