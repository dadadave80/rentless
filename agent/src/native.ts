import {
  AccountId,
  Client,
  PrivateKey,
  TransferTransaction,
  TransactionId,
} from "@hiero-ledger/sdk";
import { type Hex } from "viem";
import {
  encode,
  isAccount,
  network,
  usdc,
  type Quote,
  type Resource,
} from "./payments";
export function validatePurchase(
  quote: Quote,
  identity: { payTo: string; assetId: string; network: string },
  limit: bigint,
) {
  if (
    !quote ||
    quote.scheme !== "exact" ||
    quote.network !== network ||
    quote.network !== identity.network ||
    quote.asset !== usdc ||
    quote.asset !== identity.assetId ||
    quote.payTo !== identity.payTo ||
    !isAccount(quote.payTo) ||
    !isAccount(quote.extra?.feePayer) ||
    quote.extra.feePayer === quote.payTo ||
    !/^[1-9]\d{0,17}$/.test(quote.amount) ||
    BigInt(quote.amount) > BigInt(Number.MAX_SAFE_INTEGER) ||
    BigInt(quote.amount) > limit ||
    !Number.isInteger(quote.maxTimeoutSeconds) ||
    quote.maxTimeoutSeconds < 10 ||
    quote.maxTimeoutSeconds > 180 ||
    ("assetTransferMethod" in quote.extra &&
      quote.extra.assetTransferMethod !== "cryptoTransfer")
  )
    throw Error(
      "Quote does not match the verified name, asset or spending limit",
    );
}
export async function signPayment(
  offer: Quote,
  resource: Resource,
  payer: string,
  signer: Hex,
) {
  if (
    !isAccount(payer) ||
    payer === offer.payTo ||
    payer === offer.extra.feePayer
  )
    throw Error("Invalid native payer");
  const client = Client.forTestnet();
  let proof: string;
  let transactionId: string;
  try {
    const nativeId = TransactionId.generate(
      AccountId.fromString(offer.extra.feePayer),
    );
    transactionId = nativeId.toString();
    const tx = new TransferTransaction()
      .addTokenTransfer(usdc, payer, -Number(offer.amount))
      .addTokenTransfer(usdc, offer.payTo, Number(offer.amount))
      .setTransactionId(nativeId)
      .setTransactionValidDuration(offer.maxTimeoutSeconds)
      .freezeWith(client);
    const signed = await tx.sign(PrivateKey.fromStringECDSA(signer.slice(2)));
    proof = encode({
      x402Version: 2,
      resource,
      accepted: offer,
      payload: {
        transaction: Buffer.from(signed.toBytes()).toString("base64"),
      },
    });
  } finally {
    client.close();
  }
  return { proof, transactionId };
}
