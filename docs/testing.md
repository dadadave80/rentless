# Verification

Clone recursively or run `git submodule update --init --recursive`. Use Bun 1.4.5 and Foundry 1.10.1. From the repository root, run `bun install --frozen-lockfile`, then `bun run check` for formatting, artifact integrity, strict typing and both test suites. `bun run build` also compiles the production site. A successful install enables the same fast gate on commit. CI reports changes to existing tests in the PR summary and builds and smoke-tests the agent container. The web build checks the pinned Sepolia manifest against the current ENS deployment documentation.

`forge test -vv` exercises the real Lattice factory and Diamond with local system-service doubles. For an individual Solidity case, pass `--match-test <name>`. A local pass does not establish HSS callback delivery, native USDC association, paid facilitator settlement, live ENS ownership or public agent availability. The five network checks and receipt requirements are in [the spike log](spikes.md).
