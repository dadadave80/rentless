import { confirmed } from "./mirror-settlement";
import { validatePurchase, signPayment } from "./native";
import {
  createPublicClient,
  http,
  isAddressEqual,
  verifyTypedData,
  type Address,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { resolveAgent } from "../../identity/index";
import { rentlessAbi, deployments } from "../../generated/contracts";
import { accountId, addr, key } from "./config";
import {
  decode,
  isTransaction,
  network,
  type Quote,
  type Resource,
} from "./payments";
import { skus, machineId, typedFixing, type Fixing } from "./prices";

export async function buy(name: string, sku: string, limit: bigint) {
  if (!skus.some((s) => s === sku)) throw Error("Unknown SKU");
  const id = await resolveAgent(name, {
    sepoliaRpc: process.env.SEPOLIA_RPC_URL,
    hederaRpc: process.env.HEDERA_RPC_URL,
  });
  return {
    name,
    ...(await purchase(id, sku, limit, deployments[296]?.address)),
  };
}
export async function purchase(
  id: {
    payTo: string;
    payee: Address;
    assetId: string;
    network: string;
    endpoint: string;
  },
  sku: string,
  limit: bigint,
  canonical?: Address,
  local = false,
) {
  if (!skus.some((s) => s === sku)) throw Error("Unknown SKU");
  const chain = createPublicClient({
    chain: hederaTestnet,
    transport: http(process.env.HEDERA_RPC_URL),
  });
  if ((await chain.getChainId()) !== 296)
    throw Error("Expected Hedera testnet");
  if (canonical) {
    const config = await chain.readContract({
      address: canonical,
      abi: rentlessAbi,
      functionName: "configuration",
    });
    if (!isAddressEqual(config.agent, id.payee))
      throw Error("ENS payee does not match canonical Diamond agent");
  }
  const started = Math.floor(Date.now() / 1000);
  const endpoint = new URL(id.endpoint);
  if (
    endpoint.protocol !== "https:" &&
    !(
      local &&
      endpoint.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(endpoint.hostname)
    )
  )
    throw Error("ENS payment endpoint requires HTTPS");
  const url = new URL("fixings/" + sku, endpoint.href.replace(/\/*$/, "/"))
    .href;
  const get = (headers?: HeadersInit) =>
    fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  const challenge = await get();
  const header = challenge.headers.get("payment-required");
  if (challenge.status !== 402 || !header)
    throw Error("Missing x402 challenge");
  const { accepts, resource, x402Version } = decode(header) as {
    accepts: Quote[];
    resource: Resource;
    x402Version: number;
  };
  if (x402Version !== 2 || resource.url !== url || !Array.isArray(accepts))
    throw Error("Unexpected x402 resource");
  const offer = accepts.find(
    (a) => a.network === network && a.scheme === "exact",
  );
  if (!offer) throw Error("No Hedera testnet offer");
  validatePurchase(offer, id, limit);
  const payer = accountId("BUYER_ACCOUNT_ID");
  if (payer === offer.extra.feePayer || payer === offer.payTo)
    throw Error("Use a separate buyer account");
  const { proof, transactionId } = await signPayment(
    offer,
    resource,
    payer,
    key("BUYER_PRIVATE_KEY"),
  );
  let paid: Response | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      paid = await get({ "payment-signature": proof });
      if (paid.ok || (paid.status !== 409 && paid.status < 500)) break;
    } catch {
      /* Reuse the same native transfer on an ambiguous network result. */
    }
    if (attempt < 2) await Bun.sleep(1500);
  }
  if (!paid)
    throw Error(
      "Check the existing payment on HashScan before retrying: " +
        transactionId,
    );

  const response = paid.headers.get("payment-response");
  if (!paid.ok || !response)
    throw Error(
      "Purchase unsuccessful (HTTP " +
        paid.status +
        "). Check transaction " +
        transactionId +
        " before retrying",
    );
  const receipt = decode(response);
  if (
    receipt.success !== true ||
    receipt.payer !== payer ||
    receipt.network !== network ||
    !isTransaction(receipt.transaction) ||
    receipt.transaction !== transactionId
  )
    throw Error("Invalid settlement receipt");
  const fixing = (await paid.json()) as Fixing;
  const observed = fixing.observedAt;
  if (
    !Number.isSafeInteger(observed) ||
    observed > Math.floor(Date.now() / 1000) + 10 ||
    observed + 36 * 3600 < started
  )
    throw Error("Paid fixing is outside the oracle publication window");
  const mirror =
    process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
  if (
    !(await confirmed(
      { id: transactionId, tx: transactionId, payer, quote: offer },
      mirror,
    ))
  )
    throw Error(
      "Cannot verify this payment in the Hedera transfer record: " +
        transactionId,
    );
  const oracle = addr(fixing.oracle, "oracle");
  if (canonical && !isAddressEqual(oracle, canonical))
    throw Error("Unexpected oracle deployment");
  if (
    typeof fixing.blockNumber !== "string" ||
    !/^[0-9]{1,20}$/.test(fixing.blockNumber)
  )
    throw Error("Missing fixing evidence block");
  const blockNumber = BigInt(fixing.blockNumber);
  const [signer, latest, config] = await Promise.all([
    chain.readContract({
      address: oracle,
      blockNumber,
      abi: rentlessAbi,
      functionName: "publisher",
    }),
    chain.readContract({
      address: oracle,
      blockNumber,
      abi: rentlessAbi,
      functionName: "latestFixing",
      args: [machineId(sku)],
    }),
    chain.readContract({
      address: oracle,
      blockNumber,
      abi: rentlessAbi,
      functionName: "configuration",
    }),
  ]);
  if (
    !isAddressEqual(config.agent, id.payee) ||
    fixing.sku !== sku ||
    fixing.machineType !== machineId(sku) ||
    String(latest[0]) !== fixing.annualUsd6 ||
    Number(latest[1]) !== fixing.observedAt ||
    !(await verifyTypedData({
      address: signer,
      ...typedFixing(
        oracle,
        fixing.machineType,
        fixing.annualUsd6,
        fixing.observedAt,
      ),
      signature: fixing.signature,
    }))
  )
    throw Error("Paid fixing does not match its on-chain oracle or publisher");
  return { fixing, receipt };
}
