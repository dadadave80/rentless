import type { Settlement } from "./store";
const network = "hedera:testnet";
const usdc = "0.0.429274";
export function mirrorTx(id: string) {
  return id.replace("@", "-").replace(/\.(\d+)$/, "-$1");
}
// Give the indexer ten minutes beyond the transaction's last valid second.
export async function mirrorPastExpiry(mirror: string, expires: number) {
  if (!Number.isFinite(expires) || Date.now() / 1000 <= expires + 600)
    return false;
  const newest = await fetch(
    new URL("/api/v1/transactions?order=desc&limit=1", mirror),
    { redirect: "error", signal: AbortSignal.timeout(10000) },
  );
  if (!newest.ok) return false;
  const body = (await newest.json()) as {
    transactions: { consensus_timestamp: string }[];
  };
  return Number(body.transactions[0]?.consensus_timestamp) > expires + 600;
}
export type MirrorTx = {
  transaction_id: string;
  result: string;
  charged_tx_fee: number;
  nonce: number;
  scheduled: boolean;
  consensus_timestamp: string;
  token_transfers: { token_id: string; account: string; amount: number }[];
  transfers: { account: string; amount: number }[];
  name: string;
};
export function matches(receipt: MirrorTx, q: BaseQuote, payer: string) {
  if (
    q.asset !== usdc ||
    receipt.name !== "CRYPTOTRANSFER" ||
    receipt.result !== "SUCCESS" ||
    receipt.nonce !== 0 ||
    receipt.scheduled
  )
    return false;
  const net = new Map<string, bigint>();
  for (const t of receipt.token_transfers) {
    if (t.token_id !== usdc || !Number.isSafeInteger(t.amount)) return false;
    net.set(t.account, (net.get(t.account) ?? 0n) + BigInt(t.amount));
  }
  return (
    net.size === 2 &&
    net.get(q.payTo) === BigInt(q.amount) &&
    net.get(payer) === -BigInt(q.amount)
  );
}

type VerifiedOrder = {
  id: string;
  tx: string;
  payer: string;
  quote: BaseQuote;
};
type BaseQuote = { payTo: string; amount: string; asset: string };
export async function confirmed(
  order: VerifiedOrder,
  mirror: string,
): Promise<Settlement | undefined> {
  const result = await fetch(
    new URL("/api/v1/transactions/" + mirrorTx(order.tx), mirror),
    { redirect: "error", signal: AbortSignal.timeout(12000) },
  );
  if (result.status === 404) return;
  if (!result.ok) throw Error("Mirror settlement check unavailable");
  const body = (await result.json()) as { transactions: MirrorTx[] };
  if (
    body.transactions.some(
      (t) =>
        t.transaction_id === mirrorTx(order.tx) &&
        matches(t, order.quote, order.payer),
    )
  )
    return {
      network,
      success: true,
      transaction: order.tx,
      payer: order.payer,
    };
  return;
}
