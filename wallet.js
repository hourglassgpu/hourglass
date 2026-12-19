/* Hourglass wallet fallback for browsers without a wallet extension (mostly phones).
   If a wallet is injected (MetaMask extension, or a wallet app's own browser) this file does nothing.
   Otherwise it puts a small EIP-1193 provider on window.ethereum, so the rest of the site works unchanged.
   Pressing Connect opens a sheet that offers:
     - "Open in <wallet>" links (phones): reopen this page inside MetaMask, Trust or Coinbase Wallet;
     - WalletConnect (any device): QR code or wallet list, once WC_PROJECT_ID is set in config.js.
   Loaded by config.js before app.js. */
(function () {
  if (window.ethereum) return;
  var C = window.HOURGLASS_CONFIG || {};
  var PID = (C.WC_PROJECT_ID || "").trim();
  var RPC = { 4663: "https://rpc.mainnet.chain.robinhood.com", 46630: "https://rpc.testnet.chain.robinhood.com" };
  // One self-contained file from jsDelivr first (fewest moving parts); the esm.sh module build as a fallback.
  var WC_UMD = "https://cdn.jsdelivr.net/npm/@walletconnect/ethereum-provider@2.21.1/dist/index.umd.js";
  var WC_ESM = "https://esm.sh/@walletconnect/ethereum-provider@2.21.1?bundle";
  var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  var listeners = {}, wc = null, loading = null;

  function err(code, message) { var e = new Error(message); e.code = code; return e; }
  function emit(ev, arg) { (listeners[ev] || []).forEach(function (fn) { try { fn(arg); } catch (e) { /* ignore */ } }); }

  // A WalletConnect session saved by an earlier visit.
  function hasSession() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i) || "";
        if (/^wc@2:client:.*\/\/session$/.test(k)) { var v = localStorage.getItem(k); if (v && v !== "[]") return true; }
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function umdGlobal() {
    var g = window["@walletconnect/ethereum-provider"] || window.EthereumProvider;
    return g && (g.EthereumProvider || (g.default && g.default.init ? g.default : null) || (g.init ? g : null));
  }
  function loadLib() {
    if (umdGlobal()) return Promise.resolve(umdGlobal());
    return new Promise(function (resolve, reject) {
      var before = {}; Object.keys(window).forEach(function (k) { before[k] = 1; });
      var sc = document.createElement("script");
      sc.src = WC_UMD; sc.async = true; sc.crossOrigin = "anonymous";
      sc.onload = function () {
        var EP = umdGlobal();
        // The UMD's global name isn't documented: look at whatever the script added.
        if (!EP) Object.keys(window).forEach(function (k) {
          var g = !before[k] && window[k];
          if (!EP && g && (g.EthereumProvider || (g.default && g.default.init))) EP = g.EthereumProvider || g.default;
        });
        EP ? resolve(EP) : reject(new Error("WalletConnect library didn't load"));
      };
      sc.onerror = function () { reject(new Error("Couldn't download WalletConnect")); };
      document.head.appendChild(sc);
    }).catch(function () {
      return import(WC_ESM).then(function (m) { return m.EthereumProvider; });
    });
  }

  function loadWC() {
    if (wc) return Promise.resolve(wc);
    if (!PID) return Promise.reject(err(4100, "WalletConnect isn't set up yet."));
    if (loading) return loading;
    var other = C.CHAIN_ID === 4663 ? 46630 : 4663;
    var rpcMap = {}; rpcMap[4663] = RPC[4663]; rpcMap[46630] = RPC[46630];
    loading = loadLib().then(function (EP) {
      return EP.init({
        projectId: PID,
        showQrModal: true,
        optionalChains: [C.CHAIN_ID, other],
        rpcMap: rpcMap,
        metadata: { name: "Hourglass", description: "Lock today's GPU price. Use the hours whenever.",
          url: location.origin, icons: [location.origin + "/logo.svg"] },
        qrModalOptions: { themeMode: document.documentElement.dataset.theme === "dark" ? "dark" : "light" },
      });
    }).then(function (p) {
      wc = p;
      ["accountsChanged", "chainChanged", "connect"].forEach(function (ev) { p.on(ev, function (x) { emit(ev, x); }); });
      p.on("disconnect", function () { emit("accountsChanged", []); });
      return p;
    }).catch(function (e) { loading = null; throw e; });
    return loading;
  }

  function rpc(method, params) {
    return fetch(C.RPC_URL, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: method, params: params || [] }) })
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.error) throw err(j.error.code, j.error.message); return j.result; });
  }

  // ─── Connect sheet ───
  function here() { return location.href; }
  function walletLinks() {
    var u = here(), hostPath = location.host + location.pathname + location.search;
    return [
      { name: "MetaMask", href: "https://metamask.app.link/dapp/" + hostPath },
      { name: "Trust Wallet", href: "https://link.trustwallet.com/open_url?coin_id=60&url=" + encodeURIComponent(u) },
      { name: "Coinbase Wallet", href: "https://go.cb-w.com/dapp?cb_url=" + encodeURIComponent(u) },
    ];
  }
  function sheet() {
    return new Promise(function (resolve, reject) {
      var old = document.getElementById("hg-wsheet"); if (old) old.remove();
      var wrap = document.createElement("div");
      wrap.id = "hg-wsheet";
      wrap.style.cssText = "position:fixed;inset:0;z-index:1000;display:flex;align-items:flex-end;justify-content:center;background:rgba(10,10,12,.45);padding:12px";
      var opts = "";
      if (PID) opts += '<button class="btn primary block" data-wc style="margin-bottom:10px">WalletConnect' + (mobile ? "" : " (scan with your phone)") + "</button>";
      if (mobile) {
        opts += '<p class="note" style="margin:6px 0 8px">Or open Hourglass inside your wallet app:</p>';
        walletLinks().forEach(function (w) { opts += '<a class="btn block" style="margin-bottom:8px" href="' + w.href + '">Open in ' + w.name + "</a>"; });
      }
      if (!PID && !mobile) opts += '<p class="note" style="margin:0 0 8px">No wallet found in this browser. Install MetaMask, Rabby or another EVM wallet, then reload.</p>';
      wrap.innerHTML = '<div class="card" style="width:100%;max-width:420px;padding:20px;border-radius:20px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><b style="font-size:17px">Connect a wallet</b>' +
        '<button class="btn small" data-close aria-label="Close" style="height:32px;padding:0 12px">Close</button></div>' + opts + "</div>";
      document.body.appendChild(wrap);
      var done = function (fn, v) { wrap.remove(); fn(v); };
      wrap.addEventListener("click", function (e) { if (e.target === wrap) done(reject, err(4001, "User rejected the request.")); });
      wrap.querySelector("[data-close]").onclick = function () { done(reject, err(4001, "User rejected the request.")); };
      var b = wrap.querySelector("[data-wc]");
      if (b) b.onclick = function () {
        b.disabled = true; b.textContent = "Opening WalletConnect…";
        var shown = false;
        loadWC().then(function (p) { wrap.style.display = "none"; shown = true; return p.connect().then(function () { return p.accounts; }); })
          .then(function (a) { wrap.remove(); emit("accountsChanged", a); resolve(a); })
          .catch(function (e) {
            var msg = (e && e.message) || String(e || "");
            if (shown && /reject|cancel|closed|abort|reset/i.test(msg)) { wrap.remove(); return reject(err(4001, "User rejected the request.")); }
            // Keep the sheet open and say what went wrong, so other options can still be used.
            wrap.style.display = "flex"; b.disabled = false; b.textContent = "Try WalletConnect again";
            var note = wrap.querySelector("[data-err]") || document.createElement("p");
            note.setAttribute("data-err", ""); note.className = "note"; note.style.cssText = "margin:0 0 10px;color:var(--bad,#c0392b)";
            note.textContent = "WalletConnect couldn't start: " + msg.slice(0, 200);
            b.after(note);
            if (window.console) console.error("WalletConnect", e);
          });
      };
    });
  }

  var READS = /^(eth_call|eth_getTransactionReceipt|eth_getBalance|eth_blockNumber|eth_getTransactionCount|eth_gasPrice|eth_estimateGas|eth_getCode|eth_getLogs|eth_getBlockByNumber)$/;

  window.ethereum = {
    isHourglassFallback: true,
    request: function (args) {
      var method = args && args.method, params = (args && args.params) || [];
      if (wc && wc.session) return wc.request({ method: method, params: params });
      if (method === "eth_accounts") return hasSession() && PID ? loadWC().then(function (p) { return p.accounts || []; }).catch(function () { return []; }) : Promise.resolve([]);
      if (method === "eth_requestAccounts") {
        if (hasSession() && PID) return loadWC().then(function (p) { return p.session ? p.accounts : sheet(); });
        return sheet();
      }
      if (method === "eth_chainId") return Promise.resolve(C.CHAIN_HEX);
      if (READS.test(method)) return rpc(method, params);
      return Promise.reject(err(4100, "Connect a wallet first."));
    },
    on: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return this; },
    removeListener: function (ev, fn) { listeners[ev] = (listeners[ev] || []).filter(function (f) { return f !== fn; }); return this; },
    disconnect: function () { return wc ? wc.disconnect().then(function () { emit("accountsChanged", []); }) : Promise.resolve(); },
  };
})();
