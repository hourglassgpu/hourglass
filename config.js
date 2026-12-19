// ─── Hourglass site config ───
// Two networks. Visitors land on mainnet once its contract is set; ?net=testnet switches (and is remembered).
// While a network's HOURGLASS_ADDRESS is empty, the site runs in demo mode on it.
(function () {
  var NETS = {
    mainnet: {
      CHAIN_ID: 4663,
      CHAIN_HEX: "0x1237",
      CHAIN_NAME: "Robinhood Chain",
      RPC_URL: "https://rpc.mainnet.chain.robinhood.com",
      EXPLORER: "https://robinhoodchain.blockscout.com",
      USDG_ADDRESS: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
      HOURGLASS_ADDRESS: "0x9486A0d8cae28105d0E115Ec659DBA7152A69282", // v3, deployed 2026-12-19 (v2 0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E still runs for its hours; v1 was 0x156B20f50051f0D49B53F20F1722A65bcAc92840)
      HOURGLASS_VERSION: 3,    // 3 and up sells H200 and B200 too
      MARKUP_BPS: 500,         // set with setFees on 2026-12-16; must match the contract
      EXPIRY_FEE_BPS: 500,
      MARKET_ADDRESS: "0x9F2816272ce0c7EaB20a6C6121CF61fF7C6B1631", // HourMarket for v3, deployed 2026-12-19 (the v2 market 0xAd488e6A54c96c27EB1570B10480B2f0117B09a8 stays with v2)
    },
    testnet: {
      CHAIN_ID: 46630,
      CHAIN_HEX: "0xb626",
      CHAIN_NAME: "Robinhood Chain Testnet",
      RPC_URL: "https://rpc.testnet.chain.robinhood.com",
      EXPLORER: "https://explorer.testnet.chain.robinhood.com",
      USDG_ADDRESS: "0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E",      // test USDG (MockUSDG) for v3; v1 used 0xc492908b855e6CcAC633F5eb6C9eAa04BD7e810e
      HOURGLASS_ADDRESS: "0x8ce39Aa5be873574aceD63Ca3Bf7E01597A890A8", // v3, deployed 2026-12-19 (v1 0x4C2A8c4284959dF38FB46aA58C6510231a1a37dD still runs for its hours)
      HOURGLASS_VERSION: 3,
      MARKUP_BPS: 500,         // set with setFees on 2026-12-16
      EXPIRY_FEE_BPS: 500,
      MARKET_ADDRESS: "0x1C14724F306721b23378126750eD5d08E2C490c1", // HourMarket for v3, deployed 2026-12-19 (the v1 market 0xBA327C9c80B1AADF2b63478FBCD6B831A593d3aF stays with v1)
    },
  };

  // Until the mainnet contract exists, everyone lands on testnet. ?net=mainnet still previews mainnet
  // (demo mode) for that page only. Once HOURGLASS_ADDRESS is set for mainnet, mainnet becomes the
  // default again and a visitor's ?net= choice is remembered.
  var mainnetLive = /^0x[0-9a-fA-F]{40}$/.test(NETS.mainnet.HOURGLASS_ADDRESS);
  var net = mainnetLive ? "mainnet" : "testnet";
  try {
    var q = new URLSearchParams(location.search).get("net");
    if (q === "testnet" || q === "mainnet") localStorage.setItem("hg_net", q);
    var s = localStorage.getItem("hg_net");
    if (mainnetLive) { if (s === "testnet") net = "testnet"; }
    else if (q === "mainnet") net = "mainnet";
  } catch (e) {
    if (/[?&]net=testnet/.test(location.search)) net = "testnet";
    if (!mainnetLive && /[?&]net=mainnet/.test(location.search)) net = "mainnet";
  }

  var common = {
    NETWORK: net,
    HRGL_ADDRESS: "0x4E25fc4cA42F79D59C5076D5c944eF69A111F086", // $HRGL token (Robinhood Chain mainnet), added 2026-12-18
    X_URL: "https://x.com/hourglass_gpu",
    TELEGRAM_URL: "https://t.me/hourglassportal",
    GITHUB_URL: "https://github.com/hourglassgpu/hourglass",
    WC_PROJECT_ID: "7f026b6a6d43d8411c30cc1043794ba6", // WalletConnect (Reown) project ID: public, from cloud.reown.com. Empty = phones get "Open in wallet" links only
    // Expiry lengths sold, with their forward premium
    TERMS: [
      { days: 30, premiumBps: 200 },
      { days: 90, premiumBps: 600 },
      { days: 180, premiumBps: 1200 },
    ],
    DEMO_LAUNCH: "2026-12-16",
  };
  var cfg = {};
  for (var k in common) cfg[k] = common[k];
  for (var k2 in NETS[net]) cfg[k2] = NETS[net][k2];
  window.HOURGLASS_CONFIG = cfg;

  // No wallet in this browser (usually a phone): load the fallback that offers WalletConnect and
  // "Open in wallet app" links. It must run before app.js, so it's written in synchronously.
  if (!window.ethereum) document.write('<script src="/wallet.js"><\/script>');

  // X, Telegram and GitHub: icon buttons in the header, links in the phone menu, pill links in the footer
  document.addEventListener("DOMContentLoaded", function () {
    var X = cfg.X_URL, TG = cfg.TELEGRAM_URL, GH = cfg.GITHUB_URL;
    if (!X && !TG && !GH) return;
    var ix = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.9 2H22l-6.8 7.8L23 22h-6.2l-4.8-6.3L6.4 22H3.3l7.3-8.3L1 2h6.3l4.4 5.8L18.9 2zm-1.1 18h1.7L6.3 3.9H4.5L17.8 20z"/></svg>';
    var it = '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.4-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.2 13.1 1.4 11.6c-1-.3-1.1-1 .2-1.5L20.6 2.8c.9-.3 1.6.2 1.3 1.5z"/></svg>';
    var ig = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2c-3.2.7-3.870-1.37-3.87-1.37-.52-1.33-1.28-1.690-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.280-5.24-5.69 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.170-1.18 3.17-1.18.62 1.59.23 2.76.11 3.050.74.81 1.18 1.83 1.18 3.09 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>';
    var links = [];
    if (X) links.push([X, ix, "X", "@hourglass_gpu"]);
    if (TG) links.push([TG, it, "Telegram", "Telegram"]);
    if (GH) links.push([GH, ig, "GitHub", "GitHub"]);
    var st = document.createElement("style");
    st.textContent = "a.icon-btn.social-ic{text-decoration:none}.nav a.nav-social{display:none}" +
      "footer .links.soc-row{gap:8px;margin:4px 0 14px}footer .cols .links a.soc{display:inline-flex;align-items:center;gap:7px;text-decoration:none;color:var(--text);font-weight:600;font-size:14px;padding:7px 12px;border:1px solid var(--line);border-radius:999px;background:var(--card)}" +
      "footer .cols .links a.soc:hover{border-color:#e9a04a}" +
      "@media (max-width:1180px){.top-actions .social-ic{display:none}}@media (max-width:900px){.nav a.nav-social{display:block}}";
    document.head.appendChild(st);
    var act = document.querySelector("header.top .top-actions");
    var nav = document.getElementById("nav");
    links.forEach(function (l) {
      var a = document.createElement("a");
      a.className = "icon-btn social-ic"; a.href = l[0]; a.target = "_blank"; a.rel = "noopener";
      a.setAttribute("aria-label", "Hourglass on " + l[2]); a.title = l[2]; a.innerHTML = l[1];
      if (act) act.insertBefore(a, act.firstChild && act.querySelector("#theme-btn"));
      if (nav) {
        var n = document.createElement("a");
        n.className = "nav-social"; n.href = l[0]; n.target = "_blank"; n.rel = "noopener"; n.textContent = l[2];
        nav.appendChild(n);
      }
    });
    // $HRGL token page: in the nav in place of Stake, and first in the footer's Project column
    // (the nav's Stake link becomes $HRGL: the token page links on to the staking plan)
    var st2 = nav && nav.querySelector('a[href="/stake"]');
    if (st2) {
      st2.href = "/token"; st2.textContent = "$HRGL";
      st2.className = (document.body.dataset.page === "token" || document.body.dataset.page === "stake") ? "on" : "";
    }
    var proj = Array.prototype.filter.call(document.querySelectorAll("footer .cols h4"), function (h) { return h.textContent === "Project"; })[0];
    if (proj && !proj.parentNode.querySelector('a[href="/token"]')) {
      var tf = document.createElement("a"); tf.href = "/token"; tf.textContent = "$HRGL token";
      proj.parentNode.insertBefore(tf, proj.nextSibling);
    }
    var row = document.querySelector("footer .links");
    if (row) {
      row.className = "links soc-row";
      row.innerHTML = links.map(function (l) {
        return '<a class="soc" href="' + l[0] + '" target="_blank" rel="noopener">' + l[1] + "<span>" + l[3] + "</span></a>";
      }).join("");
    }
  });

  // Mainnet notice if GPU sessions can't start (bot lacks its roles, or MAINNET_SESSIONS is "off").
  // Nothing shows while /api/gpu reports mainnet sessions as live.
  if (net === "mainnet" && mainnetLive) {
    var liveKnown = null;
    try { var c = JSON.parse(sessionStorage.getItem("hg_mlive") || "null"); if (c && Date.now() - c.t < 6e5) liveKnown = c.live; } catch (e) { /* ignore */ }
    document.addEventListener("DOMContentLoaded", function () {
      var header = document.querySelector("header.top");
      if (!header || liveKnown === true) return;
      // Shown only once the status check says sessions are down, so a live site never flashes it.
      var show = function () {
        var bar = document.createElement("div");
        bar.className = "demo-bar";
        bar.innerHTML = '<div class="wrap"><span class="pill demo"><span class="dot"></span>Sessions paused</span>' +
          "<span>New GPU sessions are paused right now. Your hours are safe in your wallet and still tradable. Unused hours swap back to USDG after expiry at that day's market price minus 5%, capped at what was paid before markup.</span>" +
          '<a href="?net=testnet" style="font-weight:600">Try it free on testnet</a></div>';
        header.after(bar);
      };
      if (liveKnown === false) return show();
      fetch("/api/gpu?action=status&net=mainnet").then(function (r) { return r.json(); }).then(function (g) {
        var live = !!(g && g.live);
        try { sessionStorage.setItem("hg_mlive", JSON.stringify({ t: Date.now(), live: live })); } catch (e) { /* ignore */ }
        if (!live) show();
      }).catch(function () {});
    });
  }

  // Testnet banner, added under the header once the page has built it
  if (net === "testnet") {
    document.addEventListener("DOMContentLoaded", function () {
      var header = document.querySelector("header.top");
      if (!header) return;
      var bar = document.createElement("div");
      bar.className = "demo-bar";
      bar.innerHTML = '<div class="wrap"><span class="pill demo"><span class="dot"></span>Testnet</span>' +
        "<span>You're on Robinhood Chain Testnet. Purchases use test USDG and nothing here is real money. Real RTX 4090 sessions on testnet; H200 and B200 run on mainnet.</span>" +
        (mainnetLive ? '<a href="?net=mainnet" style="font-weight:600">Switch to mainnet</a>' : "") + "</div>";
      header.after(bar);
    });
  }
})();
