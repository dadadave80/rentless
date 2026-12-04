# 0001 · Rentless stack

Accepted on 4 December 2026. The From Scratch repository uses Foundry at the root, the owner’s pinned Lattice dev submodule, a strict Next.js/Bun/viem/wagmi web workspace and a separate Bun agent.

Hedera testnet hosts the treasury, ERC-1155 machine claims and ERC-4626 vault. Native test USDC is the settlement asset. HSS can execute the next rent without the web app or price agent. Mirror Node reads HCS and chain receipts. Ethereum Sepolia hosts ENSv2 discovery. These choices serve the Hedera and ENS entries without a cross-chain bridge. Simulated yield is separately funded. A test provider receives token rent.

Vercel serves the public app. A stable Bun host needs an HTTPS origin and durable storage. A Vercel daemon alone provides neither a public feed endpoint nor persistent SQLite. The operator can use an existing disk-backed machine with a Cloudflare hostname. GitHub Actions runs build and test jobs. The repo has no mainnet deployment path or hosted subgraph.

The canonical planning documents live in the owner’s external specifications directory. The owner authorized submission copies of SPEC.md, ARCHITECTURE.md, PLAN.md and DESIGN.md at the repository root.
