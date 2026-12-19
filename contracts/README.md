# Hourglass contracts

`Hourglass.sol` is version 2 and holds two contracts:

- `HourToken`: one ERC-20 per series. 1e18 equals one GPU-hour. Deployed by `Hourglass` itself.
- `Hourglass`: price feed, minting, per-series USDG reserves, session escrow and settlement, and the expiry swap-back.

`HourglassV1.sol` is the first version, kept for the contracts already deployed with it. Version 2 fixes the issues found in the audit: per-series reserves with pro-rata payouts, withdrawals limited to surplus, sessions billed no faster than time passes, a swap-back fallback when prices go stale, a 15%-per-hour price limit, fees fixed per series once sold, a max-cost mint, two-step ownership and events for every admin action.

The contracts are **unaudited**. Version 2 passes an automated test suite (`/v2test`), which is not a substitute for a professional audit.

## Deploy on Robinhood Chain

- Chain ID 4663, RPC `https://rpc.mainnet.chain.robinhood.com`
- USDG: `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`

1. Deploy `Hourglass` with these arguments: the USDG address, the keeper address and the operator address.
2. From the owner wallet, post a starting price per GPU with `postPrice(gpu, price)`, where `price` is in USDG base units per GPU-hour.
   - GPU 0 is RTX 4090, GPU 1 is A100 80GB, GPU 2 is H100.
   - USDG has 6 decimals, so $0.62 is `620000`.
3. Create series with `createSeries(gpu, premiumBps, expiry, capHours, name, symbol)`. Example: `createSeries(2, 600, <unix time 90 days out>, 500, "Hourglass H100 90d", "hH100-90")`.
4. Paste the `Hourglass` address into `HOURGLASS_ADDRESS` in `/config.js` and redeploy the site.

The `/deploy` page does all of this from your wallet.

## Roles

| Role | Can do |
| --- | --- |
| owner (use a multisig) | Fees, series, pause, roles, withdraw surplus (markup and fees, never reserves), set any price when none is fresh |
| keeper | Post prices, at most 15% move per hour |
| operator (backend) | Settle sessions (never more than the time elapsed) and cancel them; receives the reserve share for hours used |

A new owner set with `setRoles` only takes over after calling `acceptOwnership`.
