import { expect, test } from "bun:test";
import type { Hex } from "viem";
import { submitRentMaintenance } from "../src/chain";
import { Store } from "../src/store";

test("rent retries preserve uncertain submissions and replace confirmed reverts", async () => {
  const store = new Store(":memory:");
  const id = "rent-maintenance:armRent:1:1700000000";
  const attempts: string[] = [];
  const hash: Hex = "0x1234";
  let calls = 0;
  const run = () =>
    submitRentMaintenance(store, id, async (attempt) => {
      attempts.push(attempt);
      if (++calls === 1 || calls === 3) throw Error("receipt unavailable");
      return { status: calls === 2 ? "reverted" : "success", hash };
    });
  try {
    await expect(run()).rejects.toThrow("receipt unavailable");
    await expect(run()).rejects.toThrow("Rent maintenance reverted");
    await expect(run()).rejects.toThrow("receipt unavailable");
    await run();
    expect(attempts).toEqual([
      id,
      id,
      id + ":after:" + hash,
      id + ":after:" + hash,
    ]);
  } finally {
    store.db.close();
  }
});
