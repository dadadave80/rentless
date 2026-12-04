import { parseEventLogs } from "viem";
import { rentlessAbi } from "../../generated/contracts";
import { accountId, owners, required } from "./config";
import type { connection } from "./chain";
import { json } from "./prices";
import { mirrorTx, type MirrorTx } from "./mirror-settlement";
import { Store } from "./store";
import { usdc } from "./payments";

export async function syncBooks(
  store: Store,
  c: Awaited<ReturnType<typeof connection>>,
) {
  const agent = accountId("AGENT_ACCOUNT_ID"),
    owner = owners(),
    root =
      process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
  const cursor = store.get<string>("mirror-cursor");
  const start = cursor || required("BOOKS_START_TIMESTAMP");
  if (!/^\d{9,12}(\.\d{1,9})?$/.test(start))
    throw Error("BOOKS_START_TIMESTAMP must be epoch seconds");
  const url = new URL("/api/v1/transactions", root);
  url.search = new URLSearchParams({
    "account.id": agent,
    timestamp: (cursor ? "gt:" : "gte:") + start,
    order: "asc",
    limit: "100",
  }).toString();
  const page = (await json(url.href)) as { transactions: MirrorTx[] };
  const paidSales = new Set(
    store.db
      .query<{ tx: string }, []>(
        "SELECT json_extract(receipt,'$.transaction') AS tx FROM sales WHERE receipt IS NOT NULL",
      )
      .all()
      .map((s) => mirrorTx(s.tx)),
  );
  for (const t of page.transactions) {
    if (
      t.name === "CRYPTOTRANSFER" &&
      t.result === "SUCCESS" &&
      t.nonce === 0 &&
      !t.scheduled
    ) {
      const pay = t.transaction_id.split("-")[0]!;
      const credited = t.transfers.find(
        (leg) => leg.account === agent && leg.amount > 0,
      );
      if (
        credited &&
        Number.isSafeInteger(credited.amount) &&
        pay !== agent &&
        owner.has(pay) &&
        t.transfers.filter((x) => x.amount < 0).every((x) => x.account === pay)
      )
        store.log("hbar-capital:" + t.transaction_id, {
          v: 1,
          kind: "ledger",
          category: "owner-capital",
          amount: String(credited.amount),
          unit: "tinybar",
          counterparty: pay,
          tx: t.transaction_id,
        });
    }
    const asset = t.token_transfers.filter((row) => row.token_id === usdc);
    // Ordinary owner funding is distinct from a feed purchase even if it has the same amount.
    const credit = asset.filter(
      (row) => row.account === agent && row.amount > 0,
    );
    const debits = asset.filter((row) => row.amount < 0);
    if (
      t.result === "SUCCESS" &&
      t.nonce === 0 &&
      !paidSales.has(t.transaction_id) &&
      credit.length === 1 &&
      debits.length === 1 &&
      owner.has(debits[0]!.account) &&
      Number.isSafeInteger(credit[0]!.amount) &&
      credit[0]!.amount === -debits[0]!.amount &&
      !store.get(
        "settlement:" + t.transaction_id.replace(/-(\d+)-(\d+)$/, "@$1.$2"),
      )
    ) {
      store.log("capital:" + t.transaction_id, {
        v: 1,
        kind: "ledger",
        category: "owner-capital",
        amount: String(credit[0]!.amount),
        unit: "USDC6",
        counterparty: debits[0]!.account,
        tx: t.transaction_id,
      });
    }
    store.set("mirror-cursor", t.consensus_timestamp);
  }
  // Fees for bookkeeping messages are linked inside those messages. Posting a second fee for each would never terminate.
  const hcs = store.db
    .query<{ id: string; tx: string }, []>(
      "SELECT audit.id,audit.tx FROM audit LEFT JOIN state ON state.id='hcs-fee:'||audit.tx WHERE audit.tx IS NOT NULL AND state.id IS NULL AND NOT (json_extract(audit.body,'$.category') IS 'network-fee' AND json_extract(audit.body,'$.counterparty') IS 'Hedera HCS') ORDER BY audit.rowid LIMIT 30",
    )
    .all();
  for (const row of hcs) {
    const receipt = (await json(
      new URL("/api/v1/transactions/" + mirrorTx(row.tx), root).href,
    )) as { transactions: MirrorTx[] };
    const tx = receipt.transactions.find(
      (t) =>
        t.name === "CONSENSUSSUBMITMESSAGE" &&
        t.result === "SUCCESS" &&
        t.nonce === 0,
    );
    if (
      !tx ||
      !Number.isSafeInteger(tx.charged_tx_fee) ||
      tx.charged_tx_fee < 0
    )
      continue;
    store.db.transaction(() => {
      store.log("hcs-gas:" + row.tx, {
        v: 1,
        kind: "ledger",
        category: "network-fee",
        amount: String(tx.charged_tx_fee),
        unit: "tinybar",
        counterparty: "Hedera HCS",
        funding:
          accountId("HEDERA_OPERATOR_ID") === agent
            ? "agent"
            : "owner-sponsored",
        tx: row.tx,
      });
      store.set("hcs-fee:" + row.tx, true);
    })();
  }
  const blockStart = BigInt(
    store.get<string>("rent-block") || required("BOOKS_START_BLOCK"),
  );
  const tip = await c.rpc.getBlockNumber();
  if (blockStart > tip) return;
  const to = tip < blockStart + 999n ? tip : blockStart + 999n;
  const logs = await c.rpc.getLogs({
    address: c.address,
    fromBlock: blockStart,
    toBlock: to,
  });
  const events = parseEventLogs({
    abi: rentlessAbi,
    logs,
    eventName: "RentPaid",
  });
  const conf = await c.rpc.readContract({
    ...c.contract,
    functionName: "configuration",
  });
  for (const e of events) {
    if (
      BigInt(conf.asset) !== 429274n ||
      !process.env.POSITION_ID ||
      e.args.machineId !== BigInt(process.env.POSITION_ID)
    )
      continue;
    if (!store.get("rent-fee:" + e.transactionHash)) {
      const receipt = await c.rpc.getTransactionReceipt({
        hash: e.transactionHash,
      });
      const direct = store.db
        .query<{ id: string }, [string]>("SELECT id FROM audit WHERE id=?")
        .get("gas:" + e.transactionHash);
      if (!direct)
        store.log("scheduled-gas:" + e.transactionHash, {
          v: 1,
          kind: "ledger",
          category: "network-fee",
          unit: "tinybar",
          funding: "endowment",
          amount: String(
            (receipt.gasUsed * receipt.effectiveGasPrice + 9999999999n) /
              10000000000n,
          ),
          counterparty: "Hedera",
          tx: e.transactionHash,
        });
      store.set("rent-fee:" + e.transactionHash, true);
    }
    store.log("rent:" + e.transactionHash + ":" + e.logIndex, {
      v: 1,
      kind: "ledger",
      category: "rent",
      unit: "USDC6",
      amount: String(e.args.rentUsd6),
      counterparty: e.args.provider,
      tx: e.transactionHash,
    });
  }
  store.set("rent-block", String(to + 1n));
}
