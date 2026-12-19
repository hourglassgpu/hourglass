/* Hourglass v3 test suite (the v2 suite plus the GPU list tests). Compiles contracts/HourglassV3.sol with solc 0.8.24 in a worker,
   runs it on an in-browser chain (ganache) and prints PASS/FAIL. Developer page, not linked. */
(async () => {
  const out = document.getElementById("out");
  const lines = [];
  const log = (t, cls) => { lines.push(t); const d = document.createElement("div"); d.textContent = t; if (cls) d.className = cls; out.appendChild(d); };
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
      const [hg, mock] = await Promise.all([
        fetch("/contracts/HourglassV3.sol", { cache: "no-store" }).then((r) => r.text()),
        fetch("/contracts/MockUSDG.sol", { cache: "no-store" }).then((r) => r.text()),
      ]);
      const input = { language: "Solidity", sources: { "Hourglass.sol": { content: hg }, "MockUSDG.sol": { content: mock } },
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
    const size = prod["Hourglass.sol"].Hourglass.evm.deployedBytecode.object.length / 2;
    ok(size <= 24576, `deployed size ${size} bytes fits the 24,576 limit`);
    log("Compiling for shanghai (test chain)…");
    const C = await compile("shanghai");
    const art = (f, n) => ({ abi: C[f][n].abi, bin: "0x" + C[f][n].evm.bytecode.object });
    const HG = art("Hourglass.sol", "Hourglass"), TOK = art("Hourglass.sol", "HourToken"), USD = art("MockUSDG.sol", "MockUSDG");

    // Selectors the site, API and keeper already use.
    const I = new ethers.Interface(HG.abi);
    const sel = (sig) => { try { return I.getFunction(sig).selector; } catch (e) { return "missing"; } };
    const want = { "mint(uint256,uint256)": "0x1b2ef1ca", "quote(uint256)": "0xed1bd76c", "series(uint256)": "0xdc22cb6a",
      "seriesCount()": "0xd7f2c0ef", "sessions(uint256)": "0x83c4b7a3", "sessionCount()": "0x73cd8336", "settle(uint256,uint256)": "0x9a9c29f6",
      "postPrice(uint8,uint256)": "0x5defc311", "setRoles(address,address,address)": "0x54841e94", "startSession(uint256,uint256)": "0xd61a4bf8",
      "keeper()": "0xaced1661", "operator()": "0x570ca735", "owner()": "0x8da5cb5b", "paused()": "0x5c975abb", "marketPrice(uint8)": "0x81bb4381",
      "priceUpdatedAt(uint8)": "0x1faedb33" };
    for (const [sig, s] of Object.entries(want)) ok(sel(sig) === s, `selector ${sig} unchanged`);

    const gp = Ganache.provider({ chain: { hardfork: "shanghai" }, wallet: { totalAccounts: 8, defaultBalance: 1000 }, logging: { quiet: true } });
    const provider = new ethers.BrowserProvider(gp);
    const acct = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((i) => provider.getSigner(i)));
    const [owner, keeper, operator, alice, bob, carol, stranger, newOwner] = acct;
    const A = await Promise.all(acct.map((s) => s.getAddress()));
    const now = window.__now ? () => window.__now(gp) : async () => Number((await provider.getBlock("latest")).timestamp);
    const warp = window.__warp ? (s) => window.__warp(gp, s, log) : async (s) => {
      await gp.request({ method: "evm_increaseTime", params: [s] });
      await gp.request({ method: "evm_mine", params: [] });
    };
    const W = async (p) => (await p).wait();

    const usdc = await (await new ethers.ContractFactory(USD.abi, USD.bin, owner).deploy()).waitForDeployment();
    await reverts(new ethers.ContractFactory(HG.abi, HG.bin, owner).deploy(await usdc.getAddress(), ethers.ZeroAddress, A[2]), "zero address", "constructor rejects a zero keeper");
    const hg = await (await new ethers.ContractFactory(HG.abi, HG.bin, owner).deploy(await usdc.getAddress(), A[1], A[2])).waitForDeployment();
    const HGA = await hg.getAddress();
    const as = (s) => hg.connect(s);
    const U = (s) => usdc.connect(s);
    const usd = (x) => BigInt(Math.round(x * 1e6));
    for (const s of [alice, bob, carol, stranger]) { await W(U(s).mint(await s.getAddress(), usd(1e6))); await W(U(s).approve(HGA, ethers.MaxUint256)); }
    eq(await hg.markupBps(), 500, "default markup 5%");
    eq(await hg.expiryFeeBps(), 500, "default swap-back fee 5%");

    // Invariant check used everywhere below.
    async function invariant(tag) {
      const n = Number(await hg.seriesCount());
      let sum = 0n;
      for (let i = 0; i < n; i++) sum += (await hg.series(i)).reserve;
      const bal = await usdc.balanceOf(HGA), tr = await hg.totalReserve();
      return sum === tr && bal >= tr ? true : (log(`  invariant broke at ${tag}: sum ${sum} total ${tr} balance ${bal}`, "bad"), false);
    }

    // ── Prices (M1) ──
    log("— price feed");
    await reverts(as(keeper).postPrice(0, usd(0.6)), "owner must post the first price", "keeper can't post the first price");
    await W(as(owner).postPrice(0, usd(0.60)));
    await W(as(owner).postPrice(1, usd(1.50)));
    await W(as(owner).postPrice(2, usd(4.00)));
    await reverts(as(stranger).postPrice(0, usd(0.6)), "only keeper", "stranger can't post");
    // ── v3: GPU list ──
    log("— gpu list (v3)");
    eq(await hg.VERSION(), 3, "VERSION is 3");
    eq(await hg.gpuCount(), 5, "starts with five GPUs");
    const names = await Promise.all([0, 1, 2, 3, 4].map((i) => hg.gpuName(i)));
    ok(names.join("|") === "RTX 4090|A100 80GB|H100|H200|B200", "GPU names are " + names.join(", "));
    await reverts(as(owner).postPrice(5, usd(1)), "unknown gpu", "GPU 5 rejected before it's added");
    await reverts(as(stranger).addGpu("B300"), "only owner", "stranger can't add a GPU");
    await reverts(as(keeper).addGpu("B300"), "only owner", "keeper can't add a GPU");
    await reverts(as(owner).addGpu(""), "bad gpu name", "empty GPU name rejected");
    await reverts(as(owner).addGpu("x".repeat(33)), "bad gpu name", "33-character GPU name rejected");
    await W(as(owner).addGpu("B300"));
    eq(await hg.gpuCount(), 6, "owner added B300 as GPU 5");
    ok((await hg.gpuName(5)) === "B300", "GPU 5 is named B300");
    await reverts(as(owner).postPrice(6, usd(1)), "unknown gpu", "GPU 6 still rejected");
    await W(as(owner).postPrice(3, usd(4.50)));
    await W(as(owner).postPrice(4, usd(7.00)));
    await W(as(owner).postPrice(5, usd(9.00)));
    eq(await hg.marketPrice(4), usd(7.00), "B200 price posted");
    await reverts(as(keeper).postPrice(4, usd(9.00)), "over 15% in an hour", "new GPUs get the same 15% limit");
    await W(as(keeper).postPrice(1, usd(1.50 * 0.86)));
    ok(true, "keeper moves A100 down 14% in the first hour");
    await reverts(as(keeper).postPrice(1, usd(1.50 * 0.86 * 0.86)), "over 15% in an hour", "second 14% step in the same hour is refused");
    await reverts(as(owner).postPrice(1, usd(0.5)), "over 15% in an hour", "owner is also limited while the price is fresh");
    await warp(3601);
    log(`  clock ${await now()}, window started ${await hg.anchorAt(1)}, anchor ${await hg.anchorPrice(1)}, price ${await hg.marketPrice(1)}`);
    await W(as(keeper).postPrice(1, usd(1.50 * 0.86 * 0.86)));
    ok(true, "after an hour, another 14% step is allowed");
    await warp(3601);
    await reverts(as(keeper).postPrice(1, (await hg.marketPrice(1)) * 120n / 100n), "over 15% in an hour", "keeper can't jump 20% up");

    // ── Series (L3) ──
    log("— series");
    const exp30 = (await now()) + 30 * 86400;
    await reverts(as(owner).createSeries(6, 300, exp30, 500, "x", "x"), "unknown gpu", "createSeries rejects GPU 6");
    await reverts(as(owner).createSeries(0, 6000, exp30, 500, "x", "x"), "premium too high", "createSeries rejects a 60% premium");
    await reverts(as(owner).createSeries(0, 300, exp30, 0, "x", "x"), "zero cap", "createSeries rejects a zero cap");
    await reverts(as(owner).createSeries(0, 300, exp30, 500, "", "x"), "empty name", "createSeries rejects an empty name");
    await reverts(as(stranger).createSeries(0, 300, exp30, 500, "x", "x"), "only owner", "stranger can't create series");
    await W(as(owner).createSeries(0, 300, exp30, 500, "Hourglass RTX4090 30d", "hRTX4090-30"));   // id 0
    await W(as(owner).createSeries(1, 600, exp30, 1000, "Hourglass A100 30d", "hA100-30"));        // id 1
    await W(as(owner).createSeries(0, 300, exp30, 500, "spare", "SPARE"));                         // id 2 (unsold)
    const s0 = await hg.series(0);
    eq(s0.markupBps, 500, "series keeps the default markup");
    const raw = await provider.call({ to: HGA, data: "0xdc22cb6a" + "0".repeat(64) });
    ok((raw.length - 2) / 64 >= 8, "series() still returns v1's first 8 words");

    // ── Mint + reserve (H1, M3) ──
    log("— buying");
    const q0 = await hg.quote(0), r0 = await hg.reserveQuote(0);
    eq(q0, usd(0.60) * 10800n / 10000n, "quote = price × (1 + 5% markup + 3% premium)");
    await reverts(as(alice)["mint(uint256,uint256,uint256)"](0, 10, q0 * 10n - 1n), "price moved above max cost", "maxCost one unit too low is refused");
    await W(as(alice)["mint(uint256,uint256,uint256)"](0, 10, q0 * 10n));
    await W(as(bob)["mint(uint256,uint256)"](0, 5));
    eq((await hg.series(0)).reserve, r0 * 15n, "reserve holds price + premium for 15 h");
    eq(await hg.surplus(), (q0 - r0) * 15n, "surplus is exactly the markup");
    eq(await (new ethers.Contract(s0.token, TOK.abi, provider)).balanceOf(A[3]), 10n * 10n ** 18n, "alice holds 10 h");
    ok(await invariant("mint"), "reserves balance after buying");

    // ── Withdraw (H2) ──
    log("— withdraw");
    const sp = await hg.surplus();
    await reverts(as(owner).withdraw(A[0], sp + 1n), "amount over surplus", "owner can't withdraw one unit of reserve");
    await reverts(as(stranger).withdraw(A[6], 1), "only owner", "stranger can't withdraw");
    await W(as(owner).withdraw(A[0], sp));
    eq(await hg.surplus(), 0, "markup withdrawn, surplus now 0");
    ok(await invariant("withdraw"), "reserves untouched by withdraw");

    // ── Sessions (H3) ──
    log("— sessions");
    const tok0 = new ethers.Contract(s0.token, TOK.abi, provider);
    await W(as(alice).startSession(0, 10n ** 18n));        // session 0: 1 h
    await reverts(as(operator).settle(0, 10n ** 18n), "used over time elapsed", "operator can't bill a full hour at once");
    await reverts(as(stranger).settle(0, 1), "only operator", "stranger can't settle");
    await warp(600);
    const bill = await hg.billableHours(0);
    ok(bill >= 10n * 10n ** 18n / 60n && bill <= 12n * 10n ** 18n / 60n + 1n, `after 10 min, billable is 10–12 min (${Number(bill) / 1e18 * 60} min)`);
    // keeper's formula: started minutes by wall clock, a couple of seconds ahead of the chain
    const keeperUsed = (BigInt(Math.ceil((600 + 3) / 60)) * 10n ** 18n) / 60n;
    ok(keeperUsed <= bill, "keeper's per-minute bill fits within the allowance");
    await reverts(as(operator).settle(0, 13n * 10n ** 18n / 60n), "used over time elapsed", "13 minutes after 10 is refused");
    const supply = await tok0.totalSupply(), res = (await hg.series(0)).reserve;
    const before = await usdc.balanceOf(A[2]);
    await W(as(operator).settle(0, keeperUsed));
    eq((await usdc.balanceOf(A[2])) - before, res * keeperUsed / supply, "operator paid the exact reserve share");
    eq(await tok0.balanceOf(A[3]), 10n * 10n ** 18n - keeperUsed, "alice got the unused hours back");
    ok(await invariant("settle"), "reserves balance after settle");
    // sessions that ran their full time can be billed in full
    await W(as(bob).startSession(0, 25n * 10n ** 16n));     // session 1: 15 min
    await warp(15 * 60 + 5);
    await W(as(operator).settle(1, 25n * 10n ** 16n));
    ok(true, "a session that ran its full 15 min is billed in full");
    // cancel
    await W(as(bob).startSession(0, 25n * 10n ** 16n));     // session 2
    await reverts(as(bob).cancelSession(2), "not allowed", "user can't cancel before 7 days");
    await warp(7 * 86400 + 10);
    await W(as(bob).cancelSession(2));
    ok(true, "user cancels after 7 days and gets the hours back");

    // ── Falling prices: the v1 shortfall case (H1) ──
    log("— falling prices (the v1 shortfall)");
    await W(as(owner).postPrice(1, usd(3.00)));            // stale after the 7-day warp, so the owner may reset it
    await W(as(bob)["mint(uint256,uint256)"](1, 100));
    const lockB = 100n * 10n ** 18n;
    await W(as(bob).startSession(1, lockB));
    await warp(100 * 3600 + 120);
    await W(as(operator).settle(3, lockB));
    for (let i = 0; i < 3; i++) { await W(as(keeper).postPrice(1, (await hg.marketPrice(1)) * 85n / 100n)); await warp(3601); }
    await W(as(keeper).postPrice(1, await hg.marketPrice(1)));
    await W(as(carol)["mint(uint256,uint256)"](1, 400));
    await W(as(carol).startSession(1, 400n * 10n ** 18n));
    await warp(400 * 3600 + 120);
    await W(as(operator).settle(4, 400n * 10n ** 18n));
    const s1 = await hg.series(1);
    ok(s1.reserve === 0n || s1.reserve < 1000n, `series fully used and paid out, reserve left ${s1.reserve} (no shortfall)`);
    ok(await invariant("falling prices"), "contract still holds every reserve after the v1 shortfall scenario");

    // ── Fees (M2) ──
    log("— fees");
    await W(as(owner).setFees(1000, 1000));
    eq((await hg.series(0)).markupBps, 500, "sold series keeps 5% markup after setFees");
    eq((await hg.series(0)).expiryFeeBps, 500, "sold series keeps 5% swap-back fee after setFees");
    eq((await hg.series(2)).markupBps, 1000, "unsold series takes the new 10% markup");
    await reverts(as(owner).lowerSeriesFees(0, 600, 500), "can only lower", "fees on a sold series can't go up");
    await W(as(owner).lowerSeriesFees(0, 500, 400));
    eq((await hg.series(0)).expiryFeeBps, 400, "fees on a sold series can go down");
    await reverts(as(owner).setFees(5001, 0), "fee too high", "markup over 50% refused");
    await W(as(owner).setFees(500, 500));

    // ── Pause ──
    log("— pause");
    await W(as(owner).postPrice(0, usd(0.60)));
    await W(as(owner).setPaused(true));
    await reverts(as(alice)["mint(uint256,uint256)"](0, 1), "paused", "mint blocked while paused");
    await reverts(as(alice).startSession(0, 10n ** 18n), "paused", "startSession blocked while paused");
    await W(as(owner).setPaused(false));

    // ── Expiry (H4) ──
    log("— expiry swap-back");
    await warp(exp30 - (await now()) + 10);
    const tok = tok0;
    const holders = [alice, bob];
    // fresh price: refund = min(market value, reserve share) minus 4% fee
    await W(as(owner).postPrice(0, usd(0.60)));
    const aliceBal = await tok.balanceOf(A[3]);
    const amt = aliceBal / 2n;
    const share = (await hg.series(0)).reserve * amt / (await tok.totalSupply());
    const mv = (await hg.marketPrice(0)) * amt / 10n ** 18n;
    const gross = mv < share ? mv : share;
    const b0 = await usdc.balanceOf(A[3]);
    await W(as(alice).swapExpired(0, amt));
    eq((await usdc.balanceOf(A[3])) - b0, gross * 9600n / 10000n, "swap-back pays min(market, share) minus 4% fee");
    ok(await invariant("swap"), "reserves balance after swap-back");
    // stale price: refused at first, then pays the reserve share after 3 days
    await warp(27 * 3600);
    await reverts(as(alice).swapExpired(0, 1n), "price stale, try again later", "swap-back waits while the price is briefly stale");
    await warp(3 * 86400);
    const rest = await tok.balanceOf(A[3]);
    const share2 = (await hg.series(0)).reserve * rest / (await tok.totalSupply());
    const b1 = await usdc.balanceOf(A[3]);
    await W(as(alice).swapExpired(0, rest));
    eq((await usdc.balanceOf(A[3])) - b1, share2 * 9600n / 10000n, "after 3 stale days, swap-back pays the reserve share minus fee");
    await reverts(as(owner).sweepSeries(0), "hours still outstanding", "can't sweep while bob still holds hours");
    await W(as(bob).swapExpired(0, await tok.balanceOf(A[4])));
    eq(await tok.totalSupply(), 0, "every hour of series 0 is gone");
    const spBefore = await hg.surplus();
    await W(as(owner).sweepSeries(0));
    eq((await hg.series(0)).reserve, 0, "sweep moves the leftover into surplus");
    ok((await hg.surplus()) >= spBefore, "surplus grew by the leftover");
    ok(await invariant("sweep"), "reserves balance after sweep");

    // ── v3: full flow on a B200 series ──
    log("— B200 series (v3)");
    if (!(await hg.priceFresh(4))) await W(as(owner).postPrice(4, usd(7.00)));
    const nB = Number(await hg.seriesCount());
    const expB = (await now()) + 30 * 86400;
    await W(as(owner).createSeries(4, 200, expB, 100, "Hourglass B200 30d", "hB200-30"));
    const sB = await hg.series(nB);
    eq(sB.gpu, 4, "new series is on GPU 4 (B200)");
    const qB = await hg.quote(nB);
    eq(qB, (await hg.marketPrice(4)) * (10000n + 500n + 200n) / 10000n, "B200 quote = price + 5% markup + 2% premium");
    const carolBefore = await usdc.balanceOf(A[5]);
    await W(as(carol)["mint(uint256,uint256,uint256)"](nB, 2, qB * 2n));
    eq(carolBefore - (await usdc.balanceOf(A[5])), qB * 2n, "carol paid exactly 2 B200 hours");
    const tokB = new ethers.Contract(sB.token, TOK.abi, provider);
    eq(await tokB.balanceOf(A[5]), 2n * 10n ** 18n, "carol holds 2 hB200-30");
    const sidB = Number(await hg.sessionCount());
    await W(as(carol).startSession(nB, 10n ** 18n));
    await warp(30 * 60);
    const usedB = 31n * 10n ** 18n / 60n;
    const resB = (await hg.series(nB)).reserve, supB = await tokB.totalSupply();
    const opB = await usdc.balanceOf(A[2]);
    await W(as(operator).settle(sidB, usedB));
    eq((await usdc.balanceOf(A[2])) - opB, resB * usedB / supB, "B200 session pays the operator the reserve share");
    eq(await tokB.balanceOf(A[5]), 2n * 10n ** 18n - usedB, "unused B200 time back to carol");
    ok(await invariant("b200"), "reserves balance after the B200 session");

    // ── Ownership (L1) ──
    log("— ownership");
    await W(as(owner).setRoles(A[7], A[1], A[2]));
    eq(BigInt(await hg.owner()), BigInt(A[0]), "proposing a new owner doesn't hand over yet");
    await reverts(as(stranger).acceptOwnership(), "not proposed owner", "stranger can't accept");
    await W(as(newOwner).acceptOwnership());
    eq(BigInt(await hg.owner()), BigInt(A[7]), "proposed owner takes over after accepting");
    await reverts(as(owner).setPaused(true), "only owner", "old owner lost control");
    await reverts(as(newOwner).setRoles(A[7], ethers.ZeroAddress, A[2]), "zero address", "zero keeper refused");

    // ── Random run: hundreds of mixed actions, books checked after every one ──
    log("— random run");
    const hg2 = await (await new ethers.ContractFactory(HG.abi, HG.bin, owner).deploy(await usdc.getAddress(), A[1], A[2])).waitForDeployment();
    const H2A = await hg2.getAddress();
    for (const s of [alice, bob, carol, stranger]) await W(U(s).approve(H2A, ethers.MaxUint256));
    const h = (s) => hg2.connect(s);
    for (let g = 0; g < 3; g++) await W(h(owner).postPrice(g, usd([0.6, 1.5, 4][g])));
    const expR = (await now()) + 20 * 86400;
    for (let g = 0; g < 3; g++) await W(h(owner).createSeries(g, 300 + g * 300, expR, 100000, "r" + g, "R" + g));
    const toks = await Promise.all([0, 1, 2].map(async (i) => new ethers.Contract((await hg2.series(i)).token, TOK.abi, provider)));
    let seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const users = [alice, bob, carol, stranger];
    let bad = 0, actions = 0, opPaid = 0n;
    const inv2 = async () => {
      let sum = 0n; for (let i = 0; i < 3; i++) sum += (await hg2.series(i)).reserve;
      const bal = await usdc.balanceOf(H2A), tr = await hg2.totalReserve();
      return sum === tr && bal >= tr;
    };
    for (let step = 0; step < 220; step++) {
      const u = users[rnd(4)], ui = 3 + users.indexOf(u), sid = rnd(3), act = rnd(10);
      try {
        if (act < 3) { await W(h(u)["mint(uint256,uint256)"](sid, 1 + rnd(40))); }
        else if (act < 5) {
          const bal = await toks[sid].balanceOf(A[ui]);
          if (bal >= 25n * 10n ** 16n) await W(h(u).startSession(sid, 25n * 10n ** 16n + BigInt(rnd(Number(bal / 10n ** 15n) || 1)) * 10n ** 15n > bal ? bal : 25n * 10n ** 16n + BigInt(rnd(Number(bal / 10n ** 15n) || 1)) * 10n ** 15n));
        } else if (act < 7) {
          const n = Number(await hg2.sessionCount());
          if (n) { const id = rnd(n); const x = await hg2.sessions(id); if (x.open) { const cap = await hg2.billableHours(id); const used = cap * BigInt(rnd(101)) / 100n; const b = await usdc.balanceOf(A[2]); await W(h(operator).settle(id, used)); opPaid += (await usdc.balanceOf(A[2])) - b; } }
        } else if (act < 8) { await warp(60 + rnd(4 * 3600)); }
        else if (act < 9) { const p = await hg2.marketPrice(sid); const f = 88 + rnd(25); await W(h(keeper).postPrice(sid, p * BigInt(f) / 100n)); }
        else { const sp2 = await hg2.surplus(); if (sp2 > 0n) await W(h(owner).withdraw(A[0], sp2 * BigInt(1 + rnd(100)) / 100n)); }
        actions++;
      } catch (e) { /* refusals like stale price or 15% guard are expected */ }
      if (step % 10 === 0 && !(await inv2())) bad++;
      if (rnd(30) === 0) { for (let g = 0; g < 3; g++) { try { await W(h(keeper).postPrice(g, await hg2.marketPrice(g))); } catch (e) { await W(h(owner).postPrice(g, await hg2.marketPrice(g))); } } }
    }
    ok(bad === 0 && (await inv2()), `random run: ${actions} actions, reserves always covered`);
    // close everything: settle open sessions, expire, everyone swaps, sweep — no reverts allowed
    const n2 = Number(await hg2.sessionCount());
    for (let i = 0; i < n2; i++) { const x = await hg2.sessions(i); if (x.open) await W(h(operator).cancelSession(i)); }
    await warp(expR - (await now()) + 4 * 86400);   // expired and stale for over 3 days: fallback path
    let swapFail = 0;
    for (let sidx = 0; sidx < 3; sidx++) for (const u of users) {
      const b = await toks[sidx].balanceOf(await u.getAddress());
      if (b > 0n) { try { await W(h(u).swapExpired(sidx, b)); } catch (e) { swapFail++; log("  swap failed: " + errText(e).slice(0, 200), "bad"); } }
    }
    ok(swapFail === 0, "every holder could swap back at the end");
    for (let sidx = 0; sidx < 3; sidx++) await W(h(owner).sweepSeries(sidx));
    eq(await hg2.totalReserve(), 0, "all reserves released after the last swap");
    eq(await usdc.balanceOf(H2A), await hg2.surplus(), "what's left is all surplus (fees and markup)");
  } catch (e) {
    failed++; log("CRASH " + errText(e).slice(0, 800), "bad");
  }
  const sum = failed ? `FAILED: ${failed} failed, ${passed} passed` : `ALL PASSED (${passed})`;
  log(sum, failed ? "bad" : "ok");
  document.title = sum;
  window.__result = { passed, failed, lines };
})();
