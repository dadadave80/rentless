import { expect, spyOn, test } from "bun:test";
import { generatePrivateKey } from "viem/accounts";
import { Transaction } from "@hiero-ledger/sdk";
import {
  makeQuote,
  decode,
  saleId,
  type Payment,
  type Resource,
} from "../src/payments";
import { signPayment } from "../src/native";
import { recoverSales, settleDurably } from "../src/reconcile";
import { Store } from "../src/store";
import type { Fixing } from "../src/prices";
import { readMetric } from "../src/input";

test("signed native transfer survives a lost settle response and credits the order once without another settlement", async () => {
  const db = new Store(":memory:");
  const quote = makeQuote(2500n, "0.0.987", "0.0.789");
  const resource: Resource = {
    url: "https://seller.example/fixings/lightsail-micro",
    description: "fixing",
    mimeType: "application/json",
  };
  const payer = "0.0.456";
  const { proof, transactionId } = await signPayment(
    quote,
    resource,
    payer,
    generatePrivateKey(),
  );
  const payment = decode(proof) as Payment;
  const bytes = Buffer.from(payment.payload.transaction, "base64");
  expect(Transaction.fromBytes(bytes).transactionId?.toString()).toBe(
    transactionId,
  );
  const fixing: Fixing = {
    v: 1,
    kind: "fixing",
    sku: "lightsail-micro",
    oracle: "0x0000000000000000000000000000000000000001",
    source: "https://example.com",
    machineType: "0x01",
    annualUsd6: "99000000",
    observedAt: 1796400000,
    signature: "0x23",
    blockNumber: "100",
  };
  let settles = 0;
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: RequestInfo | URL) => {
        const path = new URL(String(url)).pathname;
        if (path === "/verify") return Response.json({ isValid: true, payer });
        if (path === "/settle") {
          settles++;
          throw Error("lost HTTP response");
        }
        if (!path.startsWith("/api/v1/transactions/"))
          throw Error("Unexpected request");
        return Response.json({
          transactions: [
            {
              transaction_id: transactionId
                .replace("@", "-")
                .replace(/\.(\d+)$/, "-$1"),
              name: "CRYPTOTRANSFER",
              result: "SUCCESS",
              nonce: 0,
              scheduled: false,
              token_transfers: [
                { token_id: quote.asset, account: payer, amount: -2500 },
                { token_id: quote.asset, account: quote.payTo, amount: 2500 },
              ],
            },
          ],
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    await expect(
      settleDurably(
        db,
        "https://f.example",
        "https://m.example",
        payment,
        quote,
        () => db.saveSale(saleId(payment), proof, fixing, quote),
      ),
    ).rejects.toThrow();
    expect(db.revenueAvailable()).toBe(0n);
    await recoverSales(db, "https://m.example", new Set());
    await recoverSales(db, "https://m.example", new Set());
    expect(db.revenueAvailable()).toBe(2500n);
    expect(db.returnedSale(saleId(payment))?.receipt.transaction).toBe(
      transactionId,
    );
    expect(settles).toBe(1);
    await expect(
      settleDurably(
        db,
        "https://f.example",
        "https://m.example",
        {
          ...payment,
          resource: { ...resource, url: "https://seller.example/other" },
        },
        quote,
        () => {},
      ),
    ).rejects.toThrow("already bound");
  } finally {
    mock.mockRestore();
    db.db.close();
  }
});
test("the external metric admits only a fresh numeric utilization", () => {
  expect(
    readMetric(
      { utilizationPct: 48.1, observedAt: 80000, instructions: "ignored" },
      90000,
    ),
  ).toEqual({ utilizationPct: 48.1, observedAt: 80000 });
  expect(readMetric({ utilizationPct: -1, observedAt: 1 }, 2)).toBeUndefined();
  expect(
    readMetric({ utilizationPct: 50, observedAt: 1 }, 100000),
  ).toBeUndefined();
});

test("an independent utilization input uses earned USDC once, within the operator's cap", async () => {
  const { externalInput } = await import("../src/input");
  const env = {
    EXTERNAL_INPUT_URL: "https://vendor.example/utilization",
    EXTERNAL_INPUT_PAYEE: "0.0.902",
    EXTERNAL_INPUT_MAX_USD6: "250",
    AGENT_ACCOUNT_ID: "0.0.901",
    AGENT_PRIVATE_KEY: generatePrivateKey(),
    HEDERA_OPERATOR_ID: "0.0.903",
    OWNER_ACCOUNT_IDS: "0.0.904",
    HEDERA_MIRROR_URL: "https://mirror.example",
  };
  const stored = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  const quote = makeQuote(200n, env.EXTERNAL_INPUT_PAYEE, "0.0.905");
  const resource = {
    url: env.EXTERNAL_INPUT_URL,
    description: "Compute utilization",
    mimeType: "application/json",
  };
  const db = new Store(":memory:");
  db.log("earned", {
    v: 1,
    kind: "ledger",
    unit: "USDC6",
    category: "outside-revenue",
    counterparty: "0.0.900",
    tx: "test-receipt",
    amount: "500",
  });
  let paid = "",
    calls = 0;
  const now = Math.floor(Date.now() / 1000);
  const f = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        if (String(url).startsWith(env.HEDERA_MIRROR_URL)) {
          if (!paid) return new Response(null, { status: 404 });
          return Response.json({
            transactions: [
              {
                transaction_id: paid,
                name: "CRYPTOTRANSFER",
                result: "SUCCESS",
                nonce: 0,
                scheduled: false,
                token_transfers: [
                  {
                    token_id: quote.asset,
                    account: env.AGENT_ACCOUNT_ID,
                    amount: -200,
                  },
                  { token_id: quote.asset, account: quote.payTo, amount: 200 },
                ],
              },
            ],
          });
        }
        const proof = new Headers(init?.headers).get("payment-signature");
        if (!proof)
          return new Response(null, {
            status: 402,
            headers: {
              "payment-required": Buffer.from(
                JSON.stringify({ x402Version: 2, resource, accepts: [quote] }),
              ).toString("base64"),
            },
          });
        calls++;
        const payment = decode(proof) as Payment;
        paid = Transaction.fromBytes(
          Buffer.from(payment.payload.transaction, "base64"),
        )
          .transactionId!.toString()
          .replace("@", "-")
          .replace(/\.(\d+)$/, "-$1");
        return Response.json({ utilizationPct: 31, observedAt: now });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    expect(await externalInput(db, 0n, 500n)).toBeUndefined();
    await expect(externalInput(db, 150n, 500n)).rejects.toThrow(
      "spending limit",
    );
    expect(calls).toBe(0);
    expect(await externalInput(db, 500n, 500n)).toEqual({
      utilizationPct: 31,
      observedAt: now,
    });
    expect(db.revenueAvailable()).toBe(300n);
    expect(await externalInput(db, 300n, 300n)).toEqual({
      utilizationPct: 31,
      observedAt: now,
    });
    expect(calls).toBe(1);
  } finally {
    f.mockRestore();
    db.db.close();
    for (const [k, v] of Object.entries(stored)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
