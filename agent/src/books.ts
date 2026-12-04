import { isAddressEqual, isHex, parseEventLogs, type Hash } from "viem";
import { rentlessAbi } from "../../generated/contracts";
import { accountId, owners, required } from "./config";
import type { connection } from "./chain";
import { json } from "./prices";
import { mirrorTx, mirrorPastExpiry, type MirrorTx } from "./mirror-settlement";
import { Store } from "./store";
import { usdc } from "./payments";

type Chain = Awaited<ReturnType<typeof connection>>;
const sdkId = (id: string) => mirrorTx(id).replace(/-(\d+)-(\d+)$/, "@$1.$2");
function net(legs: { account: string; amount: number }[], account: string) {
  return legs
    .filter((l) => l.account === account)
    .reduce((sum, l) => {
      if (!Number.isSafeInteger(l.amount))
        throw Error("Mirror balance change cannot be represented exactly");
      return sum + BigInt(l.amount);
    }, 0n);
}

export function recordNative(
  store: Store,
  t: MirrorTx,
  agent: string,
  owner: Set<string>,
) {
  const id = sdkId(t.transaction_id),
    payer = id.split("@")[0]!;
  if (t.nonce !== 0 || t.scheduled) return;
  if (!Number.isSafeInteger(t.charged_tx_fee) || t.charged_tx_fee < 0)
    throw Error("Invalid Mirror network fee");
  const fee = BigInt(t.charged_tx_fee);
  if (
    t.name !== "ETHEREUMTRANSACTION" &&
    t.name !== "CONSENSUSSUBMITMESSAGE" &&
    payer === agent &&
    fee > 0n
  )
    store.log("native-fee:" + t.consensus_timestamp, {
      v: 1,
      kind: "ledger",
      category: "network-fee",
      amount: String(fee),
      unit: "tinybar",
      counterparty: "Hedera",
      funding: "agent",
      tx: id,
    });
  if (t.name !== "CRYPTOTRANSFER" || t.result !== "SUCCESS") return;
  const actorAmount = net(t.transfers, agent) + (payer === agent ? fee : 0n);
  if (actorAmount < 0n)
    store.log("hbar-out:" + id, {
      v: 1,
      kind: "ledger",
      category: "unclassified-outflow",
      amount: String(-actorAmount),
      unit: "tinybar",
      counterparty: "Native transfer",
      tx: id,
    });
  if (
    actorAmount > 0n &&
    payer !== agent &&
    owner.has(payer) &&
    t.transfers.filter((x) => x.amount < 0).every((x) => x.account === payer)
  )
    store.log("hbar-capital:" + mirrorTx(id), {
      v: 1,
      kind: "ledger",
      category: "owner-capital",
      amount: String(actorAmount),
      unit: "tinybar",
      counterparty: payer,
      tx: id,
    });

  const legs = t.token_transfers.filter((l) => l.token_id === usdc);
  const delta = net(legs, agent),
    debits = new Set(legs.filter((l) => l.amount < 0).map((l) => l.account));
  const source = [...debits][0];
  // The actual token debit establishes provenance, including when another account sponsors fees.
  if (
    delta > 0n &&
    source &&
    source !== agent &&
    debits.size === 1 &&
    net(legs, source) === -delta &&
    owner.has(source) &&
    !store.get("settlement:" + id) &&
    !store.db.query("SELECT 1 FROM audit WHERE id=?").get("sale:" + id)
  )
    store.log("capital:" + mirrorTx(id), {
      v: 1,
      kind: "ledger",
      category: "owner-capital",
      amount: String(delta),
      unit: "USDC6",
      counterparty: source,
      tx: id,
    });
  if (
    delta < 0n &&
    store.get<{ tx: string }>("input:pending")?.tx !== id &&
    !store.db.query("SELECT 1 FROM audit WHERE id=?").get("input:" + id)
  ) {
    const credits = [
      ...new Set(legs.filter((l) => l.amount > 0).map((l) => l.account)),
    ];
    store.log("usdc-out:" + id, {
      v: 1,
      kind: "ledger",
      category: "unclassified-outflow",
      amount: String(-delta),
      unit: "USDC6",
      counterparty: credits.length === 1 ? credits[0]! : "Multiple recipients",
      tx: id,
    });
  }
}

