# Verification replay

Each row records a completed package, its starting revision and the check against its resulting source. Clone the public project with recursive submodules. For current integration, run the checks on main. Local transactions and mock service runs do not qualify as public receipts.

| Package | Starting commit | What to replay |
|---|---|---|
| Foundry/Bun workspace | Empty repository → bdeebfa | Inspect the submodule pin and run `forge test --match-contract AccessSmokeTest`. |
| Endowment and offline-rent accounting | bdeebfa → dea5811 | Run `forge test -vv`, then `bun test scripts/storage-registry.test.ts`. Check the full Diamond, stale/capped inputs, funded mock callbacks, partial funding and holder claims. |
| ENS identity and receipt-backed addresses | dea5811 → 1367788 | Run `bun test identity scripts/bindings.test.ts`. For name registration and six record setters use the S5 fork command in the spike log. |
| Earn, decide, buy and publish | 1367788 → ef32151 | Run `bun test agent web`. Inspect owner exclusion, native payment receipts, price replay protection, input budget and browser transaction stages. `bun agent/src/main.ts prices` fetches actual catalog data. |
| Public release | ef32151 → main | Run `bun run build` on the current main revision, then open the public app and its catalog and statement endpoints without authentication. |
