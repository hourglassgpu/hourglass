// Networks the server-side bots work on. Pick one with ?net=testnet|mainnet (testnet if missing).
// Each network has its own bot wallet key in Vercel: KEEPER_KEY_TESTNET or KEEPER_KEY_MAINNET.
// The mainnet bot must be a separate wallet, never the owner wallet.
const evm = require("./evm");

const NETS = {
  testnet: {
    name: "testnet", chainId: 46630, rpc: "https://rpc.testnet.chain.robinhood.com",
    hourglass: "0x4C2A8c4284959dF38FB46aA58C6510231a1a37dD", keyEnv: "KEEPER_KEY_TESTNET",
  },
  mainnet: {
    name: "mainnet", chainId: 4663, rpc: "https://rpc.mainnet.chain.robinhood.com",
    hourglass: "0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E", keyEnv: "KEEPER_KEY_MAINNET",
  },
};

const pick = (u) => NETS[u.searchParams.get("net")] || NETS.testnet;

function bot(NET) {
  const raw = (process.env[NET.keyEnv] || "").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw)) return null;
  const k = raw.startsWith("0x") ? raw : "0x" + raw;
  return { key: k, address: evm.privToAddress(k) };
}

// Mainnet GPU sessions can be switched off without a redeploy: set MAINNET_SESSIONS=off in Vercel.
const sessionsAllowed = (NET) => NET.name !== "mainnet" || (process.env.MAINNET_SESSIONS || "").trim().toLowerCase() !== "off";

module.exports = { NETS, pick, bot, sessionsAllowed };
