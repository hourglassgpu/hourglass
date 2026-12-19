# Hourglass contracts

`HourglassV3.sol` is the current version (v3) and holds two contracts:

- `HourToken`: one ERC-20 per series. 1e18 equals one GPU-hour. Deployed by `Hourglass` itself.
- `Hourglass`: price feed, minting, per-series USDG reserves, session escrow and settlement, and the expiry swap-back.

Version 3 is version 2 with an open GPU list: it starts with five GPUs (0 RTX 4090, 1 A100 80GB, 2 H100, 3 H200, 4 B200) and the owner can add more with `addGpu(name)`. A GPU can't be removed or renamed.

Older versions are kept for the contracts already deployed with them: `HourglassV2.sol` (also served as `Hourglass.sol`) and `HourglassV1.sol`. Version 2 fixed the issues found in an internal review of v1: per-series reserves with pro-rata payouts, withdrawals limited to surplus, sessions billed no faster than time passes, a swap-back fallback when prices go stale, a 15%-per-hour price limit, fees fixed per series once sold, a max-cost mint, two-step ownership and events for every admin action.

The contracts are **unaudited**. Version 3 passes an automated test suite (`v3test.js`: the v2 suite plus GPU-list tests), which is not a substitute for a professional audit.

## Deploy on Robinhood Chain

- Chain ID 4663, RPC `https://rpc.mainnet.chain.robinhood.com`
- USDG: `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`

1. Deploy `Hourglass` with these arguments: the USDG address, the keeper address and the operator address.
2. From the owner wallet, post a starting price per GPU with `postPrice(gpu, price)`, where `price` is in USDG base units per GPU-hour.
   - GPU 0 is RTX 4090, 1 is A100 80GB, 2 is H100, 3 is H200, 4 is B200.
   - USDG has 6 decimals, so $0.62 is `620000`.
3. Create series with `createSeries(gpu, premiumBps, expiry, capHours, name, symbol)`. Example: `createSeries(2, 600, <unix time 90 days out>, 500, "Hourglass H100 90d", "hH100-90")`.
4. Add the address to `/config.js` and `api/_lib/nets.js` and redeploy the site.

The `/deploy` page does all of this from your wallet.

## Roles

| Role | Can do |
| --- | --- |
| owner (use a multisig) | Fees, series, pause, roles, withdraw surplus (markup and fees, never reserves), set any price when none is fresh |
| keeper | Post prices, at most 15% move per hour |
| operator (backend) | Settle sessions (never more than the time elapsed) and cancel them; receives the reserve share for hours used |

A new owner set with `setRoles` only takes over after calling `acceptOwnership`.
