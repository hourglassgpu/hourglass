/* HourMarket test suite. Compiles HourglassV2 + MockUSDG + HourMarket with solc 0.8.24 in a worker,
   runs them on an in-browser chain (ganache) and prints PASS/FAIL. Developer page, not linked. */
(async () => {
  const out = document.getElementById("out");
  const log = (t, cls) => { const d = document.createElement("div"); d.textContent = t; if (cls) d.className = cls; out.appendChild(d); };
  let passed = 0, failed = 0;
  const ok = (cond, name) => { if (cond) { passed++; log("PASS " + name, "ok"); } else { failed++; log("FAIL " + name, "bad"); } };
  const eq = (a, b, name) => ok(BigInt(a) === BigInt(b), `${name} (${a} == ${b})`);
  const errText = (e) => { try { return [e.reason, e.shortMessage, e.message, JSON.stringify(e, (k, v) => (typeof v === "bigint" ? v.toString() : v))].join(" | "); } catch (x) { return String(e && e.message); } };
  async function reverts(p, sub, name) {
    try { const tx = await p; if (tx && tx.wait) await tx.wait(); ok(false, name + " (expected revert: " + sub + ")"); }
    catch (e) { const t = errText(e); ok(t.includes(sub), name + (t.includes(sub) ? "" : " — got: " + t.slice(0, 300))); }
  }
  const SOLC = "https://binaries.soliditylang.org/bin/soljson-v0.8.24+commit.e11b9ed9.js";

  function compile(evmVersion) {
    return new Promise(async (resolve, reject) => {
      const [hg, mock, mk, v1] = await Promise.all(["/contracts/HourglassV2.sol", "/contracts/MockUSDG.sol", "/contracts/HourMarket.sol", "/contracts/HourglassV1.sol"]
        .map((u) => fetch(u, { cache: "no-store" }).then((r) => r.text())));
      const input = { language: "Solidity",
        sources: { "Hourglass.sol": { content: hg }, "MockUSDG.sol": { content: mock }, "HourMarket.sol": { content: mk }, "HourglassV1.sol": { content: v1 } },
        settings: { optimizer: { enabled: true, runs: 200 }, evmVersion,
          outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] } } } };
      const w = new Worker("/deploy-worker.js");
      w.onmessage = (e) => {
        w.terminate();
        if (!e.data.ok) return reject(new Error(e.data.error));
        const o = JSON.parse(e.data.out);
        const errs = (o.errors || []).filter((x) => x.severity === "error");
        (o.errors || []).filter((x) => x.severity !== "error").forEach((x) => log("compiler note: " + (x.formattedMessage || x.message).split("\n")[0]));
        if (errs.length) return reject(new Error(errs.map((x) => x.formattedMessage).join("\n")));
        resolve(o.contracts);
      };
      w.postMessage({ id: 1, url: SOLC, input });
    });
  }

  try {
    log("Compiling for cancun (production settings)…");
    const prod = await compile("cancun");
    const size = prod["HourMarket.sol"].HourMarket.evm.deployedBytecode.object.length / 2;
    ok(size > 0 && size <= 24576, `HourMarket deployed size ${size} bytes fits the 24,576 limit`);
    log("Compiling for shanghai (test chain)…");
    const C = await compile("shanghai");
    const art = (f, n) => ({ abi: C[f][n].abi, bin: "0x" + C[f][n].evm.bytecode.object });
    const HG = art("Hourglass.sol", "Hourglass"), TOK = art("Hourglass.sol", "HourToken"), USD = art("MockUSDG.sol", "MockUSDG"), MK = art("HourMarket.sol", "HourMarket");
    const HG1 = art("HourglassV1.sol", "Hourglass");

    const gp = Ganache.provider({ chain: { hardfork: "shanghai" }, wallet: { totalAccounts: 8, defaultBalance: 1000 }, logging: { quiet: true } });
    const provider = new ethers.BrowserProvider(gp);
    const acct = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((i) => provider.getSigner(i)));
    const [owner, keeper, operator, alice, bob, carol, stranger, treasury] = acct;
    const A = await Promise.all(acct.map((s) => s.getAddress()));
    const now = window.__now ? () => window.__now(gp) : async () => Number((await provider.getBlock("latest")).timestamp);
    const warp = window.__warp ? (s) => window.__warp(gp, s, log) : async (s) => {
      await gp.request({ method: "evm_increaseTime", params: [s] });
      await gp.request({ method: "evm_mine", params: [] });
    };
    const W = async (p) => (await p).wait();
    const usd = (x) => BigInt(Math.round(x * 1e6));
    const H = (x) => BigInt(Math.round(x * 100)) * 10n ** 16n;   // hours with 2 decimals → 18-decimal units

    // ── Hourglass setup ──
    const usdc = await (await new ethers.ContractFactory(USD.abi, USD.bin, owner).deploy()).waitForDeployment();
    const USDA = await usdc.getAddress();
    const hg = await (await new ethers.ContractFactory(HG.abi, HG.bin, owner).deploy(USDA, A[1], A[2])).waitForDeployment();
    const HGA = await hg.getAddress();
    for (const s of [alice, bob, carol, stranger]) { await W(usdc.connect(s).mint(await s.getAddress(), usd(1e6))); await W(usdc.connect(s).approve(HGA, ethers.MaxUint256)); }
    await W(hg.postPrice(0, usd(0.60)));
    await W(hg.postPrice(1, usd(1.50)));
    const t0 = await now();
    await W(hg.createSeries(0, 300, t0 + 30 * 86400, 500, "Hourglass RTX4090 30d", "hRTX4090-30"));   // id 0
    await W(hg.createSeries(1, 600, t0 + 2 * 86400, 500, "Hourglass A100 2d", "hA100-2"));            // id 1, expires soon
    await W(hg.connect(alice)["mint(uint256,uint256)"](0, 10));
    await W(hg.connect(alice)["mint(uint256,uint256)"](1, 4));
    await W(hg.connect(carol)["mint(uint256,uint256)"](0, 3));
    const tok0 = new ethers.Contract((await hg.series(0)).token, TOK.abi, provider);
    const tok1 = new ethers.Contract((await hg.series(1)).token, TOK.abi, provider);
    eq(await tok0.balanceOf(A[3]), H(10), "alice holds 10 h of series 0");

    // ── Market deploy ──
    log("— deploy");
    await reverts(new ethers.ContractFactory(MK.abi, MK.bin, owner).deploy(HGA, ethers.ZeroAddress), "zero address", "constructor rejects a zero fee address");
    const mk = await (await new ethers.ContractFactory(MK.abi, MK.bin, owner).deploy(HGA, A[7])).waitForDeployment();
    const MKA = await mk.getAddress();
    ok((await mk.usdg()) === USDA, "market reads USDG from Hourglass");
    eq(await mk.feeBps(), 0, "fee starts at 0");
    ok((await mk.owner()) === A[0], "deployer is owner");
    const M = (s) => mk.connect(s);
    for (const s of [alice, bob, carol, stranger]) await W(usdc.connect(s).approve(MKA, ethers.MaxUint256));

    // Escrow invariant: the market holds exactly the hours in open listings, per token.
    async function escrowOk(tag) {
      const n = Number(await mk.listingCount());
      const sums = {};
      for (let i = 0; i < n; i++) { const l = await mk.listings(i); if (l.open) sums[l.token] = (sums[l.token] || 0n) + l.amount; }
      for (const t of [tok0, tok1]) {
        const a = await t.getAddress(), bal = await t.balanceOf(MKA), want = sums[a] || 0n;
        if (bal !== want) { log(`  escrow broke at ${tag}: ${a} holds ${bal}, open listings ${want}`, "bad"); return false; }
      }
      if ((await usdc.balanceOf(MKA)) !== 0n) { log(`  market kept USDG at ${tag}`, "bad"); return false; }
      return true;
    }

    // ── Listing ──
    log("— listing");
    await reverts(M(alice).list(0, H(4), usd(0.70)), "transfer in failed", "list without approval is refused");
    await W(tok0.connect(alice).approve(MKA, ethers.MaxUint256));
    await W(tok1.connect(alice).approve(MKA, ethers.MaxUint256));
    await W(tok0.connect(carol).approve(MKA, ethers.MaxUint256));
    await reverts(M(alice).list(9, H(1), usd(0.7)), "unknown series", "unknown series refused");
    await reverts(M(alice).list(0, H(0.001), usd(0.7)), "amount too small", "under 0.01 h refused");
    await reverts(M(alice).list(0, H(1), 0), "zero price", "zero price refused");
    await reverts(M(alice).list(0, H(1), 10n ** 12n + 1n), "price too high", "absurd price refused");
    await reverts(M(alice).list(0, H(11), usd(0.7)), "transfer in failed", "can't list more than you hold");
    await W(M(alice).list(0, H(4), usd(0.70)));   // listing 0
    eq(await mk.listingCount(), 1, "listing 0 created");
    eq(await tok0.balanceOf(A[3]), H(6), "alice's 4 h moved out of her wallet");
    eq(await tok0.balanceOf(MKA), H(4), "market escrows 4 h");
    const l0 = await mk.listings(0);
    ok(l0.seller === A[3] && l0.open && l0.amount === H(4) && l0.price === usd(0.70), "listing stores seller, amount, price");
    ok(await escrowOk("list"), "escrow matches open listings");

    // ── Buying ──
    log("— buying");
    eq(await mk.costOf(H(1.5), usd(0.70)), usd(1.05), "cost of 1.5 h at $0.70 is $1.05");
    eq(await mk.costOf(1, usd(0.70)), 1, "cost rounds up, never to zero");
    const aliceUsd0 = await usdc.balanceOf(A[3]);
    await reverts(M(bob).buy(0, H(1.5), usd(1.05) - 1n), "price above max cost", "maxCost one unit short is refused");
    await reverts(M(bob).buy(0, H(5), usd(10)), "bad amount", "can't buy more than listed");
    await reverts(M(bob).buy(0, 0, usd(10)), "bad amount", "can't buy zero");
    await reverts(M(bob).buy(0, H(4) - 10n ** 15n, usd(10)), "leaves dust", "can't leave under 0.01 h behind");
    await reverts(M(bob).buy(7, H(1), usd(10)), "unknown listing", "unknown listing refused");
    await W(M(bob).buy(0, H(1.5), usd(1.05)));
    eq(await tok0.balanceOf(A[4]), H(1.5), "bob received 1.5 h");
    eq((await usdc.balanceOf(A[3])) - aliceUsd0, usd(1.05), "alice received $1.05");
    eq((await mk.listings(0)).amount, H(2.5), "2.5 h left on listing 0");
    ok((await mk.listings(0)).open, "listing stays open after a partial buy");
    ok(await escrowOk("partial buy"), "escrow matches after partial buy");

    // ── Fees ──
    log("— fees");
    await reverts(M(stranger).setFee(100, A[7]), "only owner", "stranger can't set the fee");
    await reverts(M(owner).setFee(301, A[7]), "fee too high", "fee over 3% refused");
    await reverts(M(owner).setFee(100, ethers.ZeroAddress), "zero address", "zero fee address refused");
    await W(M(owner).setFee(100, A[7]));
    const a1 = await usdc.balanceOf(A[3]), t1 = await usdc.balanceOf(A[7]);
    await W(M(bob).buy(0, H(1), usd(0.70)));
    eq((await usdc.balanceOf(A[7])) - t1, usd(0.007), "1% fee went to the fee address");
    eq((await usdc.balanceOf(A[3])) - a1, usd(0.693), "seller got the rest");
    ok(await escrowOk("fee buy"), "escrow matches after a fee buy");

    // ── Reprice ──
    log("— reprice");
    await reverts(M(stranger).reprice(0, usd(0.5)), "not seller", "stranger can't reprice");
    await reverts(M(alice).reprice(0, 0), "bad price", "zero reprice refused");
    await W(M(alice).reprice(0, usd(0.65)));
    eq((await mk.listings(0)).price, usd(0.65), "alice repriced to $0.65");
    await reverts(M(bob).buy(0, H(1), usd(0.65) - 1n), "price above max cost", "buyer protected by maxCost after reprice");

    // ── Full fill ──
    log("— full fill");
    await W(M(bob).buy(0, H(1.5), usd(1)));
    const l0b = await mk.listings(0);
    ok(!l0b.open && l0b.amount === 0n, "listing closes when fully bought");
    await reverts(M(bob).buy(0, H(0.5), usd(1)), "listing closed", "can't buy a closed listing");
    await reverts(M(alice).cancel(0), "listing closed", "can't cancel a closed listing");
    eq(await tok0.balanceOf(A[4]), H(4), "bob now holds all 4 h");
    ok(await escrowOk("full fill"), "escrow empty for listing 0");

    // ── Cancel and pause ──
    log("— cancel and pause");
    await W(M(carol).list(0, H(3), usd(0.80)));   // listing 1
    await W(M(alice).list(0, H(2), usd(0.75)));   // listing 2
    await reverts(M(stranger).cancel(1), "not seller", "stranger can't cancel");
    await reverts(M(stranger).setPaused(true), "only owner", "stranger can't pause");
    await W(M(owner).setPaused(true));
    await reverts(M(bob).buy(1, H(1), usd(1)), "paused", "buy refused while paused");
    await reverts(M(alice).list(0, H(1), usd(1)), "paused", "list refused while paused");
    await reverts(M(alice).reprice(2, usd(1)), "paused", "reprice refused while paused");
    const c0 = await tok0.balanceOf(A[5]);
    await W(M(carol).cancel(1));
    eq((await tok0.balanceOf(A[5])) - c0, H(3), "cancel works while paused and returns all 3 h");
    ok(!(await mk.listings(1)).open, "cancelled listing is closed");
    await W(M(owner).setPaused(false));
    ok(await escrowOk("cancel"), "escrow matches after cancel");

    // ── Expiry ──
    log("— expiry");
    await W(M(alice).list(1, H(2), usd(1.80)));   // listing 3, series 1 expires in 2 days
    await W(M(bob).buy(3, H(0.5), usd(1)));
    ok(true, "series 1 trades before expiry");
    await warp(2 * 86400 + 60);
    await reverts(M(bob).buy(3, H(0.5), usd(1)), "series expired", "buying expired hours is refused");
    await reverts(M(alice).list(1, H(1), usd(1)), "series expired", "listing expired hours is refused");
    const e0 = await tok1.balanceOf(A[3]);
    await W(M(alice).cancel(3));
    eq((await tok1.balanceOf(A[3])) - e0, H(1.5), "seller can still cancel and recover expired hours");
    ok(await escrowOk("expiry"), "escrow matches after expiry");

    // ── Views ──
    log("— views");
    const all = await mk.getListings(0, 50);
    eq(all.length, 4, "getListings returns every listing");
    const page = await mk.getListings(1, 2);
    ok(page.length === 2 && page[0].seller === A[5] && page[1].seller === A[3], "getListings pages correctly");
    eq((await mk.getListings(99, 5)).length, 0, "getListings past the end is empty");

    // ── Ownership ──
    log("— ownership");
    await reverts(M(stranger).proposeOwner(A[6]), "only owner", "stranger can't propose an owner");
    await W(M(owner).proposeOwner(A[6]));
    ok((await mk.owner()) === A[0], "owner unchanged until accepted");
    await reverts(M(bob).acceptOwnership(), "not pending owner", "only the proposed owner can accept");
    await W(M(stranger).acceptOwnership());
    ok((await mk.owner()) === A[6], "new owner took over");
    await reverts(M(owner).setPaused(true), "only owner", "old owner lost control");


    // ── Hourglass v1 (the testnet contract) ──
    log("— works with Hourglass v1");
    const hg1 = await (await new ethers.ContractFactory(HG1.abi, HG1.bin, owner).deploy(USDA, A[1], A[2])).waitForDeployment();
    const HG1A = await hg1.getAddress();
    await W(hg1.postPrice(0, usd(0.60)));
    await W(hg1.createSeries(0, 300, (await now()) + 30 * 86400, 500, "v1 RTX", "v1RTX"));
    await W(usdc.connect(alice).approve(HG1A, ethers.MaxUint256));
    await W(hg1.connect(alice).mint(0, 5));
    const mk1 = await (await new ethers.ContractFactory(MK.abi, MK.bin, owner).deploy(HG1A, A[7])).waitForDeployment();
    const MK1A = await mk1.getAddress();
    const v1tok = new ethers.Contract((await hg1.series(0)).token, TOK.abi, provider);
    await W(v1tok.connect(alice).approve(MK1A, ethers.MaxUint256));
    await W(mk1.connect(alice).list(0, H(2), usd(0.7)));
    eq(await v1tok.balanceOf(MK1A), H(2), "v1 hours can be listed");
    await W(usdc.connect(bob).approve(MK1A, ethers.MaxUint256));
    await W(mk1.connect(bob).buy(0, H(1), usd(0.7)));
    eq(await v1tok.balanceOf(A[4]), H(1), "v1 hours can be bought");
    await W(mk1.connect(alice).cancel(0));
    eq(await v1tok.balanceOf(MK1A), 0, "v1 listing cancels cleanly");
    await reverts(mk1.connect(alice).list(3, H(1), usd(0.7)), "unknown series", "v1 unknown series refused");

    // ── Owner can't touch escrow ──
    const fnNames = mk.interface.fragments.filter((f) => f.type === "function").map((f) => f.name);
    ok(!fnNames.some((n) => /withdraw|sweep|rescue|drain/i.test(n)), "no owner function can move escrowed hours or USDG");
  } catch (e) {
    failed++;
    log("ERROR " + errText(e).slice(0, 800), "bad");
  }
  log("");
  log(`${passed} passed, ${failed} failed`, failed ? "bad" : "ok");
  document.title = (failed ? "FAIL " : "PASS ") + document.title;
})();
