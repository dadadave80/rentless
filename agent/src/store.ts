import { Database } from "bun:sqlite";
import type { Quote } from "./payments";
import type { Fixing } from "./prices";

export type Ledger = {
  v: 1;
  kind: "ledger";
  category:
    | "owner-capital"
    | "outside-revenue"
    | "inference"
    | "network-fee"
    | "data-input"
    | "reinvestment"
    | "rent"
    | "rent-share-credit"
    | "unclassified-outflow";
  amount: string;
  unit: "USD6" | "USDC6" | "tinybar";
  shares?: string;
  delivery?: "received" | "unavailable";
  funding?: "agent" | "owner-sponsored" | "endowment";
  inputTokens?: number;
  outputTokens?: number;
  tx: string;
  counterparty: string;
};
export type Decision = {
  v: 1;
  kind: "decision";
  action: string;
  reason: string;
  alternative: string;
  status: "proposed" | "confirmed" | "refused" | "held" | "uncertain";
  observation: string;
  amount?: string;
  sku?: string;
  position?: string;
  healthWad?: string;
  utilizationPct?: number;
  availableRevenueUsd6?: string;
  tx?: string;
};
export type Audit = Fixing | Ledger | Decision;
export type Settlement = {
  success: true;
  network: "hedera:testnet";
  transaction: string;
  payer: string;
};

export class Store {
  db: Database;
  constructor(path: string) {
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS state (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, body TEXT NOT NULL, tx TEXT);
      CREATE TABLE IF NOT EXISTS sales (id TEXT PRIMARY KEY, payload TEXT NOT NULL, fixing TEXT NOT NULL, receipt TEXT, UNIQUE(receipt));`);
  }
  get<T>(id: string): T | undefined {
    const row = this.db
      .query<{ body: string }, [string]>("SELECT body FROM state WHERE id=?")
      .get(id);
    return row ? JSON.parse(row.body) : undefined;
  }
  set(id: string, value: unknown) {
    this.db.run(
      "INSERT INTO state VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      [id, JSON.stringify(value)],
    );
  }
  log(id: string, entry: Audit, linkedHcsTx?: string) {
    this.db.run("INSERT OR IGNORE INTO audit (id,body,tx) VALUES (?,?,?)", [
      id,
      JSON.stringify(entry),
      linkedHcsTx ?? null,
    ]);
  }
  logEvmFee(
    hash: string,
    fee: bigint,
    funding: "agent" | "owner-sponsored" | "endowment",
  ) {
    // Honor the historical rent watcher key if an earlier version already posted this transaction.
    if (
      this.db
        .query<{ id: string }, [string]>("SELECT id FROM audit WHERE id=?")
        .get("scheduled-gas:" + hash)
    )
      return;
    this.log("gas:" + hash, {
      v: 1,
      kind: "ledger",
      category: "network-fee",
      unit: "tinybar",
      amount: String(fee),
      counterparty: "Hedera",
      tx: hash,
      funding,
    });
  }
  async flush(submit: (data: Audit, id: string) => Promise<string>) {
    for (const row of this.db
      .query<
        { id: string; body: string },
        []
      >("SELECT id,body FROM audit WHERE tx IS NULL ORDER BY rowid LIMIT 100")
      .all()) {
      const tx = await submit(JSON.parse(row.body), row.id);
      this.db.run("UPDATE audit SET tx=? WHERE id=?", [tx, row.id]);
    }
  }
  returnedSale(id: string) {
    const row = this.db
      .query<
        { fixing: string; receipt: string | null },
        [string]
      >("SELECT fixing,receipt FROM sales WHERE id=?")
      .get(id);
    return row?.receipt
      ? {
          fixing: JSON.parse(row.fixing) as Fixing,
          receipt: JSON.parse(row.receipt) as Settlement,
        }
      : undefined;
  }
  pendingSale(id: string) {
    const row = this.db
      .query<
        { fixing: string; payload: string },
        [string]
      >("SELECT fixing,payload FROM sales WHERE id=? AND receipt IS NULL")
      .get(id);
    return row
      ? {
          fixing: JSON.parse(row.fixing) as Fixing,
          quote: JSON.parse(row.payload).quote as Quote,
        }
      : undefined;
  }
  saveSale(id: string, payload: string, fixing: Fixing, quote: Quote) {
    this.db.run(
      "INSERT OR IGNORE INTO sales (id,payload,fixing) VALUES (?,?,?)",
      [id, JSON.stringify({ quote, payload }), JSON.stringify(fixing)],
    );
  }
  finishSale(
    id: string,
    receipt: Settlement,
    amount: string,
    owners: ReadonlySet<string>,
  ) {
    this.db.transaction(() => {
      this.db.run("UPDATE sales SET receipt=? WHERE id=?", [
        JSON.stringify(receipt),
        id,
      ]);
      this.log("sale:" + receipt.transaction, {
        v: 1,
        kind: "ledger",
        category: owners.has(receipt.payer)
          ? "owner-capital"
          : "outside-revenue",
        amount,
        unit: "USDC6",
        counterparty: receipt.payer,
        tx: receipt.transaction,
      });
    })();
  }
  grossRevenue() {
    return this.db
      .query<{ body: string }, []>(
        "SELECT body FROM audit WHERE json_extract(body,'$.unit')='USDC6' AND json_extract(body,'$.category')='outside-revenue'",
      )
      .all()
      .reduce((n, r) => n + BigInt((JSON.parse(r.body) as Ledger).amount), 0n);
  }
  revenueAvailable() {
    const rows = this.db
      .query<
        { body: string },
        []
      >("SELECT body FROM audit WHERE json_extract(body,'$.unit')='USDC6' AND json_extract(body,'$.category') IN ('outside-revenue','reinvestment','data-input','unclassified-outflow')")
      .all();
    const reserved = BigInt(
      this.get<{ quote: Quote }>("input:pending")?.quote.amount ?? "0",
    );
    return rows.reduce((sum, { body }) => {
      const entry: Ledger = JSON.parse(body);
      return (
        sum +
        (entry.category === "outside-revenue" ? 1n : -1n) * BigInt(entry.amount)
      );
    }, -reserved);
  }
}
