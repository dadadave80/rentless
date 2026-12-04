# Rentless agent

The Bun process sells one signed fixing per request. It polls three hourly list prices, publishes EIP-712 fixings to HCS, and relays them to the Hedera testnet Diamond. A customer pays for the verified delivery and its settlement receipt. Fixings are also public through HCS and the contract.

## Start

From the repository root, install with `bun install --frozen-lockfile` and generate bindings with `bun run bindings`. Copy the root environment example to the ignored root `.env`. Assign dedicated Hedera testnet accounts and associate the agent, provider and buyer with testnet USDC. Set the real account IDs of **all** owner-controlled accounts in `OWNER_ACCOUNT_IDS`. The agent and topic operator are automatically considered owner-controlled. Numeric accounts are resolved to EVM aliases for name discovery.

```sh
bun agent/src/main.ts prices
bun agent/src/main.ts init-topic
bun agent/src/main.ts publish
bun agent/src/main.ts serve
```

`prices` reads public catalogs without keys. Save the printed testnet topic ID as `HCS_TOPIC_ID` before publishing. `publish` posts and relays real testnet transactions. `serve` validates the chain, payee, topic submit key and facilitator, then serves HTTP and runs one sequential background loop. A missing model key skips inference. Inference consumes the operator's Anthropic credits once configured. Set the model and its actual input/output rates in micro-USD per million tokens. Set `BOOKS_START_TIMESTAMP` to the first demo transaction's epoch seconds and `BOOKS_START_BLOCK` to the deployment block. Manually approve a limited USDC allowance from the agent for the Diamond before attempting a top-up. Supply the live holder in `POSITION_HOLDER` for a wind-down. Review the root runbook for the simulated-yield reserve and rent-booking budget.

For the pre-ENS S3 spike, deploy the full product Diamond, save its binding, create the HCS topic, publish a signed fixing and start the feed using the same database. Read `feedPrice()` from that Diamond, review the price and run `bun spikes/s3.ts lightsail-nano "$MAX_USDC_MICROS"` with a buyer-approved integer cap. The initial price is 10,000 micro-USDC and may change. The buyer verifies the explicit merchant against the product’s configured agent before signing. [Spike commands](../docs/spikes.md)

The purchase command resolves the ENS name on Sepolia, checks the native destination against its signed Hedera account, then signs a capped native transfer. Configure the buyer account and ECDSA key on the buyer's machine. The final argument is the maximum price in micro-USDC. The checkout checks the signed price against the oracle at the quoted block.

```sh
bun agent/src/main.ts buy feed.rentless.eth lightsail-nano 10000
```

The feed exposes `GET /status` and `GET /fixings/lightsail-nano`, `/fixings/lightsail-micro`, and `/fixings/azure-b1s`. It returns a 402 challenge with the negotiated fee payer and on-chain feed price. An unsettled, stale or unavailable fixing cannot produce a sale. Both the facilitator and Mirror Node must confirm the exact USDC debit and credit. The same payment returns the original fixing if the response was lost. The operator can recover confirmed orders from Mirror without resubmitting buyer payments.

## Inputs, decisions and books

A material change in the price set, financial position or available spending capacity triggers the model. A schema limits it to holding, topping up, repricing, migrating to cheaper compute or winding down. Every choice includes a reason and a rejected alternative. The agent first posts its proposal to HCS, simulates the selected contract call, journals its signed transaction before broadcast, then records the outcome. Contract roles, limits, migration economics and wind-down conditions still apply.

To buy an external input, configure a single independent vendor's HTTPS URL, Hedera account ID and per-purchase micro-USDC cap using `EXTERNAL_INPUT_URL`, `EXTERNAL_INPUT_PAYEE` and `EXTERNAL_INPUT_MAX_USD6`. This endpoint must sell observed machine utilization over x402 v2 Hedera exact and return JSON with a numeric `utilizationPct` from zero to 100 and an `observedAt` Unix timestamp within the past day. The agent requests it only for a pending decision with unspent external earnings. A new gross outside revenue balance permits at most one purchase. The buyer journals the frozen transfer and verifies its receipt against Mirror. The useable reading is passed to the model. A confirmed payment with a malformed or unavailable reading is recorded with its delivery status. An uncertain payment reserves its full price until Mirror confirms the debit or has indexed beyond its expiry. The model can use its other observations during vendor downtime. Leave these variables unset until a third-party provider is available.

AWS Lightsail Nano and Micro container prices use the current us-east-1 Linux on-demand hourly catalog. Azure B1s uses the eastus non-Windows consumption meter. Rentless multiplies each by 8,760 and rounds the result upward to one micro-USD. This is a continuous-operation annual estimate and excludes tax, discounts, add-ons and distinct monthly caps. [AWS Price List](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/price-changes.html) · [Azure Retail Prices](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices)

SQLite journals the original order, fixing, signed transaction and HCS outbox. HCS carries owner capital, verified sales, actual native USDC vendor rent, reinvestment and external input purchases. Inference lines use the provider's token counts and configured rates, denominated in USD. HashScan links to their HCS decision. The books scan all EVM calls from the agent, including manually signed token approvals. EVM receipt fees use billed gas and effective price converted to tinybar. Native and HCS fees use Mirror charges. Other outgoing native transfers are identified separately from known operating expenses. Each fee-reporting message links its own native fee record, which closes the books without an endless stream of fee messages. Sponsored HCS costs, endowment costs and agent-account costs have separate funding labels. Dollar and tinybar totals retain their own units. The simulated underlying is excluded from native USDC earnings and expenses. On holder exit, if the provider rejects the native asset transfer, `RentCreditedInShares` records the provider’s vault shares. The HCS ledger and dashboard show the credited share quantity alongside the nominal USD invoice as a noncash provider rent credit. Cash-paid rent and outside earnings exclude this credit. The provider can use standard `redeem` to withdraw to an eligible destination.

`bun agent/src/main.ts books` advances the Mirror transfer and rent event cursors. `flush` retries queued HCS messages. The outbox saves a native transaction ID before each HCS submission and verifies ambiguous submissions on Mirror before replacing expired ones. `decide` makes one decision and can incur model charges. `rent` catches up a missed period or books the next payment on a funded Diamond. The contracted schedule makes the actual offline payment.

## Keep the feed online

Run one Bun process and one writer for its account key and persistent database. Stop the service before starting manual publisher, decision or books commands against its database. The operating system releases the SQLite process lock after exit. Map an existing host's durable directory or Docker volume to `/data` and route an HTTPS Cloudflare Tunnel hostname on that host to HTTP port 8787. Configure `FEED_ORIGIN` with that external URL and set the same base URL in ENS. Keep the tunnel and the runner up for customers and judges. The offline-rent demonstration briefly stops the runner while leaving the Diamond funded.

```sh
docker build -t rentless-agent -f agent/Dockerfile .
docker volume create rentless-books
docker run --name rentless-agent --restart unless-stopped --env-file .env \
  -e NODE_ENV=production -e AGENT_DB=/data/rentless.sqlite -e PORT=8787 \
  --mount source=rentless-books,target=/data -p 127.0.0.1:8787:8787 rentless-agent
```

Back up the SQLite database using its backup facility or stop the service before copying the database and WAL files. The database holds signed transaction material. Keep it private. The Vercel web app reads the canonical contract and HCS independently. Pending public evidence includes a funded payment, an independent vendor's data, a deployed name, and a public feed URL.
