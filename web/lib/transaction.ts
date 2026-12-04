import {
  BaseError,
  ChainMismatchError,
  ContractFunctionRevertedError,
  type Hash,
  HttpRequestError,
  InsufficientFundsError,
  TimeoutError,
  type TransactionReceipt,
  UserRejectedRequestError,
} from "viem";

type TransactionLink = { hash: Hash; explorerUrl: string };
type TransactionStage = "simulating" | "signing" | "pending";
type Recovery = { message: string; nextStep: string };
type Failure = { status: "failed"; stage: TransactionStage } & Recovery &
  Partial<TransactionLink>;
type Outcome = ({ status: "confirmed" } & TransactionLink) | Failure;
export type TransactionState =
  | { status: "simulating" | "signing" }
  | ({ status: "pending" } & TransactionLink)
  | Outcome;

type ReplacementReason = "cancelled" | "replaced" | "repriced";
type TransactionOptions<Request> = {
  transactionUrl: (hash: Hash) => string;
  simulate: () => Promise<Request>;
  sign: (request: Request) => Promise<Hash>;
  waitForReceipt: (
    hash: Hash,
    onReplacement: (hash: Hash, reason: ReplacementReason) => void,
  ) => Promise<Pick<TransactionReceipt, "status" | "transactionHash">>;
  onState: (state: TransactionState) => void;
  contractErrors?: Readonly<Record<string, Recovery>>;
};

function explainFailure(
  error: unknown,
  stage: TransactionStage,
  contractErrors: Readonly<Record<string, Recovery>>,
): Recovery {
  if (stage === "pending") {
    return {
      message: "Confirmation could not be checked.",
      nextStep: "Check the transaction in the explorer before sending again.",
    };
  }
  const cause = (match: (error: unknown) => boolean) =>
    error instanceof BaseError ? error.walk(match) : error;
  if (
    cause((item) => item instanceof ChainMismatchError) instanceof
    ChainMismatchError
  ) {
    return {
      message: "Your wallet is on the wrong network.",
      nextStep: "Switch to the requested testnet and try again.",
    };
  }
  if (
    cause((item) => item instanceof UserRejectedRequestError) instanceof
    UserRejectedRequestError
  ) {
    return {
      message: "Signature declined.",
      nextStep: "Review the request and try again when ready.",
    };
  }
  if (
    cause((item) => item instanceof InsufficientFundsError) instanceof
    InsufficientFundsError
  ) {
    return {
      message: "Your wallet does not have enough testnet gas.",
      nextStep: "Top up the native testnet token and try again.",
    };
  }
  const reverted = cause(
    (item) => item instanceof ContractFunctionRevertedError,
  );
  if (reverted instanceof ContractFunctionRevertedError) {
    const name = reverted.data?.errorName;
    return (
      (name && Object.hasOwn(contractErrors, name) && contractErrors[name]) || {
        message: "The contract refused this action.",
        nextStep: "Check the action details and the current on-chain limits.",
      }
    );
  }
  const connection = cause(
    (item) => item instanceof HttpRequestError || item instanceof TimeoutError,
  );
  if (
    connection instanceof HttpRequestError ||
    connection instanceof TimeoutError
  ) {
    return {
      message: "The testnet RPC did not respond.",
      nextStep:
        stage === "signing"
          ? "Check your wallet activity before trying again."
          : "Wait for the connection to recover, then try again.",
    };
  }
  return {
    message:
      stage === "signing"
        ? "The wallet could not submit this transaction."
        : "The transaction could not be simulated.",
    nextStep:
      stage === "signing"
        ? "Check your wallet activity before trying again."
        : "Review the action details and testnet status, then try again.",
  };
}

export async function runTransaction<Request>(
  options: TransactionOptions<Request>,
): Promise<Outcome> {
  const link = (hash: Hash): TransactionLink => ({
    hash,
    explorerUrl: options.transactionUrl(hash),
  });
  let stage: TransactionStage = "simulating";
  let outcome: Outcome;
  const submission: { link?: TransactionLink; reason?: ReplacementReason } = {};
  options.onState({ status: stage });
  try {
    const request = await options.simulate();
    stage = "signing";
    options.onState({ status: stage });
    const hash = await options.sign(request);
    stage = "pending";
    submission.link = link(hash);
    options.onState({ status: stage, ...submission.link });
    const receipt = await options.waitForReceipt(
      hash,
      (replacementHash, reason) => {
        submission.link = link(replacementHash);
        submission.reason = reason;
        options.onState({ status: "pending", ...submission.link });
      },
    );
    const receiptLink = link(receipt.transactionHash);
    if (submission.reason === "cancelled" || submission.reason === "replaced") {
      outcome = {
        status: "failed",
        stage,
        ...receiptLink,
        message:
          submission.reason === "cancelled"
            ? "The wallet cancelled this transaction."
            : "The wallet replaced this transaction with a different action.",
        nextStep:
          "Review the replacement in the explorer before sending again.",
      };
    } else if (receipt.status === "reverted") {
      outcome = {
        status: "failed",
        stage,
        ...receiptLink,
        message: "The chain included the transaction and reverted the action.",
        nextStep:
          "Open the explorer and check the current on-chain limits before trying again.",
      };
    } else {
      outcome = { status: "confirmed", ...receiptLink };
    }
  } catch (error) {
    outcome = {
      status: "failed",
      stage,
      ...submission.link,
      ...explainFailure(error, stage, options.contractErrors ?? {}),
    };
  }
  options.onState(outcome);
  return outcome;
}
