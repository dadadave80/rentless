import { expect, test } from "bun:test";
import {
  concatHex,
  encodeAbiParameters,
  isAddressEqual,
  padHex,
  recoverTypedDataAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  authenticatedEndpoint,
  consent,
  paymentPreference,
  prefersTestnetUsdc,
  verifiedAccounts,
} from "./index";
test("parses the entire ERC-7930 preference before accepting a USDC entry", () => {
  expect(prefersTestnetUsdc(paymentPreference)).toBe(true);
  for (const record of [
    concatHex([paymentPreference, "0x01"]),
    "0x00010000010100",
    "0x00010000014a14",
  ] as const)
    expect(prefersTestnetUsdc(record)).toBe(false);
});
test("a listed account consents to this name until expiry", async () => {
  const account = privateKeyToAccount(generatePrivateKey()),
    name = "feed.rentless.eth",
    expiry = 1000n;
  const signed = await account.signTypedData(
    consent(name, account.address, expiry),
  );
  const proof = async () =>
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "bytes" }],
      [expiry, signed],
    );
  const check = (name: string, now: bigint) =>
    verifiedAccounts(
      name,
      padHex(account.address),
      proof,
      now,
      async (addr, typed, signature) =>
        isAddressEqual(
          addr,
          await recoverTypedDataAddress({ ...typed, signature }),
        ),
    );
  expect(await check(name, 999n)).toEqual([account.address]);
  expect(await check(name, 1000n)).toEqual([]);
  expect(await check("other.eth", 999n)).toEqual([]);
});
test("requires an HTTPS feed without embedded credentials", () => {
  expect(() =>
    authenticatedEndpoint("https://name:password@feed.example"),
  ).toThrow();
  expect(() => authenticatedEndpoint("http://feed.example")).toThrow();
});
test("ENSv2 write selectors use the DNS wire name and the resolver multibatch", async () => {
  const { recordBatch } = await import("./records");
  const { decodeFunctionData, parseAbi, toHex } = await import("viem");
  const { packetToBytes } = await import("viem/ens");
  const calls = decodeFunctionData({
    abi: parseAbi(["function multicall(bytes[])"]),
    data: await recordBatch(
      "feed.rentless.eth",
      "https://feed.example/",
      generatePrivateKey(),
      1200n,
    ),
  }).args[0];
  expect(calls.length).toBe(6);
  expect(
    decodeFunctionData({
      abi: parseAbi(["function setAddress(bytes,uint256,bytes)"]),
      data: calls[2]!,
    }).args.slice(0, 2),
  ).toEqual([toHex(packetToBytes("feed.rentless.eth")), 2147483944n]);
});
