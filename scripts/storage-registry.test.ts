import { expect, test } from "bun:test";
import { hexToBigInt, keccak256, stringToHex, toHex } from "viem";
import registry from "../lib/lattice/script/upgrades/storage-registry.json";

function page(namespace: string) {
  const inner = hexToBigInt(keccak256(stringToHex(namespace))) - 1n;
  return hexToBigInt(keccak256(toHex(inner, { size: 32 }))) & ~255n;
}

test("Rentless occupies a distinct ERC-7201 page in the pinned Lattice registry", async () => {
  const source = await Bun.file(new URL("../src/RentlessLib.sol", import.meta.url)).text();
  const declaration = /bytes32 constant RENTLESS_SLOT = (0x[0-9a-f]{64});/.exec(source);
  const ours = page("rentless.storage.Endowment");
  expect(declaration?.[1]).toBe(toHex(ours, { size: 32 }));

  const modules = registry.layouts.filter((layout) => layout.namespace !== null && layout.slot !== null);
  expect(modules.length).toBeGreaterThan(0);
  for (const { namespace, slot } of modules) {
    if (namespace === null || slot === null) throw new Error("Incomplete Lattice namespace");
    expect(page(namespace)).toBe(BigInt(slot));
    expect(BigInt(slot)).not.toBe(ours);
  }

  expect(registry.interfaces.length).toBeGreaterThan(0);
  for (const { slot } of registry.interfaces) {
    expect(BigInt(slot) & ~255n).not.toBe(ours);
  }
});
