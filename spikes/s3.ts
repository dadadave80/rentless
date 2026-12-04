// S3 uses the operator's explicit merchant and cap before a Sepolia name exists.
import { purchase } from "../agent/src/buyer";
import { accountId, addr, required } from "../agent/src/config";
import { network, usdc } from "../agent/src/payments";
import { json } from "../agent/src/prices";
import { deployments } from "../generated/contracts";
import { isAddressEqual } from "viem";

const [sku, cap] = Bun.argv.slice(2);
if (!sku || !cap || !/^[1-9]\d*$/.test(cap))
  throw Error("Use bun spikes/s3.ts <SKU> <max USDC micros>");
const payTo = accountId("AGENT_ACCOUNT_ID"),
  mirror =
    process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
const merchant = (await json(
  new URL("/api/v1/accounts/" + payTo, mirror).href,
)) as { evm_address: string; account: string; deleted: boolean };
if (merchant.account !== payTo || merchant.deleted !== false)
  throw Error("Testnet merchant unavailable");
const recorded = deployments[296]?.address;
const diamond = addr(
  process.env.RENTLESS_DIAMOND_ADDRESS || recorded || "",
  "Rentless product Diamond",
);
if (recorded && !isAddressEqual(diamond, recorded))
  throw Error("Override differs from recorded Hedera deployment");
const result = await purchase(
  {
    payee: addr(merchant.evm_address, "merchant alias"),
    payTo,
    assetId: usdc,
    network,
    endpoint: required("FEED_ORIGIN"),
  },
  sku,
  BigInt(cap),
  diamond,
  true,
);
console.log(JSON.stringify(result, null, 2));
