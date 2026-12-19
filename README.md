# Hourglass ($HRGL)

Prepaid GPU hours on Robinhood Chain. Lock today's price, pay in USDG, use the hours whenever.

Live at **[hourglassgpu.com](https://hourglassgpu.com)** · [X](https://x.com/hourglass_gpu) · [Telegram](https://t.me/hourglassportal)

## What it does

- **Mint hours.** Each GPU (RTX 4090, A100, H100) has 30, 90 and 180-day series. Buying mints an hour token (for example `hH100-90`) at that day's price, locked.
- **Run them.** Spend hour tokens on real GPU sessions.
- **Trade them.** The hour market lets holders list hours at their own price, and anyone can buy all or part of a listing.
- **Swap back.** Unused hours can be swapped back to USDG after expiry, at that day's market price minus 5%, capped at what was paid before markup.

## Contracts

| | Robinhood Chain mainnet (4663) | Testnet (46630) |
|---|---|---|
| Hourglass | `0x2A0294BA2970BAbA4DbEA3CA0410bCea05d8357E` (v2) | `0x4C2A8c4284959dF38FB46aA58C6510231a1a37dD` (v1) |
| HourMarket | `0xAd488e6A54c96c27EB1570B10480B2f0117B09a8` | `0xBA327C9c80B1AADF2b63478FBCD6B831A593d3aF` |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | `0xc492908b855e6CcAC633F5eb6C9eAa04BD7e810e` (test) |
| $HRGL | `0x4E25fc4cA42F79D59C5076D5c944eF69A111F086` | |

Sources are in [`contracts/`](contracts/). The contracts have **not** had an external security review. Use small amounts.

## Layout

- `*.html`, `app.js`, `market.js`, `live.js`, `styles.css`: the site (plain HTML and JS, no build step)
- `config.js`: network settings and contract addresses
- `wallet.js`: WalletConnect fallback for phones
- `api/`: Vercel serverless functions (price feed, series and market readers, GPU sessions, keeper)
- `contracts/`: Solidity sources
- `markettest.html`, `v2test.html`: in-browser test suites (compile with solc and run on a local chain in the page)
- `deploy.html`, `deploymarket.html`: deploy pages that deploy from the connected wallet

## Running it

It's a static site plus Vercel functions. `vercel dev` runs it locally. Server-side keys (GPU provider and the keeper wallet) are read from Vercel environment variables and are not in this repo.

## Tests

Open `/markettest` on the site or locally. It compiles `HourMarket.sol` in the browser and runs 70 checks, including against both Hourglass v1 and v2.
