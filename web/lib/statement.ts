import { formatUnits, maxUint256 } from "viem";
import type { Address } from "viem";
import { skus, type Sku } from "../../agent/src/prices";

export { skus, type Sku };
export const names: Record<Sku, string> = {
  "lightsail-nano": "Lightsail Nano",
  "lightsail-micro": "Lightsail Micro",
  "azure-b1s": "Azure B1s",
};
export type Source<T> =
  | { state: "ready"; data: T }
  | { state: "unavailable" | "unconfigured" };
export type OracleRow = {
  sku: Sku;
  annual: string | null;
  observed: number | null;
  principal: string | null;
};
export type Machine = {
  id: string;
  value: string;
  health: string;
  sku: string;
  due: number;
  schedule: Address | null;
};
export function hasFreshFixing(
  rows: readonly OracleRow[] | undefined,
  nowSeconds: number,
) {
  return (
    rows?.some(
      (row) =>
        row.annual !== null &&
        BigInt(row.annual) > 0n &&
        row.observed !== null &&
        row.observed > 0 &&
        row.observed <= nowSeconds &&
        nowSeconds - row.observed <= 36 * 3600,
    ) ?? false
  );
}

export function zeroYieldRunway(
  machine: Machine | null | undefined,
  rows: readonly OracleRow[],
) {
  if (!machine || BigInt(machine.health) >= 10n ** 18n) return null;
  const row = rows.find((r) => r.sku === machine.sku);
  if (!row?.annual || !row.observed || BigInt(row.annual) <= 0n) return null;
  const value = BigInt(machine.value),
    hundredths = (value * 100n) / BigInt(row.annual);
  const years =
    value > 0n && hundredths === 0n
      ? "less than 0.01"
      : units(String(hundredths), 2);
  return { years, annual: units(row.annual), observed: row.observed };
}
export type Chain = {
  address: Address;
  publisher: Address;
  agent: Address;
  asset: Address;
  simulatedAsset: boolean;
  fee: string;
  buffer: number;
  apy: number;
  machine: Machine | null;
  rows: OracleRow[];
};
export type AuditRow = {
  sequence: number;
  key: string;
  time: string;
  title: string;
  detail: string;
  status: string;
  category: string;
  amount?: string;
  unit?: string;
  shares?: string;
  tx?: string;
  alternative?: string;
  fee?: { tx: string; funding: string };
  funding?: string;
  sku?: string;
  observed?: number;
};
export type Statement = {
  name: string | null;
  topic: string | null;
  checked: number;
  network: Source<{ block: string; time: number }>;
  protocol: Source<Chain>;
  activity: Source<{ rows: AuditRow[]; next: number | null }>;
  rent: Source<{
    tx: string;
    rent: string;
    yield: string;
    time: number;
  } | null>;
};
export const scan = "https://hashscan.io/testnet";
export function transactionLink(value?: string) {
  if (
    !value ||
    !/^(0x[\da-f]{64}|0\.0\.\d+[@-]\d{9,12}[.-]\d{1,9}|\d{9,12}\.\d{1,9})$/i.test(
      value,
    )
  )
    return undefined;
  return `${scan}/transaction/${encodeURIComponent(value)}`;
}
export function units(amount: string, decimals = 6) {
  const [whole, rest] = formatUnits(BigInt(amount), decimals).split(".");
  const integer = BigInt(whole).toLocaleString("en-US");
  return rest ? `${integer}.${rest}` : integer;
}
export const timestamp = (seconds: number) =>
  new Date(seconds * 1_000).toISOString().slice(0, 19).replace("T", " ") +
  " UTC";
export const categoryNames: Record<string, string> = {
  "owner-capital": "Owner capital",
  "data-input": "Purchased input data",
  "unclassified-outflow": "Other transfer out",
  "outside-revenue": "External revenue",
  rent: "Provider rent",
  "rent-share-credit": "Noncash provider rent credit",
  inference: "Inference expense",
  "network-fee": "Network fee",
  reinvestment: "Reinvested revenue",
};
export const txHash = (s: unknown): s is string =>
  typeof s === "string" && Boolean(transactionLink(s));
export const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const digitString = (v: unknown): v is string =>
  typeof v === "string" && /^\d{1,78}$/.test(v);
export function auditRow(raw: unknown, operator: string): AuditRow | null {
  if (
    !record(raw) ||
    raw.payer_account_id !== operator ||
    typeof raw.message !== "string" ||
    typeof raw.sequence_number !== "number" ||
    !txHash(raw.consensus_timestamp)
  )
    return null;
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(raw.message, "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!record(v) || v.v !== 1) return null;
  const fee =
    record(v.fee) &&
    txHash(v.fee.tx) &&
    (v.fee.funding === "agent" || v.fee.funding === "owner-sponsored")
      ? { tx: v.fee.tx, funding: v.fee.funding }
      : undefined;
  const base = {
    fee,
    funding:
      v.funding === "agent" ||
      v.funding === "owner-sponsored" ||
      v.funding === "endowment"
        ? v.funding
        : undefined,
    sequence: raw.sequence_number,
    key: typeof v.id === "string" ? v.id : String(raw.sequence_number),
    time: raw.consensus_timestamp,
  };
  if (
    v.kind === "decision" &&
    typeof v.action === "string" &&
    typeof v.reason === "string" &&
    typeof v.alternative === "string" &&
    typeof v.status === "string" &&
    ["confirmed", "proposed", "refused", "held", "uncertain"].includes(v.status)
  ) {
    return {
      ...base,
      title: v.action,
      detail: v.reason,
      alternative: v.alternative,
      status: v.status,
      category: "decision",
      tx: txHash(v.tx) ? v.tx : undefined,
    };
  }
  if (
    v.kind === "ledger" &&
    typeof v.category === "string" &&
    Object.hasOwn(categoryNames, v.category) &&
    digitString(v.amount) &&
    typeof v.unit === "string" &&
    ["USDC6", "USD6", "tinybar"].includes(v.unit) &&
    txHash(v.tx) &&
    typeof v.counterparty === "string"
  ) {
    let shares: string | undefined;
    if (v.category === "rent-share-credit") {
      if (
        v.unit !== "USD6" ||
        !digitString(v.shares) ||
        BigInt(v.shares) === 0n ||
        BigInt(v.shares) > maxUint256
      )
        return null;
      shares = v.shares;
    }
    return {
      ...base,
      title: categoryNames[v.category],
      shares,
      detail: v.counterparty,
      status: "recorded",
      category: v.category,
      amount: v.amount,
      unit: v.unit,
      tx: v.tx,
    };
  }
  if (
    v.kind === "fixing" &&
    typeof v.sku === "string" &&
    skus.some((s) => s === v.sku) &&
    digitString(v.annualUsd6) &&
    typeof v.observedAt === "number"
  ) {
    return {
      ...base,
      title: "Published fixing",
      detail: v.sku,
      status: "published",
      category: "fixing",
      sku: v.sku,
      observed: v.observedAt,
      amount: v.annualUsd6,
      unit: "USD6",
    };
  }
  return null;
}
