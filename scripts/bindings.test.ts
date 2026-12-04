import { expect, test } from "bun:test";
import type { Hash } from "viem";
import {
  deploymentFromBroadcast,
  diamondFromBroadcast,
} from "./bindings";

const factory = "0x0000000000000000000000000000000000000123";
const diamond = "0x0000000000000000000000000000000000000456";
const hash: Hash = `0x${"ab".repeat(32)}`;

test("uses the named factory return, not the factory transaction address", () => {
  expect(
    diamondFromBroadcast(
      {
        chain: 296,
        transactions: [{ contractAddress: factory }],
        returns: { diamond_: { value: diamond } },
      },
      296,
    ),
  ).toBe(diamond);
});

test("only records the hash of the factory call that created the Diamond", () => {
  const input = {
    chain: 296,
    returns: { diamond_: { value: diamond } },
    receipts: [{ transactionHash: hash, status: "0x1" }],
    transactions: [
      { contractAddress: factory, contractName: "LatticeFactory", hash },
      {
        contractName: "LatticeFactory",
        additionalContracts: [{ contractName: "Lattice", address: diamond }],
        hash,
      },
    ],
  };
  expect(deploymentFromBroadcast(input, 296)).toEqual({
    address: diamond,
    transactionHash: hash,
  });
  expect(() =>
    deploymentFromBroadcast(
      { ...input, transactions: input.transactions.slice(0, 1) },
      296,
    ),
  ).toThrow("No recorded factory transaction");
  expect(() =>
    deploymentFromBroadcast(
      { ...input, receipts: [{ transactionHash: hash, status: "0x0" }] },
      296,
    ),
  ).toThrow("no successful receipt");
});

test("fails closed on a wrong chain or missing Diamond address", () => {
  expect(() =>
    diamondFromBroadcast(
      { chain: 31337, returns: { diamond_: { value: diamond } } },
      296,
    ),
  ).toThrow("chain");
  expect(() => diamondFromBroadcast({ chain: 296 }, 296)).toThrow(
    "Diamond address",
  );
  expect(() =>
    diamondFromBroadcast(
      { chain: 296, returns: { diamond_: { value: factory.slice(1) } } },
      296,
    ),
  ).toThrow("Diamond address");
});
