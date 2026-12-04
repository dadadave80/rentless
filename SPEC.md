# Rentless product specification

A buyer starts with an ENS name and a maximum spend. It discovers the seller, pays in testnet USDC and receives a verifiable compute price. The seller decides how to use its earnings. Endowed machines keep paying their provider through Hedera even when the seller process is stopped.

## Economic contract

A fixing quotes the annual nominal USD cost for one region, size and billing model. Prices and test USDC use six decimals. There are 365 days in the financial year. For an annual cost C, annual simulation rate r and mint buffer k, the required principal is ceil(k × C / r). A $60 annual machine at 5% and 1.2× requires $1,440. Health is current redeemable position value times r divided by the current annual price. Healthy starts at k, watch starts at 1.0 and underfunded is below 1.0. A simple zero-yield runway in years is V/C. A machine holder can exit. The agent can close a position below 0.5 only with proceeds returned to the holder. All example dollars are illustrations.

Only actual backing in a separate reserve can be paid as simulated yield. If the reserve is empty, rents draw on the machine’s principal. A token payment to a test provider simulates a bill. Neither quantity represents realized financial returns or a cloud invoice. Quote and mint use conservative integer rounding, a fresh signed price and a buyer-specified principal ceiling.

## Acceptance

| Audience and criterion | Product behavior | Required evidence |
|---|---|---|
| Finalists, first ten seconds | A visitor can identify what is sold, what keeps rent running and where to get a fixing. | Public, wallet-free first load and one visible buying action. |
| Smartest DeFi, autonomous action | Anthropic sees health, live prices, verified revenue and spend capacity, weighs multiple actions and chooses a bounded write. | Input, alternative, rationale, confirmed Hedera transaction and HCS decision. |
| Smartest DeFi, guardrails and audit | The agent may use confirmed earned revenue under a contract cap. The owner controls economic terms. | A rejected oversized simulation, a confirmed permitted write, and a receipt link with resulting health. |
| Most Profitable, earn and spend | One agent account earns from an unaffiliated buyer and pays for a genuine input. | Two independent receipts and native account IDs, an identified input and evidence it was used. |
| Most Profitable, books | Separate capital, arm’s-length revenue, input/compute/network costs and reinvestment. Distinguish billed USD, test USDC and tinybar. | Period, unit, counterparty, signed HCS topic, HashScan links and a reconciliation. No fabricated fiat conversion. |
| ENSv2, identity | A registered parent and child on Sepolia publish context, an endpoint, preferred token and a consented account. | Universal Resolver reads, decoded preference, verified name-bound signature and Hedera alias match. |
| ENSv2, buying by name | Browser and Bun client learn endpoint and recipient from ENS, enforce the user's spend ceiling and validate the fixing. | 402, wallet approval, confirmed 200, working public demo reached without a preloaded endpoint or recipient. |
| Offline rent | A booked contract call pays a period and books its successor. | Two distinct network executions, increasing due times, provider transfers, schedule IDs and server stop/start times. |
| Submission | Public source, testnet contract addresses, source verification, original design, disclosed Lattice pin, accurate video and human contribution. | Green main CI, accessible site, ≤4 minute human-narrated recording and public receipts. |

Smartest DeFi and ENS are the primary partner targets. Most Profitable depends on external counterparties. Additional identity/swap/lending integrations follow only after these gates pass. No mainnet deployments, Uniswap side leg, or subgraph is part of this release.
