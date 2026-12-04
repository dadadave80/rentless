import { describe, expect, test } from "bun:test";
import { verifyTypedData, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  annualize,
  signFixing,
  typedFixing,
  machineId,
  awsPrices,
  azurePrice,
  type Fixing,
} from "../src/prices";
import {
  decode,
  encode,
  feed,
  makeQuote,
  facilitatorFeePayer,
  network,
} from "../src/payments";
import { Store, type Ledger, type Settlement } from "../src/store";
import { validatePurchase } from "../src/native";
import {
  chooseArgs,
  materialObservation,
  validateChoice,
  type Observation,
} from "../src/model";
import { matches, mirrorTx, type MirrorTx } from "../src/mirror-settlement";

const oracle = "0x0000000000000000000000000000000000000260" as Address;
const publisher = privateKeyToAccount(generatePrivateKey());
const signed: Fixing = await signFixing(
  {
    sku: "azure-b1s",
    annualUsd6: "91104000",
    source: "https://prices.azure.com",
  },
  publisher,
  oracle,
  123456789,
);
const q = makeQuote(1000n, "0.0.400", "0.0.321");
const url = "https://feed.example/fixings/azure-b1s";
describe("cloud price fixings", () => {
  test("annualizes hourly prices once and rounds microdollars upward", () => {
    expect(annualize("0.0094086020")).toBe("82419354");
    expect(annualize("0.0104")).toBe("91104000");
    for (const bad of ["0", "-1", "1e5", ""])
      expect(() => annualize(bad)).toThrow();
  });
  test("refuses incomplete catalogs and free or Windows prices", () => {
    expect(() =>
      awsPrices({ products: {}, terms: { OnDemand: {} } }),
    ).toThrow();
    expect(() =>
      azurePrice({ Items: [], NextPageLink: "page2" }, Date.now()),
    ).toThrow();
  });
  test("verifies against exactly the signed domain and amount", async () => {
    const fields = typedFixing(
      oracle,
      machineId(signed.sku),
      signed.annualUsd6,
      signed.observedAt,
    );
    expect(
      await verifyTypedData({
        ...fields,
        signature: signed.signature,
        address: publisher.address,
      }),
    ).toBe(true);
    expect(
      await verifyTypedData({
        ...fields,
        message: { ...fields.message, annualUsd6: 10n },
        signature: signed.signature,
        address: publisher.address,
      }),
    ).toBe(false);
  });
});
describe("x402", () => {
  test("requires the negotiated network, v2 scheme, exact approved asset and ENS payee", () => {
    expect(
      facilitatorFeePayer({
        kinds: [
          {
            x402Version: 2,
            scheme: "exact",
            network,
            extra: { feePayer: q.extra.feePayer },
          },
        ],
      }),
    ).toBe(q.extra.feePayer);
    expect(() => facilitatorFeePayer({ kinds: [] })).toThrow();
    const who = { assetId: q.asset, network, payTo: q.payTo };
    expect(() => validatePurchase(q, who, 999n)).toThrow();
    expect(() =>
      validatePurchase(q, { ...who, payTo: "0.0.401" }, 1000n),
    ).toThrow();
    validatePurchase(q, who, 1000n);
  });
  test.each([
    ["0.0.501", "outside-revenue"],
    ["0.0.502", "owner-capital"],
  ] as const)(
    "402 -> settlement -> signed fixing (%s)",
    async (payer, category) => {
      const db = new Store(":memory:");
      let calls = 0;
      const receipt: Settlement = {
        success: true,
        network,
        payer,
        transaction: "0.0.321@1796400000.123456789",
      };
      const handle = feed({
        store: db,
        origin: "https://feed.example",
        owners: new Set(["0.0.502"]),
        topic: "0.0.555",
        quote: async () => q,
        fixing: async () => signed,
        settle: async () => {
          calls++;
          return receipt;
        },
      });
      const challenge = await handle(new Request(url));
      expect(challenge.status).toBe(402);
      const { resource, accepts } = decode(
        challenge.headers.get("payment-required")!,
      );
      const get = (amount: string) =>
        new Request(url, {
          headers: {
            "payment-signature": encode({
              x402Version: 2,
              resource,
              accepted: { ...accepts[0], amount },
              payload: { transaction: "test-serialized" },
            }),
          },
        });
      expect((await handle(get("1"))).status).toBe(402);
      const paid = await handle(get("1000"));
      expect(paid.status).toBe(200);
      expect(await paid.json()).toEqual(signed);
      expect(decode(paid.headers.get("payment-response")!)).toEqual(receipt);
      expect((await handle(get("1000"))).status).toBe(200);
      expect(calls).toBe(1);
      const logs: Ledger[] = [];
      await db.flush(async (event) => {
        logs.push(event as Ledger);
        return "hcs-receipt";
      });
      expect(logs).toHaveLength(1);
      expect(logs[0]?.category).toBe(category);
      expect(db.revenueAvailable()).toBe(
        category === "outside-revenue" ? 1000n : 0n,
      );
      db.db.close();
    },
  );
  test("requires a current fixing before charging and fails closed on rejected settlement", async () => {
    const db = new Store(":memory:");
    let fresh = false;
    const handler = feed({
      store: db,
      origin: "https://feed.example",
      owners: new Set(),
      topic: "",
      quote: async () => q,
      fixing: async () => (fresh ? signed : undefined),
      settle: async () => {
        throw Error("rejected");
      },
    });
    expect((await handler(new Request(url))).status).toBe(503);
    fresh = true;
    const challenge = await handler(new Request(url));
    const { resource } = decode(challenge.headers.get("payment-required")!);
    await expect(
      handler(
        new Request(url, {
          headers: {
            "payment-signature": encode({
              x402Version: 2,
              resource,
              accepted: q,
              payload: { transaction: "bad" },
            }),
          },
        }),
      ),
    ).rejects.toThrow("rejected");
    expect(db.revenueAvailable()).toBe(0n);
    db.db.close();
  });
  test("recovery matches exact testnet token debits and credits", () => {
    const tx = {
      name: "CRYPTOTRANSFER",
      result: "SUCCESS",
      nonce: 0,
      scheduled: false,
      token_transfers: [
        { token_id: q.asset, account: q.payTo, amount: 1000 },
        { token_id: q.asset, account: "0.0.99", amount: -1000 },
      ],
    } as MirrorTx;
    expect(matches(tx, q, "0.0.99")).toBe(true);
    expect(matches({ ...tx, name: "CONTRACTCALL" }, q, "0.0.99")).toBe(false);
    expect(matches({ ...tx, result: "INVALID_SIGNATURE" }, q, "0.0.99")).toBe(
      false,
    );
    expect(
      matches(
        {
          ...tx,
          token_transfers: [
            ...tx.token_transfers,
            { token_id: q.asset, account: "0.0.75", amount: 8 },
          ],
        },
        q,
        "0.0.99",
      ),
    ).toBe(false);
    expect(mirrorTx("0.0.321@1796400000.123456789")).toBe(
      "0.0.321-1796400000-123456789",
    );
  });
});
test("actions require a bounded choice, external cash and a lower migration cost", () => {
  const obs: Observation = {
    machine: "lightsail-micro",
    position: "1",
    valueUsd6: "1440000000",
    annualUsd6: "117741934",
    healthWad: "900000000000000000",
    availableRevenueUsd6: "1000",
    balanceUsd6: "20000",
    allowanceUsd6: "1000",
    feedPriceUsd6: "1000",
    prices: { "azure-b1s": "91104000" },
  };
  const choice = validateChoice({
    action: "topUp",
    amount: "1000",
    sku: "azure-b1s",
    reason: "Use outside revenue",
    alternative: "Delay migration",
  });
  chooseArgs(choice, obs);
  expect(() => chooseArgs({ ...choice, amount: "1001" }, obs)).toThrow();
  chooseArgs({ ...choice, action: "migrate" }, obs);
  expect(() =>
    chooseArgs({ ...choice, action: "migrate", sku: "lightsail-nano" }, obs),
  ).toThrow();
  expect(() => validateChoice({ ...choice, action: "transfer" })).toThrow();
  expect(materialObservation({ ...obs, feedPriceUsd6: "2000" })).toBe(
    materialObservation(obs),
  );
  expect(
    materialObservation({ ...obs, availableRevenueUsd6: "2000" }),
  ).not.toBe(materialObservation(obs));
});
