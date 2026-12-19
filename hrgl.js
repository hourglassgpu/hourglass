// $HRGL token page: live supply, burn and holder figures from /api/token, plus "add to wallet".
(function () {
  var C = window.HOURGLASS_CONFIG || {};
  var $ = function (s) { return document.querySelector(s); };
  var fmt = function (n) {
    if (n == null || !isFinite(n)) return "\u2014";
    if (n >= 1e9) return (n / 1e9).toFixed(n % 1e9 ? 2 : 0).replace(/\.?0+$/, "") + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return String(Math.round(n));
  };
  var full = function (n) { return Math.round(n).toLocaleString("en-US"); };

  var CA = C.HRGL_ADDRESS || "0x4E25fc4cA42F79D59C5076D5c944eF69A111F086";
  var box = $("#ca-box");
  if (box) {
    box.innerHTML = '<div class="ca"><span>' + CA + '</span><button class="btn small">Copy</button></div>';
    var cb = box.querySelector("button");
    cb.onclick = function () {
      var done = function () { cb.textContent = "Copied"; setTimeout(function () { cb.textContent = "Copy"; }, 1500); };
      if (navigator.clipboard) navigator.clipboard.writeText(CA).then(done, done); else done();
    };
  }

  fetch("/api/token").then(function (r) { return r.json(); }).then(function (t) {
    if (!t || t.error) throw new Error((t && t.error) || "unavailable");
    $("#tk-supply").textContent = fmt(t.totalSupply);
    $("#tk-supply").title = full(t.totalSupply) + " HRGL";
    $("#tk-burned").textContent = fmt(t.burned);
    $("#tk-burned").title = full(t.burned) + " HRGL";
    $("#tk-burned-l").textContent = "Burned (" + (t.burnedPct * 100).toFixed(2) + "% of supply)";
    $("#tk-circ").textContent = fmt(t.circulating);
    $("#tk-circ").title = full(t.circulating) + " HRGL";
    $("#tk-holders").textContent = t.holders != null ? t.holders.toLocaleString("en-US") : "\u2014";
    if (t.holders == null) {
      // the server couldn't reach the explorer: ask it from the browser instead
      fetch("https://robinhoodchain.blockscout.com/api/v2/tokens/" + CA).then(function (r) { return r.json(); }).then(function (j) {
        var n = parseInt(j && j.holders_count, 10);
        if (isFinite(n)) $("#tk-holders").textContent = n.toLocaleString("en-US");
      }).catch(function () {});
    }
    if (t.links) { $("#tk-link").href = t.links.token; $("#tk-holders-link").href = t.links.holders; $("#tk-burn-link").href = t.links.burn; }
    var d = new Date(t.updatedAt);
    $("#tk-note").textContent = "Supply and burned from the token contract, holders from Blockscout. Updated " +
      d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + ", refreshed every few minutes.";
  }).catch(function () {
    $("#tk-note").textContent = "Couldn't load live figures right now. The explorer links below always show the current numbers.";
  });

  var btn = $("#tk-add"), msg = $("#tk-add-msg");
  if (btn) btn.onclick = async function () {
    var eth = window.ethereum;
    if (!eth) { msg.textContent = "No browser wallet found. In your wallet app, add a custom token on Robinhood Chain with the contract address above."; return; }
    try {
      try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x1237" }] }); } catch (e) { /* wallet may not know the chain yet; watchAsset still works on many wallets */ }
      var ok = await eth.request({ method: "wallet_watchAsset", params: { type: "ERC20", options: {
        address: CA, symbol: "HRGL", decimals: 18,
        image: location.origin + "/logo.svg" } } });
      msg.textContent = ok ? "$HRGL added to your wallet." : "Not added. You can try again any time.";
    } catch (e) {
      msg.textContent = (e && e.message) ? e.message : "Your wallet didn't add the token.";
    }
  };
})();
