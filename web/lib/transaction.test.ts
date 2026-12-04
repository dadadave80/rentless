import { describe, expect, test } from "bun:test";
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  type Hash,
  HttpRequestError,
  parseAbi,
  UserRejectedRequestError,
} from "viem";
import { runTransaction, type TransactionState } from "./transaction";

const hash =
  "0x4ca7ee652d57678f26e887c149ab0735f41de37bcad58c9f6d3ed5824f15b74d";
const replacementHash =
  "0x4ba7ee652d57678f26e887c149ab0735f41de37bcad58c9f6d3ed5824f15b74d";
const explorerUrl = "https://sepolia.etherscan.io";

const transaction = () => ({
  transactionUrl: (transactionHash: Hash) =>
    `${explorerUrl}/tx/${transactionHash}`,
  simulate: async () => ({ amount: 2n }),
  sign: async ({ amount }: { amount: bigint }): Promise<Hash> => {
    expect(amount).toBe(2n);
    return hash;
  },
});

describe("transaction lifecycle", () => {
  test("signs the simulated request and tracks confirmation", async () => {
    const states: TransactionState[] = [];
    const result = await runTransaction({
      ...transaction(),
      waitForReceipt: async (submittedHash) => ({
        status: "success",
        transactionHash: submittedHash,
      }),
      onState: (state) => states.push(state),
    });
    expect(states.map((state) => state.status)).toEqual([
      "simulating",
      "signing",
      "pending",
      "confirmed",
    ]);
    expect(result).toMatchObject({
      status: "confirmed",
      hash,
      explorerUrl: `${explorerUrl}/tx/${hash}`,
    });
  });

  test("stops on a rejected signature before polling", async () => {
    const result = await runTransaction({
      ...transaction(),
      sign: async () => {
        throw new UserRejectedRequestError(new Error());
      },
      waitForReceipt: async () => {
        throw new Error("receipt polling should not run");
      },
      onState: () => {},
    });
    expect(result).toMatchObject({
      status: "failed",
      stage: "signing",
      message: "Signature declined.",
    });
  });

  test("shows a decoded custom error without requesting a signature", async () => {
    const abi = parseAbi(["error LimitExceeded()"]);
    const cause = new ContractFunctionRevertedError({
      abi,
      data: encodeErrorResult({ abi, errorName: "LimitExceeded" }),
      functionName: "execute",
    });
    const result = await runTransaction({
      ...transaction(),
      simulate: async () => {
        throw new BaseError("Simulation failed", { cause });
      },
      waitForReceipt: async () => {
        throw new Error("receipt polling should not run");
      },
      contractErrors: {
        LimitExceeded: {
          message: "This action exceeds the mandate.",
          nextStep: "Lower the amount.",
        },
      },
      onState: () => {},
    });
    expect(result).toMatchObject({
      status: "failed",
      stage: "simulating",
      message: "This action exceeds the mandate.",
      nextStep: "Lower the amount.",
    });
  });

  test("preserves the broadcast hash when the RPC fails during confirmation", async () => {
    const result = await runTransaction({
      ...transaction(),
      waitForReceipt: async () => {
        throw new HttpRequestError({ url: explorerUrl });
      },
      onState: () => {},
    });
    expect(result).toMatchObject({
      status: "failed",
      stage: "pending",
      message: "Confirmation could not be checked.",
      hash,
    });
  });

  test("reports a cancelled replacement as failed despite its successful receipt", async () => {
    const result = await runTransaction({
      ...transaction(),
      waitForReceipt: async (_submittedHash, onReplacement) => {
        onReplacement(replacementHash, "cancelled");
        return { status: "success", transactionHash: replacementHash };
      },
      onState: () => {},
    });
    expect(result).toMatchObject({
      status: "failed",
      stage: "pending",
      message: "The wallet cancelled this transaction.",
      hash: replacementHash,
    });
  });
});