function pageUrl(
  root: string,
  path: string,
  start: string,
  cursor: string | undefined,
  filters: Record<string, string>,
) {
  const url = new URL(path, root);
  url.search = new URLSearchParams({
    ...filters,
    timestamp: (cursor ? "gt:" : "gte:") + (cursor || start),
    order: "asc",
    limit: "100",
  }).toString();
  return url.href;
}
async function nativeTransfers(
  store: Store,
  root: string,
  start: string,
  agent: string,
  owner: Set<string>,
) {
  const cursor = store.get<string>("mirror-cursor");
  const page = (await json(
    pageUrl(root, "/api/v1/transactions", start, cursor, {
      "account.id": agent,
    }),
  )) as { transactions: MirrorTx[] };
  for (const t of page.transactions)
    store.db.transaction(() => {
      recordNative(store, t, agent, owner);
      store.set("mirror-cursor", t.consensus_timestamp);
    })();
}
async function nativeAt(root: string, timestamp: string) {
  if (!/^\d{9,12}\.\d{1,9}$/.test(timestamp))
    throw Error("Invalid Mirror consensus timestamp");
  const page = (await json(
    new URL("/api/v1/transactions?timestamp=" + timestamp, root).href,
  )) as { transactions: MirrorTx[] };
  const record = page.transactions.find(
    (t) => t.consensus_timestamp === timestamp,
  );
  if (!record) throw Error("Mirror is still indexing the source transaction");
  return record;
}
async function evmFees(
  store: Store,
  c: Chain,
  root: string,
  start: string,
  agent: string,
) {
  // The relay's native fee payer is often different from the EVM signer, including manual ERC20 approvals.
  const cursor = store.get<string>("evm-fee-cursor");
  const page = (await json(
    pageUrl(root, "/api/v1/contracts/results", start, cursor, {
      from: agent,
      internal: "false",
    }),
  )) as { results: { timestamp: string; hash: Hash }[] };
  for (const result of page.results) {
    const native = await nativeAt(root, result.timestamp);
    if (
      native.name !== "ETHEREUMTRANSACTION" ||
      native.nonce !== 0 ||
      native.scheduled
    ) {
      store.set("evm-fee-cursor", result.timestamp);
      continue;
    }
    if (!isHex(result.hash) || result.hash.length !== 66)
      throw Error("Invalid EVM receipt hash");
    const receipt = await c.rpc.getTransactionReceipt({ hash: result.hash });
    store.db.transaction(() => {
      store.logEvmFee(
        result.hash,
        (receipt.gasUsed * receipt.effectiveGasPrice + 9999999999n) /
          10000000000n,
        "agent",
      );
      store.set("evm-fee-cursor", result.timestamp);
    })();
  }
}

async function hcsFees(store: Store, root: string, agent: string) {
  // Include failed attempts as well as acknowledged rows from versions predating the attempt journal.
  const rows = store.db
    .query<{ tx: string; feeReport: number }, []>(
      `SELECT tx, MAX(feeReport) AS feeReport FROM (
    SELECT tx, (json_extract(body,'$.category') IS 'network-fee' AND json_extract(body,'$.counterparty') IS 'Hedera HCS') AS feeReport FROM audit WHERE tx IS NOT NULL
    UNION ALL SELECT json_extract(body,'$.tx') AS tx,json_extract(body,'$.feeReport') AS feeReport FROM state WHERE id LIKE 'hcs-post:%'
  ) WHERE NOT EXISTS(SELECT 1 FROM state AS s WHERE s.id='hcs-fee:'||tx)
  GROUP BY tx ORDER BY COALESCE((SELECT json_extract(s.body,'$') FROM state AS s WHERE s.id='hcs-checked:'||tx),0),tx LIMIT 30`,
    )
    .all();
  for (const { tx, feeReport } of rows) {
    store.set("hcs-checked:" + tx, Date.now());
    const result = await fetch(
      new URL("/api/v1/transactions/" + mirrorTx(tx), root),
      { redirect: "error", signal: AbortSignal.timeout(10000) },
    );
    if (result.status === 404) {
      // An expired, never-submitted journal entry cannot accrue any fee once the mirror has indexed beyond it.
      const expires = Number(sdkId(tx).split("@")[1]?.split(".")[0]) + 120;
      if (await mirrorPastExpiry(root, expires)) {
        const final = await fetch(
          new URL("/api/v1/transactions/" + mirrorTx(tx), root),
          { redirect: "error", signal: AbortSignal.timeout(10000) },
        );
        if (final.status === 404) store.set("hcs-fee:" + tx, true);
      }
      continue;
    }
    if (!result.ok) throw Error("Mirror HCS fee lookup unavailable");
    const body = (await result.json()) as { transactions: MirrorTx[] };
    const records = body.transactions.filter(
      (t) =>
        t.name === "CONSENSUSSUBMITMESSAGE" &&
        t.nonce === 0 &&
        !t.scheduled &&
        mirrorTx(t.transaction_id) === mirrorTx(tx),
    );
    if (!records.length) continue;
    const completed = records.some((t) => t.result !== "DUPLICATE_TRANSACTION");
    if (
      !completed &&
      !(await mirrorPastExpiry(
        root,
        Number(sdkId(tx).split("@")[1]?.split(".")[0]) + 120,
      ))
    )
      continue;
    if (
      records.some(
        (t) => !Number.isSafeInteger(t.charged_tx_fee) || t.charged_tx_fee < 0,
      )
    )
      throw Error("Invalid HCS fee");
    const unique = [
      ...new Map(records.map((t) => [t.consensus_timestamp, t])).values(),
    ];
    const total = unique.reduce((sum, t) => sum + BigInt(t.charged_tx_fee), 0n);
    const payer = sdkId(tx).split("@")[0];
    store.db.transaction(() => {
      store.log(
        "hcs-gas:" + tx,
        {
          v: 1,
          kind: "ledger",
          category: "network-fee",
          amount: String(total),
          unit: "tinybar",
          counterparty: "Hedera HCS",
          funding: payer === agent ? "agent" : "owner-sponsored",
          tx,
        },
        feeReport ? tx : undefined,
      );
      store.set("hcs-fee:" + tx, true);
    })();
  }
}

