import {
  AccountId,
  Client,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { proto } from "@hiero-ledger/proto";
import { validOffer, type Offer } from "./checkout";
export function unsignedBody(offer: Offer, payer: string) {
  if (
    !validOffer(offer) ||
    !/^0\.0\.[1-9]\d{0,17}$/.test(payer) ||
    payer === offer.payTo ||
    payer === offer.extra.feePayer
  )
    throw Error("Invalid payer or quote");
  const client = Client.forTestnet();
  try {
    const node = AccountId.fromString(
      Object.values(client.network)[0].toString(),
    );
    const tx = new TransferTransaction()
      .addTokenTransfer(offer.asset, payer, -Number(offer.amount))
      .addTokenTransfer(offer.asset, offer.payTo, Number(offer.amount))
      .setNodeAccountIds([node])
      .setTransactionId(
        TransactionId.generate(AccountId.fromString(offer.extra.feePayer)),
      )
      .setTransactionValidDuration(offer.maxTimeoutSeconds)
      .freeze();
    const wrapper = proto.TransactionList.decode(tx.toBytes())
      .transactionList[0];
    const body = proto.SignedTransaction.decode(
      wrapper.signedTransactionBytes!,
    ).bodyBytes;
    return {
      body: Buffer.from(body!).toString("base64"),
      transactionId: tx.transactionId!.toString(),
    };
  } finally {
    client.close();
  }
}
export function signedTransaction(body: string, signature: string) {
  const sigMap = proto.SignatureMap.decode(Buffer.from(signature, "base64"));
  if (!sigMap.sigPair?.length || sigMap.sigPair.length > 16)
    throw Error("Invalid signature map");
  const bodyBytes = Buffer.from(body, "base64");
  if (!proto.TransactionBody.decode(bodyBytes).cryptoTransfer)
    throw Error("Expected token transfer");
  const signedTransactionBytes = proto.SignedTransaction.encode({
    bodyBytes,
    sigMap,
  }).finish();
  const bytes = proto.TransactionList.encode({
    transactionList: [{ signedTransactionBytes }],
  }).finish();
  return Buffer.from(bytes).toString("base64");
}
