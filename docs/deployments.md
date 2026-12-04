# Deployment record

| Surface | Public evidence |
|---|---|
| Next.js web app | [Production dashboard](https://rentless-compute.vercel.app). Anonymous checks returned HTTP 200 for the app, Hedera block 43,927,077 and three live AWS/Azure prices. The site and its public API routes were checked without credentials. |
| Hedera testnet, chain 296 | Product address awaiting a successful factory transaction and Sourcify verification. The paid feed, machine and schedule have no public receipts recorded yet. |
| HCS topic and earning account | Awaiting operator provisioning and public topic ID. |
| ENSv2, Ethereum Sepolia | Parent and child registration awaiting a funded registrar. The ENS registration and resolution rehearsal used an isolated Sepolia fork. |
| Outside sale and genuine paid input | Awaiting independent counterparties, confirmed transfers and HashScan evidence. |

`deployments.json` is the source for confirmed Rentless contract addresses. Refresh it with the generator documented in [the spike log](spikes.md). Local fixture hashes do not appear in the public manifest.
