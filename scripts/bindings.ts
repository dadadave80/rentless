import { join } from "node:path";
import { type Address, getAddress, type Hash, isAddress } from "viem";

const root = join(import.meta.dir, "..");
const chains = [296];
const manifest = Bun.file(join(root, "deployments.json"));
const generated = Bun.file(join(root, "generated/contracts.ts"));

type Deployment = { address: Address; transactionHash: Hash };

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? Reflect.get(value, key)
    : undefined;
}

function isTxHash(value: unknown): value is Hash {
  return typeof value === "string" && /^0x[0-9a-f]{64}$/i.test(value);
}

export function diamondFromBroadcast(input: unknown, chainId: number) {
  if (field(input, "chain") !== chainId) {
    throw new Error(`Expected Foundry broadcast for chain ${chainId}`);
  }
  const address = field(field(field(input, "returns"), "diamond_"), "value");
  if (typeof address !== "string" || !isAddress(address)) {
    throw new Error("Foundry broadcast lacks its returned Diamond address");
  }
  return getAddress(address);
}

export function deploymentFromBroadcast(
  input: unknown,
  chainId: number,
): Deployment {
  const address = diamondFromBroadcast(input, chainId);
  const transactions = field(input, "transactions");
  const receipts = field(input, "receipts");
  if (Array.isArray(transactions)) {
    for (const tx of transactions) {
      if (field(tx, "contractName") !== "LatticeFactory") continue;
      const created = field(tx, "additionalContracts");
      const hash = field(tx, "hash");
      if (
        isTxHash(hash) &&
        Array.isArray(created) &&
        created.some((contract) => {
          const createdAddress = field(contract, "address");
          return (
            field(contract, "contractName") === "Lattice" &&
            typeof createdAddress === "string" &&
            createdAddress.toLowerCase() === address.toLowerCase()
          );
        })
      ) {
        if (
          !Array.isArray(receipts) ||
          !receipts.some(
            (receipt) =>
              field(receipt, "transactionHash") === hash &&
              field(receipt, "status") === "0x1",
          )
        ) {
          throw new Error(
            "Diamond factory transaction has no successful receipt",
          );
        }
        return { address, transactionHash: hash };
      }
    }
  }
  throw new Error(
    "No recorded factory transaction created the returned Diamond",
  );
}

async function foundryAbi(contract: string) {
  const json: unknown = await Bun.file(
    join(root, "out", `${contract}.sol`, `${contract}.json`),
  ).json();
  const abi = field(json, "abi");
  if (!Array.isArray(abi) || abi.length === 0) {
    throw new Error(`Foundry artifact has no ABI for ${contract}`);
  }
  return abi;
}

async function generate() {
  const deployments: Record<number, Deployment> = {};
  const recorded: unknown = await manifest.json();
  for (const chainId of chains) {
    const row = field(recorded, String(chainId));
    if (row === undefined) continue;
    const address = field(row, "address");
    const transactionHash = field(row, "transactionHash");
    if (
      typeof address !== "string" ||
      !isAddress(address) ||
      !isTxHash(transactionHash)
    ) {
      throw new Error(`Malformed deployment record for chain ${chainId}`);
    }
    deployments[chainId] = { address: getAddress(address), transactionHash };
  }

  const [mode, arg] = Bun.argv.slice(2);
  if (mode === "--record") {
    const chainId = Number(arg);
    if (!chains.includes(chainId))
      throw new Error("Record a supported testnet only");
    deployments[chainId] = deploymentFromBroadcast(
      await Bun.file(
        join(
          root,
          "broadcast/DeployRentless.s.sol",
          String(chainId),
          "run-latest.json",
        ),
      ).json(),
      chainId,
    );
    await Bun.write(manifest, `${JSON.stringify(deployments, null, 2)}\n`);
  } else if (mode && mode !== "--check") {
    throw new Error("Use --check or --record <testnet-chain-id>");
  }

  const artifacts = await Promise.all(
    [
      "IRentless",
      "IERC4626",
      "IERC1155",
      "IAccessControl",
      "IRateLimiter",
      "ICircuitBreaker",
    ].map(foundryAbi),
  );
  const unique = new Map<string, string>();
  for (const [index, abi] of artifacts.entries()) {
    for (const entry of abi) {
      if (index >= 3 && entry.type !== "error") continue;
      const key = JSON.stringify([
        entry.type,
        entry.name,
        entry.inputs?.map((p: { type: string }) => p.type),
      ]);
      if (!unique.has(key)) unique.set(key, JSON.stringify(entry));
    }
  }
  const output =
    "// Generated from Foundry artifacts. Run bun run bindings.\n" +
    'import type { Abi, Address, Hash } from "viem";\n\n' +
    "export const rentlessAbi = [\n  " +
    [...unique.values()].join(",\n  ") +
    "\n] as const satisfies Abi;\n\n" +
    "export const deployments: Readonly<Partial<Record<number, { address: Address; transactionHash: Hash }>>> = " +
    `${JSON.stringify(deployments, null, 2)};\n`;

  if (mode === "--check") {
    if (!(await generated.exists()) || (await generated.text()) !== output) {
      throw new Error(
        "Generated contract bindings are stale. Run bun run bindings.",
      );
    }
  } else {
    await Bun.write(generated, output);
  }
}

if (import.meta.main) await generate();
