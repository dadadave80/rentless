import { expect, spyOn, test } from "bun:test";
import { recordNative, syncBooks } from "../src/books";
import type { connection } from "../src/chain";
import { Store, type Ledger } from "../src/store";
import type { MirrorTx } from "../src/mirror-settlement";

const agent = "0.0.20",
  owner = "0.0.21",
  vendor = "0.0.22",
  id = "0.0.20-1700000000-000000003",
  time = "1700000000.100000000",
  usdc = "0.0.429274";
const base: MirrorTx = {
  transaction_id: id,
  consensus_timestamp: time,
  charged_tx_fee: 7,
  result: "SUCCESS",
  name: "CRYPTOTRANSFER",
  nonce: 0,
  scheduled: false,
  transfers: [],
  token_transfers: [],
};
const entries = (s: Store) =>
  s.db
    .query<{ body: string }, []>("SELECT body FROM audit ORDER BY rowid")
    .all()
    .map((r) => JSON.parse(r.body) as Ledger);
test("native transfer splits fee from economic debit, keeps units distinct and can replay a cursor", () => {
  const s = new Store(":memory:"),
    owners = new Set([agent, owner]);
  const tx = {
    ...base,
    transfers: [
      { account: agent, amount: -107 },
      { account: vendor, amount: 100 },
      { account: "0.0.802", amount: 7 },
    ],
    token_transfers: [
      { token_id: usdc, account: agent, amount: -30 },
      { token_id: usdc, account: vendor, amount: 30 },
    ],
  };
  for (let i = 0; i < 2; i++) recordNative(s, tx, agent, owners);
  expect(entries(s).map((x) => [x.category, x.amount, x.unit])).toEqual([
    ["network-fee", "7", "tinybar"],
    ["unclassified-outflow", "100", "tinybar"],
    ["unclassified-outflow", "30", "USDC6"],
  ]);
  s.log("fee-in-other-unit", {
    v: 1,
    kind: "ledger",
    category: "data-input",
    unit: "USD6",
    amount: "12",
    tx: "",
    counterparty: "",
  });
  s.log("capital-in-other-unit", {
    v: 1,
    kind: "ledger",
    category: "outside-revenue",
    unit: "tinybar",
    amount: "99",
    tx: "",
    counterparty: "",
  });
  expect(s.revenueAvailable()).toBe(-30n);
  expect(s.grossRevenue()).toBe(0n);
  s.db.close();
});
test("owner-sponsored USDC sale, pending input, and scheduled child are not ordinary capital/outflows", () => {
  const s = new Store(":memory:"),
    owners = new Set([agent, owner]);
  const tx = {
    ...base,
    transaction_id: "0.0.30-1700000000-000000005",
    token_transfers: [
      { token_id: usdc, account: owner, amount: -60 },
      { token_id: usdc, account: agent, amount: 60 },
    ],
  };
  recordNative(s, { ...tx, scheduled: true }, agent, owners);
  recordNative(s, { ...tx, nonce: 1 }, agent, owners);
  expect(entries(s)).toHaveLength(0);
  const sdk = "0.0.30@1700000000.000000005";
  s.set("settlement:" + sdk, { id: "order" });
  recordNative(s, tx, agent, owners);
  s.set("input:pending", { tx: sdk, quote: { amount: "60" } });
  recordNative(
    s,
    {
      ...tx,
      token_transfers: tx.token_transfers.map((l) => ({
        ...l,
        amount: -l.amount,
      })),
    },
    agent,
    owners,
  );
  expect(entries(s)).toHaveLength(0);
  s.db.close();
});
test("separate fee scans survive delayed indexing, deduplicate gas, account for failed HCS and close reporting fees without recursive posts", async () => {
  const s = new Store(":memory:"),
    hash = ("0x" + "af".repeat(32)) as `0x${string}`;
  const old = { ...process.env };
  Object.assign(process.env, {
    AGENT_ACCOUNT_ID: agent,
    HEDERA_OPERATOR_ID: owner,
    OWNER_ACCOUNT_IDS: owner,
    BOOKS_START_TIMESTAMP: "1700000000",
    BOOKS_START_BLOCK: "80",
    HEDERA_MIRROR_URL: "https://mirror.example",
  });
  delete process.env.POSITION_ID;
  const missing = "0.0.21@1700000000.000000010",
    failed = "0.0.21@1700000000.000000011",
    report = "0.0.21@1700000000.000000012";
  for (const [tx, feeReport] of [
    [missing, false],
    [failed, false],
    [report, true],
  ] as const)
    s.set("hcs-post:" + tx, { tx, feeReport });
  const c = {
    address: "0x0000000000000000000000000000000000000001",
    rpc: {
      getTransactionReceipt: async () => ({
        gasUsed: 5n,
        effectiveGasPrice: 20000000000n,
      }),
    },
  } as unknown as Awaited<ReturnType<typeof connection>>;
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: URL | RequestInfo) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/v1/contracts/results")
          return Response.json({ results: [{ timestamp: time, hash }] });
        if (
          url.pathname === "/api/v1/transactions" &&
          url.searchParams.get("timestamp") === time
        )
          return Response.json({
            transactions: [{ ...base, name: "ETHEREUMTRANSACTION" }],
          });
        if (url.pathname === "/api/v1/transactions")
          return Response.json({ transactions: [] });
        if (url.pathname.endsWith("000000010"))
          return new Response(null, { status: 404 });
        const isReport = url.pathname.endsWith("000000012");
        const nativeId = url.pathname.split("/").at(-1)!;
        return Response.json({
          transactions: [
            {
              ...base,
              name: "CONSENSUSSUBMITMESSAGE",
              transaction_id: nativeId,
              result: isReport ? "SUCCESS" : "INVALID_SIGNATURE",
              charged_tx_fee: isReport ? 5 : 9,
            },
          ],
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    await syncBooks(s, c);
    s.logEvmFee(hash, 10n, "agent");
    await syncBooks(s, c);
    expect(entries(s).filter((x) => x.tx === hash)).toHaveLength(1);
    expect(entries(s).find((x) => x.tx === failed)?.amount).toBe("9");
    expect(entries(s).find((x) => x.tx === report)?.amount).toBe("5");
    expect(s.get("hcs-fee:" + missing)).toBeUndefined();
    expect(s.get("rent-block")).toBeUndefined();
    expect(
      s.db
        .query<{ tx: string }, [string]>("SELECT tx FROM audit WHERE id=?")
        .get("hcs-gas:" + report)?.tx,
    ).toBe(report);
    expect(s.get("evm-fee-cursor")).toBe(time);
  } finally {
    mock.mockRestore();
    s.db.close();
    for (const k of [
      "AGENT_ACCOUNT_ID",
      "HEDERA_OPERATOR_ID",
      "OWNER_ACCOUNT_IDS",
      "BOOKS_START_TIMESTAMP",
      "BOOKS_START_BLOCK",
      "POSITION_ID",
      "HEDERA_MIRROR_URL",
    ]) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
});

test("outbox restart accepts the recorded successful native HCS submission without sending it again", async () => {
  const { flush } = await import("../src/hcs"),
    { generatePrivateKey } = await import("viem/accounts");
  const s = new Store(":memory:"),
    prior = "0.0.21@1700000000.000000090",
    row = "test:decision";
  const variables = {
    HCS_TOPIC_ID: "0.0.100",
    HEDERA_OPERATOR_ID: owner,
    HEDERA_OPERATOR_KEY: generatePrivateKey(),
    AGENT_ACCOUNT_ID: agent,
    HEDERA_MIRROR_URL: "https://mirror.example",
  };
  const before = Object.fromEntries(
    Object.keys(variables).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, variables);
  s.log(row, {
    v: 1,
    kind: "ledger",
    category: "rent",
    unit: "USDC6",
    amount: "5",
    counterparty: vendor,
    tx: prior,
  });
  s.set("hcs-pending:" + row, prior);
  const stub = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () =>
        Response.json({
          transactions: [
            {
              ...base,
              name: "CONSENSUSSUBMITMESSAGE",
              transaction_id: "0.0.21-1700000000-000000090",
            },
          ],
        }),
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    await flush(s);
    expect(
      s.db
        .query<{ tx: string }, [string]>("SELECT tx FROM audit WHERE id=?")
        .get(row)?.tx,
    ).toBe(prior);
    expect(stub).toHaveBeenCalledTimes(1);
  } finally {
    s.db.close();
    stub.mockRestore();
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("rent cursor upgrade restores historical share credits beside cash, and accounts for each transaction fee once", async () => {
  const { encodeAbiParameters, encodeEventTopics } = await import("viem");
  const { rentlessAbi } = await import("../../generated/contracts");
  const diamond = "0x0000000000000000000000000000000000000011";
  const provider = "0x0000000000000000000000000000000000000022";
  const h1 = ("0x" + "de".repeat(32)) as `0x${string}`,
    h2 = ("0x" + "ef".repeat(32)) as `0x${string}`;
  function log(
    eventName: "RentPaid" | "RentCreditedInShares",
    hash: typeof h1,
    amount: bigint,
    third: bigint,
  ) {
    return {
      address: diamond,
      transactionHash: hash,
      logIndex: 1,
      topics: encodeEventTopics({
        abi: rentlessAbi,
        eventName,
        args: { machineId: 1n, provider },
      }),
      data: encodeAbiParameters(
        [
          { type: "uint256" },
          { type: "uint256" },
          { type: eventName === "RentPaid" ? "uint64" : "uint256" },
        ],
        [amount, 0n, third],
      ),
    };
  }
  const s = new Store(":memory:"),
    oldCursor = "rent-block:" + diamond + ":1",
    newCursor = "rent-settlements-block:" + diamond + ":1";
  const cash = log("RentPaid", h1, 37n, 1700000000n),
    credit = log("RentCreditedInShares", h2, 49n, 9876543210123456789n);
  // Simulate the state left by the original cash-only indexer.
  s.set(oldCursor, "101");
  s.log("rent:" + h1 + ":1", {
    v: 1,
    kind: "ledger",
    category: "rent",
    unit: "USDC6",
    amount: "37",
    counterparty: provider,
    tx: h1,
  });
  s.logEvmFee(h1, 10n, "endowment");
  const blocks: bigint[] = [];
  const c = {
    address: diamond,
    rpc: {
      readContract: async () => ({
        asset: "0x0000000000000000000000000000000000068cda",
        agent: provider,
      }),
      getBlockNumber: async () => 100n,
      getLogs: async ({ fromBlock }: { fromBlock: bigint }) => {
        blocks.push(fromBlock);
        return [cash, credit];
      },
      getTransactionReceipt: async () => ({
        from: diamond,
        gasUsed: 5n,
        effectiveGasPrice: 20000000000n,
      }),
    },
  } as unknown as Awaited<ReturnType<typeof connection>>;
  const env = {
    AGENT_ACCOUNT_ID: agent,
    HEDERA_OPERATOR_ID: owner,
    OWNER_ACCOUNT_IDS: owner,
    BOOKS_START_TIMESTAMP: "1700000000",
    BOOKS_START_BLOCK: "80",
    POSITION_ID: "1",
    HEDERA_MIRROR_URL: "https://mirror.example",
  };
  const before = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  const stub = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: RequestInfo | URL) => {
        const u = new URL(String(url));
        if (u.pathname.endsWith(h1) || u.pathname.endsWith(h2))
          return Response.json({ timestamp: time });
        if (u.searchParams.get("timestamp") === time)
          return Response.json({
            transactions: [{ ...base, name: "ETHEREUMTRANSACTION" }],
          });
        if (u.pathname === "/api/v1/contracts/results")
          return Response.json({ results: [] });
        return Response.json({ transactions: [] });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    await syncBooks(s, c);
    await syncBooks(s, c);
    expect(blocks).toEqual([80n]);
    expect(s.get(newCursor)).toBe("101");
    s.set(newCursor, "80");
    await syncBooks(s, c);
    const all = entries(s);
    expect(
      all
        .filter((row) => row.category === "rent")
        .map((row) => [row.amount, row.unit]),
    ).toEqual([["37", "USDC6"]]);
    expect(
      all.filter((row) => row.category === "rent-share-credit"),
    ).toMatchObject([
      { amount: "49", unit: "USD6", shares: "9876543210123456789", tx: h2 },
    ]);
    expect(
      all.filter((row) => row.category === "network-fee").map((row) => row.tx),
    ).toEqual([h1, h2]);
    expect(s.revenueAvailable()).toBe(0n);
    expect(s.grossRevenue()).toBe(0n);
  } finally {
    stub.mockRestore();
    s.db.close();
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
