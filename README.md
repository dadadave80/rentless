# Rentless

Rentless sells signed cloud-compute prices to agents. An ERC-4626 vault holds the capital behind each ERC-1155 machine. Hedera Schedule Service books its recurring testnet rent. Buyers use an ENSv2 name on Ethereum Sepolia to discover the feed and verify who gets paid.

**[Open the public dashboard](https://rentless-compute.vercel.app)** · [Deployment evidence](docs/spikes.md) · [Agent setup](agent/README.md) · [Demo script](docs/demo.md)

The public dashboard currently reads Hedera and two public cloud catalogs. The signed-feed, endowment, decision, books and rent panels depend on a confirmed product deployment and HCS topic. The release manifest is intentionally empty until the factory receipt is available. The public name, first Hedera sale and recurring rent have not been proven. The economics and native service integration have been exercised locally with a real Diamond and system-service doubles.

## Run locally

Install Foundry 1.10.1 and Bun 1.4.5. Clone recursively and run:

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run check
bun run build
bun run dev
```

The Next.js app opens at localhost:3000. No wallet is needed to see live catalog or network reads. For authenticated operations, copy .env.example to .env at the repo root and provision dedicated testnet-only accounts. The web workspace needs only public display settings and server RPC access. Keep publisher, model, native account and registrar credentials off the frontend host. Configure NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID at build time for browser Hedera signing.

## How it works

1. The publisher fetches AWS Lightsail Nano and Micro in us-east-1 and Azure B1s in eastus. It converts hourly prices into six-decimal annual amounts, signs them as EIP-712 fixings and relays them. The oracle checks timestamp, signature and monotonic ordering. The fixing, decision and ledger envelopes go to a submit-key-protected HCS topic.
2. The buyer starts with the configured agent’s name and its own price ceiling. Sepolia’s Universal Resolver supplies the endpoint, payment preference and consented Hedera payee. The client matches the mirror account, the native USDC quote and the contract agent, then signs a native x402 testnet transfer. A successful response contains a fixing with verifiable provenance. The commercial service packages verified data for delivery. On-chain prices and HCS messages are public.
3. A machine costs `ceil(annual cost × buffer / annual rate)`. At $60 per year, 5% and a 1.2× buffer, the deposit is $1,440. A transparent six-decimal vault holds the principal. Health equals redeemable backing times annual rate divided by current annual cost. At mint the example starts at 1.2. Current-period rent remains fixed when a new rate or price is published.
4. The agent observes fresh prices, available earned revenue, on-chain limits and health. On material change the model chooses among holding, topping up, repricing, migrating or winding down and identifies an alternative. The client simulates each call. Contract roles, rate limits, price limits, a circuit breaker and holder-controlled refunds protect the endowment. Native transfers from the agent’s account use separate application-level checks. Metered inference uses the configured provider prices.
5. Provision a small simulated-yield reserve separately from machine principal. The scheduler pays the provider in tokens, consumes actual reserve backing first, and schedules the next period. Lost capacity or an underfunded callback requires recovery. Health is a rate-based projection and does not guarantee cash in the simulation reserve.
6. HCS and the books distinguish owner capital from receipts for a delivered service sold to an outside wallet. Reinvestment is an asset movement. Model cost is a metered USD expense; a HashScan audit link is not a vendor payment. HBAR fees are reported in tinybars. The provider bill and vault yield are simulations. A genuine independent input purchase and an unaffiliated customer are needed to demonstrate that the agent paid its own way.

## Operate the demo

Use the five [network spikes](docs/spikes.md) to deploy and verify the product, associate test USDC, register the name and record evidence. The earning account, customer and provider must be able to receive native testnet USDC. Create a submit-key topic, set its ID on the agent and site, and configure the live contract/first demo block and timestamp. Use a long-lived HTTPS origin backed by durable SQLite. See the [agent runbook](agent/README.md).

After a confirmed fixing, approve only the quote, endow the selected SKU, read the minted machine ID, and set POSITION_ID and HEDERA_MACHINE_ID. To provision the simulation, approve a chosen small asset budget and call `fundSimulationReserve(uint256)`. Send a measured **test HBAR** scheduling budget to `armRent(uint256)` as the agent. When passing native value from a wallet use its HBAR units. Within the Hedera EVM the guard reads tinybars. Watch two consecutive scheduled receipts and both token transfers after stopping the server. Replenish only from the designated testnet budgets.

If the real USDC association fails, the owner may deploy DemoUSD and a separately identified vault, then update the receipt-backed binding. A demo-token vault cannot turn a test USDC sale into reinvestment. Settle x402 with real test USDC in either setup. Add each chain ID, address, source-verification URL, HCS topic and transaction hash to the [public deployment record](docs/deployments.md) only after confirmation.

## Original work and disclosures

Built during ETHGlobal Agentic Markets for the From Scratch track. The owner’s pre-existing MIT-licensed Lattice dependency is pinned to `47af60dca2356da6699cd1cc6873566ac50e4014`; it and its submodules retain their upstream authorship. Rentless-specific contracts, agent, UI, ENS integration, tests and documentation are event work. The earlier event scaffold supplied the starting wallet lifecycle, build conventions and receipt parser. The Corpus project inspired the question of an agent paying for its own compute. Rentless uses its own implementation.

Codex assisted with the project-authored files under src, test, script, scripts, identity, spikes, web, agent and docs, as well as root configuration and prose. Claude Opus reviewed the public contract and ledger source. Follow-up changes cover provider payout failures, invoice rounding and payment recovery. Generated contract bindings derive from Foundry artifacts. ENS deployment addresses derive from the official ENS deployment release. No claim of sole human authorship or independent external audit is made. Contracts are unaudited and testnet only. [Lattice](https://github.com/dadadave80/lattice) · [Sponsor requirements](docs/prizes/TRANSCRIPTION.md) · [Testing](docs/testing.md)

## Submission artifacts

The owner authorized publication of the [specification](SPEC.md), [architecture](ARCHITECTURE.md), [delivery plan](PLAN.md) and [design](DESIGN.md). The original private handoff is awaiting a separate disclosure decision.
