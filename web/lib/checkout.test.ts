import { test, expect } from "bun:test";
import { proto } from "@hiero-ledger/proto";
import {
  AccountId,
  PrivateKey,
  Transaction,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import {
  decodeHeader,
  encodeHeader,
  parseChallenge,
  type Identity,
  type Offer,
} from "./checkout";
import { signedTransaction, unsignedBody } from "./transfer";
const url = "https://agent.example/fixings/lightsail-nano";
const identity: Identity = {
  name: "agent.test.eth",
  context: "Compute pricing",
  payee: "0x0000000000000000000000000000000000000001",
  endpoint: url,
  network: "hedera:testnet",
  assetId: "0.0.429274",
  payTo: "0.0.500",
  accounts: [],
};
const quote: Offer = {
  scheme: "exact",
  network: "hedera:testnet",
  payTo: "0.0.500",
  asset: "0.0.429274",
  amount: "7",
  maxTimeoutSeconds: 120,
  extra: { feePayer: "0.0.501" },
};
test("checkout requires the ENS-approved resource, payee, currency and chain", () => {
  const data = {
    x402Version: 2,
    resource: { url, description: "A signed fixing →" },
    accepts: [quote],
  };
  expect(
    parseChallenge(decodeHeader(encodeHeader(data)), identity, url).offer
      .amount,
  ).toBe("7");
  for (const changed of [
    { payTo: "0.0.9" },
    { asset: "0.0.123" },
    { network: "hedera:mainnet" },
    { amount: "0" },
    { extra: { feePayer: "0.0.500" } },
  ]) {
    expect(() =>
      parseChallenge(
        { ...data, accepts: [{ ...quote, ...changed }] },
        identity,
        url,
      ),
    ).toThrow();
  }
  expect(() =>
    parseChallenge(data, identity, "https://wrong.example"),
  ).toThrow();
});
test("the native wallet signs a single exact HTS transfer; the facilitator pays fees", async () => {
  const payer = "0.0.502";
  const { body, transactionId } = unsignedBody(quote, payer);
  const key = PrivateKey.generateECDSA();
  const raw = Buffer.from(body, "base64");
  const signature = key.sign(raw);
  const map = proto.SignatureMap.encode({
    sigPair: [
      { pubKeyPrefix: key.publicKey.toBytesRaw(), ECDSASecp256k1: signature },
    ],
  }).finish();
  const result = Transaction.fromBytes(
    Buffer.from(
      signedTransaction(body, Buffer.from(map).toString("base64")),
      "base64",
    ),
  );
  expect(result instanceof TransferTransaction).toBe(true);
  const tx = result as TransferTransaction;
  expect(tx.transactionId?.accountId?.toString()).toBe(quote.extra.feePayer);
  expect(tx.transactionId?.toString()).toBe(transactionId);
  const transfers = Array.from(tx.tokenTransfers.values())[0];
  expect(transfers.get(AccountId.fromString(payer))?.toString()).toBe("-7");
  expect(transfers.get(AccountId.fromString(quote.payTo))?.toString()).toBe(
    "7",
  );
  expect(key.publicKey.verifyTransaction(tx)).toBe(true);
  expect(() => unsignedBody(quote, quote.extra.feePayer)).toThrow();
});

import { validSettlement } from "./checkout";
import { validFixing } from "./fixing-proof";
import { machineId } from "../../agent/src/prices";
test("receipt must identify the same wallet-signed transfer", () => {
  const tx = "0.0.501@1796400000.000000001",
    payer = "0.0.502";
  const r = {
    success: true,
    network: "hedera:testnet",
    payer,
    transaction: tx,
  };
  expect(validSettlement(r, r.network, payer, tx)).toBe(true);
  expect(
    validSettlement(
      { ...r, transaction: tx.replace("501", "555") },
      r.network,
      payer,
      tx,
    ),
  ).toBe(false);
  expect(
    validSettlement({ ...r, payer: "0.0.505" }, r.network, payer, tx),
  ).toBe(false);
});
test("fixing must carry a recent observation and the expected oracle, machine and evidence block", () => {
  const now = 1796400000,
    oracle = "0x0000000000000000000000000000000000000001",
    sku = "lightsail-nano";
  const f = {
    v: 1,
    kind: "fixing",
    sku,
    oracle,
    machineType: machineId(sku),
    blockNumber: "22",
    annualUsd6: "7000001",
    observedAt: now,
    signature: "0x" + "ab".repeat(65),
  };
  expect(validFixing(f, sku, oracle, now)).toBe(true);
  for (const diff of [
    { observedAt: now - 36 * 3600 - 1 },
    { observedAt: now + 1 },
    { blockNumber: "pending" },
    { oracle: "0x0000000000000000000000000000000000000002" },
    { sku: "azure-b1s" },
  ])
    expect(validFixing({ ...f, ...diff }, sku, oracle, now)).toBe(false);
});
