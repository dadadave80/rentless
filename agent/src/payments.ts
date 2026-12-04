import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { skus, type Sku, type Fixing } from "./prices";
import { Store, type Settlement } from "./store";

export const network = "hedera:testnet";
export const usdc = "0.0.429274";
export const isAccount = (id: unknown): id is string =>
  typeof id === "string" && /^0\.0\.[1-9]\d*$/.test(id);
export const isTransaction = (tx: unknown): tx is string =>
  typeof tx === "string" && /^0\.0\.\d+[@-]\d{9,12}[.-]\d{1,9}$/.test(tx);
export function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64");
}
export function decode(value: string) {
  if (value.length > 64_000) throw Error("Payment header too large");
  return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
}
export type Quote = {
  scheme: "exact";
  network: typeof network;
  asset: typeof usdc;
  payTo: string;
  amount: string;
  maxTimeoutSeconds: number;
  extra: { feePayer: string };
};
export type Resource = { url: string; description: string; mimeType: string };
export type Payment = {
  x402Version: 2;
  resource: Resource;
  accepted: Quote;
  payload: { transaction: string };
};
type Supported = {
  kinds: {
    x402Version: number;
    scheme: string;
    network: string;
    extra?: { feePayer?: string; assetTransferMethods?: string[] };
  }[];
};
export function facilitatorFeePayer(response: Supported) {
  const supported = response.kinds.find(
    (k) =>
      k.x402Version === 2 &&
      k.scheme === "exact" &&
      k.network === network &&
      (!k.extra?.assetTransferMethods ||
        k.extra.assetTransferMethods.includes("cryptoTransfer")),
  );
  if (!isAccount(supported?.extra?.feePayer))
    throw Error("Facilitator lacks testnet cryptoTransfer support");
  return supported.extra.feePayer;
}
export function makeQuote(
  amount: bigint,
  payTo: string,
  feePayer: string,
): Quote {
  if (amount <= 0n || !isAccount(payTo) || !isAccount(feePayer))
    throw Error("Invalid payment requirements");
  return {
    scheme: "exact",
    network,
    asset: usdc,
    payTo,
    amount: String(amount),
    maxTimeoutSeconds: 120,
    extra: { feePayer },
  };
}
type SaleDeps = {
  store: Store;
  origin: string;
  owners: Set<string>;
  topic: string;
  quote: () => Promise<Quote>;
  fixing: (sku: Sku) => Promise<Fixing | undefined>;
  settle: (
    payment: Payment,
    quote: Quote,
    onVerified: () => void,
  ) => Promise<Settlement>;
};
export const saleId = (p: Payment) =>
  createHash("sha256")
    .update(p.resource.url + "\n" + p.payload.transaction)
    .digest("hex");
export function feed(deps: SaleDeps) {
  const running = new Set<string>();
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (request.method !== "GET")
      return new Response(null, { status: 405, headers: { allow: "GET" } });
    if (path === "/status") return Response.json({ skus, topic: deps.topic });
    const sku = skus.find((s) => path === "/fixings/" + s);
    if (!sku) return new Response("Unknown resource", { status: 404 });
    const resource: Resource = {
      url: new URL(path.slice(1), deps.origin.replace(/\/*$/, "/")).href,
      description: "Signed annual cloud compute price for " + sku,
      mimeType: "application/json",
    };
    const proof = request.headers.get("payment-signature");
    const delivered = (sale: { fixing: Fixing; receipt: Settlement }) =>
      Response.json(sale.fixing, {
        headers: {
          "payment-response": encode(sale.receipt),
          "cache-control": "private, no-store",
        },
      });
    let payment: Payment | undefined;
    if (proof) {
      try {
        payment = decode(proof) as Payment;
      } catch {
        return new Response("Malformed payment header", { status: 400 });
      }
      if (
        !payment ||
        payment.x402Version !== 2 ||
        payment.resource?.url !== resource.url ||
        typeof payment.payload?.transaction !== "string"
      )
        return new Response("Invalid payment envelope", { status: 400 });
    }
    const id = payment ? saleId(payment) : undefined;
    if (id) {
      const prev = deps.store.returnedSale(id);
      if (prev) return delivered(prev);
    }
    const pending = id ? deps.store.pendingSale(id) : undefined;
    const [quote, fixing] = pending
      ? ([pending.quote, pending.fixing] as const)
      : await Promise.all([deps.quote(), deps.fixing(sku)]);
    if (!fixing)
      return new Response("A fresh confirmed fixing is unavailable", {
        status: 503,
      });
    const challenge = { x402Version: 2, resource, accepts: [quote] };
    const required = () =>
      Response.json(challenge, {
        status: 402,
        headers: {
          "payment-required": encode(challenge),
          "cache-control": "no-store",
        },
      });
    if (
      !payment ||
      !id ||
      !proof ||
      !isDeepStrictEqual(payment.accepted, quote)
    )
      return required();
    if (running.has(id))
      return new Response("This payment is settling", { status: 409 });
    running.add(id);
    try {
      const prepare = () => deps.store.saveSale(id, proof, fixing, quote);
      const receipt = await deps.settle(payment, quote, prepare);
      if (
        receipt.success !== true ||
        receipt.network !== network ||
        !isAccount(receipt.payer) ||
        !isTransaction(receipt.transaction)
      )
        throw Error("Unconfirmed settlement");
      prepare();
      deps.store.finishSale(id, receipt, quote.amount, deps.owners);
      return delivered(deps.store.returnedSale(id)!);
    } finally {
      running.delete(id);
    }
  };
}
