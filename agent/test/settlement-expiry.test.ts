import { expect, spyOn, test } from "bun:test";
import { recoverSales } from "../src/reconcile";
import { makeQuote } from "../src/payments";
import type { Fixing } from "../src/prices";
import { Store } from "../src/store";

test("the seller retires unpaid orders only after Mirror catches up and still credits late-indexed sales", async () => {
  const db = new Store(":memory:");
  const quote = makeQuote(1000n, "0.0.20", "0.0.30");
  const tx = "0.0.30@1700000000.000000001";
  const key = "settlement:" + tx;
  const order = { id: "order", tx, payer: "0.0.10", quote };
  db.saveSale(order.id, "proof", {} as Fixing, quote);
  db.set(key, order);
  let watermark = 1700000001;
  let receiptQueries = 0;
  let deliverOnQuery = -1;
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.searchParams.get("order") === "desc")
          return Response.json({
            transactions: [{ consensus_timestamp: String(watermark) }],
          });
        if (++receiptQueries !== deliverOnQuery)
          return new Response(null, { status: 404 });
        return Response.json({
          transactions: [
            {
              name: "CRYPTOTRANSFER",
              result: "SUCCESS",
              nonce: 0,
              scheduled: false,
              transaction_id: "0.0.30-1700000000-000000001",
              token_transfers: [
                { token_id: quote.asset, account: order.payer, amount: -1000 },
                { token_id: quote.asset, account: quote.payTo, amount: 1000 },
              ],
            },
          ],
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  const recover = () => recoverSales(db, "https://mirror.example", new Set());
  try {
    await recover();
    expect(db.get<{ expired?: boolean }>(key)?.expired).toBeFalsy();
    watermark += 1000;
    await recover();
    const checked = receiptQueries;
    await recover();
    expect(receiptQueries).toBe(checked);
    expect(db.get<{ expired?: boolean }>(key)?.expired).toBe(true);
    expect(db.grossRevenue()).toBe(0n);
    db.set(key, order);
    deliverOnQuery = receiptQueries + 2;
    await recover();
    await recover();
    expect(db.returnedSale(order.id)?.receipt.transaction).toBe(tx);
    expect(db.grossRevenue()).toBe(1000n);
  } finally {
    mock.mockRestore();
    db.db.close();
  }
});
