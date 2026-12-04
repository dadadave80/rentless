import {
  Client,
  PrivateKey,
  Status,
  TopicCreateTransaction,
  AccountId,
  TransactionId,
  TopicMessageSubmitTransaction,
} from "@hiero-ledger/sdk";
import { accountId, required } from "./config";
import { json } from "./prices";
import type { Audit, Store } from "./store";

export function operator() {
  const key = PrivateKey.fromStringECDSA(
    required("HEDERA_OPERATOR_KEY").replace(/^0x/, ""),
  );
  return {
    client: Client.forTestnet().setOperator(
      accountId("HEDERA_OPERATOR_ID"),
      key,
    ),
    key,
  };
}
export async function checkTopic(topic: string, mirror: string) {
  const response = (await json(
    new URL("/api/v1/topics/" + topic, mirror).href,
  )) as { deleted: boolean; submit_key?: { _type: string; key: string } };
  const pub = PrivateKey.fromStringECDSA(
    required("HEDERA_OPERATOR_KEY").replace(/^0x/, ""),
  ).publicKey;
  if (
    response.deleted !== false ||
    response.submit_key?._type !== "ECDSA_SECP256K1" ||
    ![pub.toStringRaw(), pub.toStringDer()].some(
      (v) => v.toLowerCase() === response.submit_key!.key.toLowerCase(),
    )
  )
    throw Error(
      "HCS topic lacks the configured operator's exclusive ECDSA submit authority",
    );
}
export async function createTopic() {
  const { client, key } = operator();
  try {
    const response = await new TopicCreateTransaction()
      .setTopicMemo("Rentless signed fixings, decisions and books")
      .setSubmitKey(key.publicKey)
      .execute(client);
    const receipt = await response.getReceipt(client);
    if (receipt.status !== Status.Success || !receipt.topicId)
      throw Error("Topic creation failed");
    return {
      topic: receipt.topicId.toString(),
      transaction: response.transactionId.toString(),
    };
  } finally {
    client.close();
  }
}
export async function flush(store: Store) {
  const topic = accountId("HCS_TOPIC_ID");
  const { client } = operator();
  try {
    await store.flush(async (data: Audit, id: string) => {
      // Stable IDs let subscribers deduplicate an HCS acknowledgement lost on restart.
      const payer = accountId("HEDERA_OPERATOR_ID");
      const nativeId = TransactionId.generate(AccountId.fromString(payer));
      const fee = {
        tx: nativeId.toString(),
        payer,
        funding:
          payer === accountId("AGENT_ACCOUNT_ID") ? "agent" : "owner-sponsored",
      };
      let message = JSON.stringify({ ...data, id, fee });
      if (data.kind === "decision" && Buffer.byteLength(message) > 1024) {
        let reason = data.reason,
          alternative = data.alternative;
        while (
          Buffer.byteLength(message) > 1024 &&
          (reason.length || alternative.length)
        ) {
          if (reason.length > alternative.length)
            reason = Array.from(reason).slice(0, -1).join("");
          else alternative = Array.from(alternative).slice(0, -1).join("");
          message = JSON.stringify({ ...data, reason, alternative, id, fee });
        }
      }
      if (Buffer.byteLength(message) > 1024)
        throw Error("Audit message exceeds one HCS message");
      const response = await new TopicMessageSubmitTransaction()
        .setTransactionId(nativeId)
        .setTopicId(topic)
        .setMessage(message)
        .setMaxChunks(1)
        .execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.status !== Status.Success) throw Error("HCS submit failed");
      return response.transactionId.toString();
    });
  } finally {
    client.close();
  }
}
