import { accountId, key, owners, positive } from "./config";
import { signPayment, validatePurchase } from "./native";
import { decode, network, usdc, type Quote, type Resource } from "./payments";
import { confirmed } from "./mirror-settlement";
import { Store } from "./store";

type Metric = { utilizationPct: number; observedAt: number };
type Purchase = {
  id: string;
  url: string;
  generation: string;
  quote: Quote;
  tx: string;
  payer: string;
  proof: string;
  metric?: Metric;
};
export function readMetric(value: unknown, now: number): Metric | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as Record<string, unknown>;
  if (
    typeof v.utilizationPct === "number" &&
    Number.isFinite(v.utilizationPct) &&
    v.utilizationPct >= 0 &&
    v.utilizationPct <= 100 &&
    typeof v.observedAt === "number" &&
    Number.isSafeInteger(v.observedAt) &&
    v.observedAt <= now &&
    now - v.observedAt <= 86400
  )
    return { utilizationPct: v.utilizationPct, observedAt: v.observedAt };
}

async function fetchMetric(response: Response) {
  if (!response.ok || !response.body) return;
  const reader = response.body.getReader();
  let bytes = 0;
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 2048) return;
      text += decoder.decode(part.value, { stream: true });
    }
    return readMetric(
      JSON.parse(text + decoder.decode()),
      Math.floor(Date.now() / 1000),
    );
  } catch {
    return;
  } finally {
    await reader.cancel();
  }
}

export async function externalInput(
  store: Store,
  available: bigint,
  balance: bigint,
) {
  const configured = process.env.EXTERNAL_INPUT_URL;
  if (!configured) return;
  const url = new URL(configured);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw Error("Expected a trusted public HTTPS input endpoint");
  const payTo = accountId("EXTERNAL_INPUT_PAYEE");
  if (owners().has(payTo))
    throw Error("External input provider must be independent");
  const max = positive("EXTERNAL_INPUT_MAX_USD6"),
    payer = accountId("AGENT_ACCOUNT_ID");
  const mirror =
    process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
  const generation = String(store.grossRevenue());
  const last = store.get<Purchase>("input:last");
  if (last?.generation === generation)
    return readMetric(last.metric, Math.floor(Date.now() / 1000));
  const get = (headers?: HeadersInit) =>
    fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
  let pending = store.get<Purchase>("input:pending");
  if (!pending) {
    if (available <= 0n || balance <= 0n) return;
    const response = await get();
    const header = response.headers.get("payment-required");
    if (response.status !== 402 || !header)
      throw Error("Trusted input did not challenge for x402");
    const { resource, accepts, x402Version } = decode(header) as {
      resource: Resource;
      accepts: Quote[];
      x402Version: number;
    };
    if (
      x402Version !== 2 ||
      resource.url !== url.href ||
      !Array.isArray(accepts)
    )
      throw Error("Invalid external input challenge");
    const quote = accepts.find(
      (q) =>
        q.network === network &&
        q.scheme === "exact" &&
        q.asset === usdc &&
        q.payTo === payTo,
    );
    if (!quote) throw Error("No approved testnet input offer");
    const cap = [max, available, balance].reduce((a, b) => (a < b ? a : b));
    validatePurchase(quote, { payTo, assetId: usdc, network }, cap);
    const { proof, transactionId } = await signPayment(
      quote,
      resource,
      payer,
      key("AGENT_PRIVATE_KEY"),
    );
    pending = {
      url: url.href,
      id: "input:" + transactionId,
      generation,
      quote,
      tx: transactionId,
      payer,
      proof,
    };
    store.set("input:pending", pending);
  }
  if (
    pending.url !== url.href ||
    pending.quote.payTo !== payTo ||
    pending.payer !== payer
  )
    throw Error("Resolve the pending vendor payment before changing provider");
  return completeInput(store, pending, mirror, true);
}

export async function recoverInput(store: Store, mirror: string) {
  const pending = store.get<Purchase>("input:pending");
  if (pending) await completeInput(store, pending, mirror, false);
}
async function completeInput(
  store: Store,
  pending: Purchase,
  mirror: string,
  allowBroadcast: boolean,
) {
  let found = await confirmed(pending, mirror);
  const expires =
    Number(pending.tx.split("@")[1]?.split(".")[0]) +
    pending.quote.maxTimeoutSeconds;
  const configured =
    pending.url === process.env.EXTERNAL_INPUT_URL &&
    pending.quote.payTo === process.env.EXTERNAL_INPUT_PAYEE;
  if (
    configured &&
    !pending.metric &&
    (found || (allowBroadcast && Date.now() / 1000 < expires))
  ) {
    const response = await fetch(pending.url, {
      headers: { "payment-signature": pending.proof },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }).catch(() => undefined);
    if (response) {
      const metric = await fetchMetric(response);
      if (metric) {
        pending.metric = metric;
        store.set("input:pending", pending);
      }
    }
    found = found ?? (await confirmed(pending, mirror));
  }
  if (!found) {
    if (Number.isFinite(expires) && Date.now() / 1000 > expires + 600) {
      const newest = await fetch(
        new URL("/api/v1/transactions?order=desc&limit=1", mirror),
        { redirect: "error", signal: AbortSignal.timeout(10000) },
      );
      if (newest.ok) {
        const body = (await newest.json()) as {
          transactions: { consensus_timestamp: string }[];
        };
        if (
          Number(body.transactions[0]?.consensus_timestamp) > expires + 600 &&
          !(await confirmed(pending, mirror))
        ) {
          store.db.transaction(() => {
            store.set("input:last", {
              ...pending,
              metric: undefined,
              status: "expired",
            });
            store.set("input:pending", null);
          })();
        }
      }
    }
    return;
  }
  store.db.transaction(() => {
    store.log(pending.id, {
      v: 1,
      kind: "ledger",
      category: "data-input",
      unit: "USDC6",
      amount: pending.quote.amount,
      counterparty: pending.quote.payTo,
      tx: pending.tx,
      delivery: pending.metric ? "received" : "unavailable",
    });
    store.set("input:last", pending);
    store.set("input:pending", null);
  })();
  return readMetric(pending.metric, Math.floor(Date.now() / 1000));
}