async function rentEvents(
  store: Store,
  c: Chain,
  root: string,
  agent: string,
  owner: Set<string>,
) {
  const part = process.env.POSITION_ID;
  if (!part) return;
  if (!/^[1-9]\d*$/.test(part)) throw Error("Invalid POSITION_ID");
  const conf = await c.rpc.readContract({
    ...c.contract,
    functionName: "configuration",
  });
  const nativeUsdc = BigInt(conf.asset) === 429274n;
  // Rescan from deployment once so databases that only indexed cash rent recover earlier share credits.
  const key = "rent-settlements-block:" + c.address.toLowerCase() + ":" + part;
  const start = BigInt(store.get<string>(key) || required("BOOKS_START_BLOCK"));
  const tip = await c.rpc.getBlockNumber();
  if (start > tip) return;
  const end = tip < start + 999n ? tip : start + 999n;
  const events = parseEventLogs({
    abi: rentlessAbi,
    eventName: ["RentPaid", "RentCreditedInShares"],
    logs: await c.rpc.getLogs({
      address: c.address,
      fromBlock: start,
      toBlock: end,
    }),
  });
  for (const event of events) {
    if (
      event.args.machineId !== BigInt(part) ||
      (!nativeUsdc && event.eventName === "RentPaid")
    )
      continue;
    const hash = event.transactionHash;
    const receipt = await c.rpc.getTransactionReceipt({ hash });
    let funding: "agent" | "owner-sponsored" | "endowment" | undefined;
    if (isAddressEqual(receipt.from, c.address)) funding = "endowment";
    else if (isAddressEqual(receipt.from, conf.agent)) funding = "agent";
    else {
      const origin = (await json(
        new URL("/api/v1/accounts/" + receipt.from, root).href,
      )) as { account: string };
      if (origin.account === agent) funding = "agent";
      else if (owner.has(origin.account)) funding = "owner-sponsored";
    }
    const result = (await json(
      new URL("/api/v1/contracts/results/" + hash, root).href,
    )) as { timestamp: string };
    const native = await nativeAt(root, result.timestamp);
    if (
      !Number.isSafeInteger(native.charged_tx_fee) ||
      native.charged_tx_fee < 0
    )
      throw Error("Invalid network fee");
    store.db.transaction(() => {
      if (funding && native.name === "ETHEREUMTRANSACTION")
        store.logEvmFee(
          hash,
          (receipt.gasUsed * receipt.effectiveGasPrice + 9999999999n) /
            10000000000n,
          funding,
        );
      else if (
        funding &&
        native.charged_tx_fee > 0 &&
        !store.db
          .query("SELECT 1 FROM audit WHERE id IN (?,?)")
          .get("gas:" + hash, "scheduled-gas:" + hash)
      )
        store.log("native-fee:" + native.consensus_timestamp, {
          v: 1,
          kind: "ledger",
          category: "network-fee",
          amount: String(native.charged_tx_fee),
          unit: "tinybar",
          counterparty: "Hedera",
          tx: hash,
          funding,
        });
      store.log("rent:" + hash + ":" + event.logIndex, {
        v: 1,
        kind: "ledger",
        ...(event.eventName === "RentPaid"
          ? { category: "rent" as const, unit: "USDC6" as const }
          : {
              category: "rent-share-credit" as const,
              unit: "USD6" as const,
              shares: String(event.args.shares),
            }),
        amount: String(event.args.rentUsd6),
        counterparty: event.args.provider,
        tx: hash,
      });
    })();
  }
  store.set(key, String(end + 1n));
}

export async function syncBooks(store: Store, c: Chain) {
  const agent = accountId("AGENT_ACCOUNT_ID"),
    owner = owners(),
    root =
      process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
  const start = required("BOOKS_START_TIMESTAMP");
  if (!/^\d{9,12}(\.\d{1,9})?$/.test(start))
    throw Error("BOOKS_START_TIMESTAMP must be epoch seconds");
  const tasks = await Promise.allSettled([
    nativeTransfers(store, root, start, agent, owner),
    evmFees(store, c, root, start, agent),
    hcsFees(store, root, agent),
    rentEvents(store, c, root, agent, owner),
  ]);
  for (const task of tasks) if (task.status === "rejected") throw task.reason;
}
