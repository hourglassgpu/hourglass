/* Deploys HourMarket from the connected wallet: compile in a worker with solc 0.8.24, then send the deploy transaction. */
(() => {
  const C = window.HOURGLASS_CONFIG, E = window.ethers;
  const $ = (s) => document.querySelector(s);
  const SOLC = "https://binaries.soliditylang.org/bin/soljson-v0.8.24+commit.e11b9ed9.js";
  const msg = (t, k) => { const el = $("#dm-msg"); el.textContent = t; el.className = "msg show " + (k || ""); };
  $("#dm-net").textContent = `${C.CHAIN_NAME} (${C.CHAIN_ID})`;
  $("#dm-hg").textContent = C.HOURGLASS_ADDRESS || "none on this network";
  if (/^0x[0-9a-fA-F]{40}$/.test(C.MARKET_ADDRESS || "")) msg(`A market is already set for this network: ${C.MARKET_ADDRESS}. Deploying again makes a new, separate market.`);

  function compile() {
    return new Promise(async (resolve, reject) => {
      const src = await fetch("/contracts/HourMarket.sol", { cache: "no-store" }).then((r) => r.text());
      const input = { language: "Solidity", sources: { "HourMarket.sol": { content: src } },
        settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun", outputSelection: { "*": { HourMarket: ["abi", "evm.bytecode.object"] } } } };
      const w = new Worker("/deploy-worker.js");
      w.onmessage = (e) => {
        w.terminate();
        if (!e.data.ok) return reject(new Error(e.data.error));
        const o = JSON.parse(e.data.out), errs = (o.errors || []).filter((x) => x.severity === "error");
        if (errs.length) return reject(new Error(errs.map((x) => x.formattedMessage).join("\n")));
        const c = o.contracts["HourMarket.sol"].HourMarket;
        resolve({ abi: c.abi, bin: "0x" + c.evm.bytecode.object });
      };
      w.postMessage({ id: 1, url: SOLC, input });
    });
  }

  $("#dm-go").addEventListener("click", async () => {
    const btn = $("#dm-go");
    if (!/^0x[0-9a-fA-F]{40}$/.test(C.HOURGLASS_ADDRESS || "")) return msg("No Hourglass contract on this network.", "err");
    if (!window.ethereum) return msg("No wallet found. Open this page in a browser with MetaMask, Rabby or another EVM wallet.", "err");
    btn.disabled = true;
    try {
      const bp = new E.BrowserProvider(window.ethereum);
      const [me] = await bp.send("eth_requestAccounts", []);
      $("#dm-me").textContent = me.slice(0, 6) + "…" + me.slice(-4);
      if (Number((await bp.getNetwork()).chainId) !== C.CHAIN_ID) {
        try { await bp.send("wallet_switchEthereumChain", [{ chainId: C.CHAIN_HEX }]); }
        catch (e) {
          await bp.send("wallet_addEthereumChain", [{ chainId: C.CHAIN_HEX, chainName: C.CHAIN_NAME, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [C.RPC_URL], blockExplorerUrls: [C.EXPLORER] }]);
        }
      }
      msg("Compiling HourMarket.sol (about 20 seconds the first time)…");
      const art = await compile();
      const sg = await new E.BrowserProvider(window.ethereum).getSigner();
      msg("Confirm the deploy in your wallet…");
      const c = await new E.ContractFactory(art.abi, art.bin, sg).deploy(C.HOURGLASS_ADDRESS, me);
      msg("Waiting for the deploy to confirm…");
      await c.waitForDeployment();
      const addr = await c.getAddress();
      const usdg = await c.usdg();
      if (usdg.toLowerCase() !== String(C.USDG_ADDRESS).toLowerCase()) throw new Error(`Deployed at ${addr}, but it reads USDG ${usdg}, which doesn't match the site. Don't use it.`);
      $("#dm-addr").textContent = addr;
      $("#dm-out").hidden = false;
      $("#dm-copy").onclick = () => navigator.clipboard.writeText(addr).then(() => msg("Copied.", "ok"));
      msg("Market deployed and checked. Send the address to Claude.", "ok");
    } catch (e) {
      msg((e && (e.code === "ACTION_REJECTED" || /rejected|denied/i.test(e.message || ""))) ? "Cancelled in your wallet." : (e.shortMessage || e.message || String(e)), "err");
    }
    btn.disabled = false;
  });
})();
