# Rentless

Run `bun install --frozen-lockfile`, `bun run check`, and `bun run build`. Use `git submodule update --init --recursive` after cloning.

Keep specifications, implementation and design plans outside Git under `~/.codex/specs/`. Use descriptive conventional branch names. Give Solidity function inputs a leading underscore and named returns a trailing underscore. Preserve Lattice as a pinned dependency. Public contract writes belong on Hedera testnet (296), and ENS writes belong on Sepolia (11155111).
