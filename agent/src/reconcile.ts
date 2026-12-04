import { Transaction, TransferTransaction } from "@hiero-ledger/sdk";
import type { Store, Settlement } from "./store";
import {
  type Quote,
  type Payment,
  isAccount,
  network,
  saleId,
} from "./payments";
import { json } from "./prices";

import { confirmed, mirrorTx } from "./mirror-settlement";
type VerifiedOrder = { id: string; tx: string; payer: string; quote: Quote };
export async function recoverSales(
  store: Store,
  mirror: string,
  owners: ReadonlySet<string>,
) {
  const pending = store.db
    .query<{ body: string }, []>(
      "SELECT state.body FROM state JOIN sales ON sales.id=json_extract(state.body,'$.id') WHERE state.id LIKE 'settlement:%' AND sales.receipt IS NULL ORDER BY COALESCE(json_extract(state.body,'$.checked'),0) LIMIT 20",
    )
    .all();
  for (const { body } of pending) {
    const order = JSON.parse(body) as VerifiedOrder;
    const found = await confirmed(order, mirror);
    if (found) store.finishSale(order.id, found, order.quote.amount, owners);
    else store.set("settlement:" + order.tx, { ...order, checked: Date.now() });
  }
}
export async function settleDurably(
  store: Store,
  base: string,
  mirror: string,
  payment: Payment,
  q: Quote,
  onVerified: () => void,
): Promise<Settlement> {
  const native = Transaction.fromBytes(
    Buffer.from(payment.payload.transaction, "base64"),
  );
  if (
    !(native instanceof TransferTransaction) ||
    native.tokenTransfers.size !== 1
  )
    throw Error("Expected one native HTS transfer");
  const legs = native.tokenTransfers.get(q.asset);
  if (!legs || legs.size !== 2 || legs.get(q.payTo)?.toString() !== q.amount)
    throw Error("Transfer does not match quote");
  const debit = [...legs].find(
    ([, amount]) => BigInt(amount.toString()) === -BigInt(q.amount),
  );
  const payer = debit?.[0].toString();
  if (!isAccount(payer) || payer === q.extra.feePayer)
    throw Error("Missing buyer-funded USDC debit");
  const tx = native.transactionId?.toString();
  if (!tx || !tx.startsWith(q.extra.feePayer + "@"))
    throw Error("Wrong fee payer");
  const record = "settlement:" + tx,
    id = saleId(payment);
  const bound = () => {
    const prior = store.get<VerifiedOrder>(record);
    if (prior && prior.id !== id)
      throw Error("Transaction already bound to another order");
    return prior;
  };
  const prior = bound();
  if (prior) {
    const found = await confirmed(prior, mirror);
    if (found) return found;
  }
  const call = (method: string) =>
    json(base.replace(/\/$/, "") + "/" + method, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        x402Version: 2,
        paymentPayload: payment,
        paymentRequirements: q,
      }),
    });
  const verified = (await call("verify")) as {
    isValid: boolean;
    payer?: string;
  };
  if (
    verified.isValid !== true ||
    (verified.payer &&
      verified.payer !== payer &&
      verified.payer !== q.extra.feePayer)
  )
    throw Error("Facilitator rejected payment");
  const order: VerifiedOrder = { id, tx, payer, quote: q };
  store.db.transaction(() => {
    const existing = bound();
    if (existing && existing.payer !== order.payer)
      throw Error("Payer changed");
    store.set(record, order);
    onVerified();
  })();
  const result = (await call("settle")) as {
    success: boolean;
    network: string;
    transaction?: string;
    transactionId?: string;
  };
  if (
    result.success !== true ||
    result.network !== network ||
    ![tx, mirrorTx(tx)].includes(
      result.transaction ?? result.transactionId ?? "",
    )
  )
    throw Error("Settlement not confirmed");
  for (let retry = 0; retry < 4; retry++) {
    const receipt = await confirmed(order, mirror);
    if (receipt) return receipt;
    if (retry < 3) await Bun.sleep(600);
  }
  throw Error("Settlement awaits mirror confirmation");
}
