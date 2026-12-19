// Networks the server-side bots work on. Pick one with ?net=testnet|mainnet (testnet if missing).
// Each network can have more than one Hourglass contract ("deployments"). The first one with an address is the
// current one: new series, prices and sales live there. Older ones are kept running so their hours can still be
// used and swapped back; the keeper settles their sessions but no longer posts their prices.
// Pick a specific contract with ?hg=0x… (any listed address); without it you get the current one.
// Each network has its own bot wallet key in Vercel: KEEPER_KEY_TESTNET or KEEPER_KEY_MAINNET.
// The mainnet bot must be a separate wallet, never the owner wallet.
// `tag` names the contract in signed messages and GPU names. Never change a tag once it has been used.
const evm = require("./evm");

const NETS = {
  testnet: {
    name: "testnet", chainId: 46630, rpc: "https://rpc.testnet.chain.robinhood.com", keyEnv: "KEEPER_KEY_TESTNET",
    usdg: "0xc492908b855e6CcAC633F5eb6C9eAa04BD7e810e",
    deployments: [
      // v3 deployed 2026-12-19 with its own test USDG
      { version: 3, tag: "testnet-v3", hourglass: "0x8ce39Aa5be873574aceD63Ca3Bf7E01597A890A8", market: "0x1C14724F306721b23378126750eD5d08E2C490c1", usdg: "0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E" },
      { version: 1, tag: "testnet", hourglass: "0x4C2A8c4284959dF38FB46aA58C6510231a1a37dD", market: "0xBA327C9c80B1AADF2b63478FBCD6B831A593d3aF" },
    ],
  },
  mainnet: {
    name: "mainnet", chainId: 4663, rpc: "https://rpc.mainnet.chain.robinhood.com", keyEnv: "KEEPER_KEY_MAINNET",
    usdg: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    deployments: [
      // v3 deployed 2026-12-19
      { version: 3, tag: "mainnet-v3", hourglass: "0x9486A0d8cae28105d0E115Ec659DBA7152A69282", market: "0x9F2816272ce0c7EaB20a6C6121CF61fF7C6B1631" },
      { version: 2, tag: "mainnet", hourglass: "0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E", market: "0xAd488e6A54c96c27EB1570B10480B2f0117B09a8" },
    ],
  },
};

const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
const chainOf = (u) => NETS[u.searchParams.get("net")] || NETS.testnet;
const liveOf = (chain) => chain.deployments.filter((d) => isAddr(d.hourglass));
const view = (chain, d, i) => {
  const { deployments, ...c } = chain;
  return { ...c, usdg: d.usdg || c.usdg, hourglass: d.hourglass, market: d.market || "", version: d.version, tag: d.tag, current: i === 0 };
};

// One contract: ?hg=0x… if it's listed, else the current one.
function pick(u) {
  const chain = chainOf(u);
  const live = liveOf(chain);
  const want = (u.searchParams.get("hg") || "").toLowerCase();
  const i = Math.max(0, live.findIndex((d) => d.hourglass.toLowerCase() === want));
  return view(chain, live[i], i);
}
// Every live contract on the network, current first.
const all = (u) => { const chain = chainOf(u); return liveOf(chain).map((d, i) => view(chain, d, i)); };

function bot(NET) {
  const raw = (process.env[NET.keyEnv] || "").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) return null;
  const k = raw.startsWith("0x") ? raw : "0x" + raw;
  return { key: k, address: evm.privToAddress(k) };
}

// Mainnet GPU sessions can be switched off without a redeploy: set MAINNET_SESSIONS=off in Vercel.
const sessionsAllowed = (NET) => NET.name !== "mainnet" || (process.env.MAINNET_SESSIONS || "").trim().toLowerCase() !== "off";

// Messages a session's owner signs. The tag ties the signature to one contract.
const useMessage = (NET, id) => `Hourglass ${NET.tag}: use session #${id}`;
const stopMessage = (NET, id) => `Hourglass ${NET.tag}: stop session #${id}`;

module.exports = { NETS, pick, all, bot, sessionsAllowed, useMessage, stopMessage, isAddr };
