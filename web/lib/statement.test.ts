import { test, expect } from "bun:test";
import { auditRow, units, transactionLink } from "./statement";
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
