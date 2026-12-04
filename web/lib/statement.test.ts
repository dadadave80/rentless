import { test, expect } from "bun:test";
import {
  auditRow,
  units,
  transactionLink,
  hasFreshFixing,
  zeroYieldRunway,
  type Machine,
  type OracleRow,
} from "./statement";
const message = {
  v: 1,
  kind: "ledger",
  category: "outside-revenue",
  amount: "10005",
  unit: "USDC6",
  tx: "0.0.123@1796401234.12345",
  counterparty: "0.0.777",
  id: "sale/A",
};
const envelope = (data: unknown) => ({
  payer_account_id: "0.0.234",
  sequence_number: 12,
  consensus_timestamp: "1796401234.000001",
  message: Buffer.from(JSON.stringify(data)).toString("base64"),
});
test("requires the configured topic submit payer and a supported ledger event", () => {
  expect(auditRow(envelope(message), "0.0.234")?.title).toBe(
    "External revenue",
  );
  expect(
    auditRow(envelope({ ...message, category: "owner-capital" }), "0.0.234")
      ?.title,
  ).toBe("Owner capital");
  expect(auditRow(envelope(message), "0.0.1")).toBeNull();
  expect(
    auditRow(envelope({ ...message, amount: "3e9" }), "0.0.234"),
  ).toBeNull();
  expect(
    auditRow(envelope({ ...message, category: "__proto__" }), "0.0.234"),
  ).toBeNull();
  expect(
    auditRow(
      envelope({ ...message, tx: "https://elsewhere.test/" }),
      "0.0.234",
    ),
  ).toBeNull();
});
test("retains the smallest micropayments and links only real transaction ID formats", () => {
  expect(units("1")).toBe("0.000001");
  expect(units("1440000000")).toBe("1,440");
  expect(transactionLink(message.tx)).toContain(
    "hashscan.io/testnet/transaction",
  );
  expect(transactionLink("javascript:void(0)")).toBeUndefined();
});

import { rentQuery } from "./snapshot";
test("topic-filtered Mirror Node requests search a bounded seven-day interval", () => {
  const now = 1796400000;
  const query = rentQuery("1", now);
  expect(query.getAll("timestamp")).toEqual([
    "gte:" + String(now - 604799),
    "lte:" + now,
  ]);
  expect(query.get("topic1")).toBe("0x" + "0".repeat(63) + "1");
});

const nowSeconds = 1796400000;
const nano: OracleRow = {
  sku: "lightsail-nano",
  annual: "100000000",
  observed: nowSeconds,
  principal: null,
};
test("checkout needs a confirmed positive oracle price no more than 36 hours old", () => {
  expect(hasFreshFixing(undefined, nowSeconds)).toBe(false);
  expect(hasFreshFixing([], nowSeconds)).toBe(false);
  for (const changed of [
    { annual: null },
    { annual: "0" },
    { observed: null },
    { observed: nowSeconds + 1 },
    { observed: nowSeconds - 36 * 3600 - 1 },
  ])
    expect(hasFreshFixing([{ ...nano, ...changed }], nowSeconds)).toBe(false);
  expect(
    hasFreshFixing([{ ...nano, observed: nowSeconds - 36 * 3600 }], nowSeconds),
  ).toBe(true);
});
test("underfunded runway uses its position value and its own SKU, with exact integer arithmetic", () => {
  const m: Machine = {
    id: "1",
    sku: "azure-b1s",
    value: "25000000",
    health: "999999999999999999",
    due: nowSeconds,
    schedule: null,
  };
  const azure = { ...nano, sku: "azure-b1s" as const, annual: "200000000" };
  expect(zeroYieldRunway(m, [nano, azure])).toEqual({
    years: "0.12",
    annual: "200",
    observed: nowSeconds,
  });
  expect(zeroYieldRunway({ ...m, value: "0" }, [azure])?.years).toBe("0");
  expect(zeroYieldRunway({ ...m, value: "1" }, [azure])?.years).toBe(
    "less than 0.01",
  );
  expect(
    zeroYieldRunway({ ...m, health: "1000000000000000000" }, [azure]),
  ).toBeNull();
  expect(zeroYieldRunway(m, [nano])).toBeNull();
});
test("unclassified outflows remain a separate ledger category", () => {
  expect(
    auditRow(
      envelope({ ...message, category: "unclassified-outflow" }),
      "0.0.234",
    )?.title,
  ).toBe("Other transfer out");
});

test("a provider's noncash rent credit preserves its shares and nominal USD invoice separately", () => {
  const credit = {
    ...message,
    category: "rent-share-credit",
    unit: "USD6",
    amount: "1200000",
    shares: "1000001",
  };
  const actual = auditRow(envelope(credit), "0.0.234");
  expect(actual?.title).toBe("Noncash provider rent credit");
  expect(actual?.category).toBe("rent-share-credit");
  expect(units(actual!.shares!)).toBe("1.000001");
  expect(units(actual!.amount!)).toBe("1.2");
  for (const diff of [
    { shares: undefined },
    { shares: "1.000001" },
    { shares: "0" },
    { shares: "9".repeat(78) },
    { unit: "USDC6" },
  ])
    expect(auditRow(envelope({ ...credit, ...diff }), "0.0.234")).toBeNull();
  for (const category of ["rent", "outside-revenue"])
    expect(
      auditRow(envelope({ ...message, category, shares: "1000001" }), "0.0.234")
        ?.shares,
    ).toBeUndefined();
});
