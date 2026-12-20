/* Agent playground on /agents: runs the MCP server's two read-only tools in the browser.
   Same output shape as hourglass_catalog and hourglass_quote in agent/mcp.js, from live chain data. */
(() => {
  const C = window.HOURGLASS_CONFIG || {};
  const box = document.getElementById("playground");
  if (!box) return;
  const NET = C.NETWORK || "mainnet";
  const GPUS = [{ key: "rtx4090", name: "RTX 4090" }, { key: "a100", name: "A100 80GB" }, { key: "h100", name: "H100" },
    { key: "h200", name: "H200" }, { key: "b200", name: "B200" }];
  const $ = (s) => box.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // JSON with keys and strings coloured like the code blocks on this page
  const pretty = (v) => esc(JSON.stringify(v, null, 2))
    .replace(/^(\s*)(&quot;[^&]+&quot;):/gm, '$1<span class="k">$2</span>:')
    .replace(/: (&quot;.*?&quot;)(,?)$/gm, ': <span class="s">$1</span>$2');

  box.innerHTML = `
    <div class="tabs" id="pg-tabs"><button data-t="quote" class="on">hourglass_quote</button><button data-t="catalog">hourglass_catalog</button></div>
    <div id="pg-quote" class="pg-form">
      <div class="field"><label class="muted" for="pg-gpu">GPU</label><select id="pg-gpu">${GPUS.map((g) => `<option value="${g.key}"${g.key === "h100" ? " selected" : ""}>${g.name}</option>`).join("")}</select></div>
      <div class="field"><label class="muted">Days</label><div class="seg" id="pg-days"><button data-d="" class="on">Soonest</button><button data-d="30">30</button><button data-d="90">90</button><button data-d="180">180</button></div></div>
      <div class="field"><label class="muted" for="pg-hours">Hours</label><input id="pg-hours" type="number" min="1" step="1" value="10" inputmode="numeric"></div>
    </div>
    <p id="pg-cat-note" class="muted" hidden>Lists every series on ${esc(NET)}: GPU, days, today's price per hour, hours left and whether it's open.</p>
    <button class="btn primary" id="pg-run">Run tool</button>
    <div class="pg-out">
      <div class="pg-label muted">Agent calls</div><pre class="code" id="pg-call"></pre>
      <div class="pg-label muted">Tool returns <span id="pg-when"></span></div><pre class="code" id="pg-result" style="max-height:420px;overflow:auto">Press “Run tool”.</pre>
    </div>
    <p class="note">Live ${esc(NET)} data, read-only. This is what the MCP server answers when it has no wallet key, so <code>budgetLeftUsdg</code> is 0. Nothing can be bought from here.</p>`;

  let tool = "quote", days = "";
  const args = () => {
    if (tool === "catalog") return {};
    const a = { gpu: $("#pg-gpu").value, hours: Number($("#pg-hours").value) };
    if (days) a.days = Number(days);
    return a;
  };
  const showCall = () => { $("#pg-call").innerHTML = pretty({ tool: "hourglass_" + tool, arguments: args() }); };

  $("#pg-tabs").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    tool = b.dataset.t;
    box.querySelectorAll("#pg-tabs button").forEach((x) => x.classList.toggle("on", x === b));
    $("#pg-quote").hidden = tool !== "quote"; $("#pg-cat-note").hidden = tool !== "catalog";
    $("#pg-result").textContent = "Press “Run tool”."; $("#pg-when").textContent = "";
    showCall();
  };
  $("#pg-days").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    days = b.dataset.d;
    box.querySelectorAll("#pg-days button").forEach((x) => x.classList.toggle("on", x === b));
    showCall();
  };
  $("#pg-gpu").onchange = showCall; $("#pg-hours").oninput = showCall;

  // Same fields and order as the SDK's catalog(), minus what the MCP tool strips (quoteRaw, token, v2).
  async function catalog() {
    const r = await fetch(`/api/series?net=${encodeURIComponent(NET)}`);
    const j = await r.json();
    if (!r.ok || !Array.isArray(j.series)) throw new Error(j.error || `HTTP ${r.status}`);
    const now = Math.floor(Date.now() / 1000);
    return j.series.map((s) => {
      const g = GPUS[s.gpu] || {}, expiry = Math.floor(s.expiry / 1000);
      return { seriesId: s.id, symbol: s.symbol, gpu: g.key, gpuName: g.name,
        days: Number((String(s.symbol).match(/-(\d+)$/) || [])[1]) || null, expiry, expiresInDays: Math.max(0, Math.round((expiry - now) / 86400)),
        pricePerHourUsdg: s.quote != null ? s.quote : null, hoursLeft: Math.max(0, s.cap - s.sold), open: !!s.active && expiry > now };
    });
  }
  // Same rules as the SDK's quote(): soonest open series for that GPU (and days, if given), whole hours only.
  async function quote(a) {
    if (!Number.isInteger(a.hours) || a.hours < 1) throw new Error("hours must be a whole number, 1 or more.");
    const open = (await catalog()).filter((s) => s.gpu === a.gpu && s.open && (a.days == null || s.days === a.days));
    if (!open.length) throw new Error(`No open ${a.gpu} series${a.days ? ` for ${a.days} days` : ""}.`);
    const s = open.sort((x, y) => x.expiry - y.expiry)[0];
    if (s.pricePerHourUsdg == null) throw new Error(`No price for ${s.symbol} right now (the price feed may be stale).`);
    const raw = Math.round(s.pricePerHourUsdg * 1e6);
    return { seriesId: s.seriesId, symbol: s.symbol, gpu: s.gpuName, days: s.days, hours: a.hours,
      pricePerHourUsdg: s.pricePerHourUsdg, totalUsdg: (raw * a.hours) / 1e6, hoursLeft: s.hoursLeft, budgetLeftUsdg: 0 };
  }

  $("#pg-run").onclick = async () => {
    const btn = $("#pg-run"), out = $("#pg-result");
    showCall(); btn.disabled = true; out.textContent = "Reading the chain…"; $("#pg-when").textContent = "";
    try {
      const res = tool === "catalog" ? await catalog() : await quote(args());
      out.innerHTML = pretty(res);
      $("#pg-when").textContent = "· live at " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      out.innerHTML = pretty({ error: (e && e.message) || "Couldn't reach the chain. Try again." });
    } finally { btn.disabled = false; }
  };
  showCall();
  $("#pg-run").click(); // show a live quote straight away
})();
