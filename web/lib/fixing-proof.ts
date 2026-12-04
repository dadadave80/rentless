import {
  createPublicClient,
  http,
  isAddressEqual,
  verifyTypedData,
  type Address,
  type Hex,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { machineId, typedFixing, type Sku } from "../../agent/src/prices";
import { deployments, rentlessAbi } from "../../generated/contracts";
import { record } from "./statement";
export function validFixing(
  f: unknown,
  sku: Sku,
  oracle: Address,
  now: number,
): f is {
  oracle: Address;
  machineType: Hex;
  blockNumber: string;
  annualUsd6: string;
  observedAt: number;
  signature: Hex;
} {
  return (
    record(f) &&
    f.v === 1 &&
    f.kind === "fixing" &&
    f.sku === sku &&
    f.machineType === machineId(sku) &&
    typeof f.oracle === "string" &&
    f.oracle.toLowerCase() === oracle.toLowerCase() &&
    typeof f.blockNumber === "string" &&
    /^[1-9]\d{0,19}$/.test(f.blockNumber) &&
    typeof f.annualUsd6 === "string" &&
    /^[1-9]\d{0,38}$/.test(f.annualUsd6) &&
    typeof f.observedAt === "number" &&
    Number.isSafeInteger(f.observedAt) &&
    f.observedAt > 0 &&
    f.observedAt <= now &&
    now - f.observedAt <= 36 * 3600 &&
    typeof f.signature === "string" &&
    /^0x[\da-f]{130}$/i.test(f.signature)
  );
}
export async function verifyFixing(f: unknown, sku: Sku, payee: Address) {
  const oracle = deployments[296]?.address;
  const client = createPublicClient({
    chain: hederaTestnet,
    transport: http(process.env.HEDERA_RPC_URL, {
      timeout: 6000,
      retryCount: 0,
    }),
  });
  const [chain, tip] = await Promise.all([
    client.getChainId(),
    client.getBlock(),
  ]);
  if (
    !oracle ||
    chain !== 296 ||
    !validFixing(f, sku, oracle, Number(tip.timestamp)) ||
    BigInt(f.blockNumber) > tip.number
  )
    return false;
  const at = {
    address: oracle,
    abi: rentlessAbi,
    blockNumber: BigInt(f.blockNumber),
  } as const;
  const [signer, latest, config] = await Promise.all([
    client.readContract({ ...at, functionName: "publisher" }),
    client.readContract({
      ...at,
      functionName: "latestFixing",
      args: [f.machineType],
    }),
    client.readContract({ ...at, functionName: "configuration" }),
  ]);
  return (
    isAddressEqual(config.agent, payee) &&
    latest[0] === BigInt(f.annualUsd6) &&
    latest[1] === BigInt(f.observedAt) &&
    verifyTypedData({
      address: signer,
      ...typedFixing(oracle, f.machineType, f.annualUsd6, f.observedAt),
      signature: f.signature,
    })
  );
}
