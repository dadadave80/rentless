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
import { mirrorTx, mirrorPastExpiry, type MirrorTx } from "./mirror-settlement";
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
      const pointer = "hcs-pending:" + id;
      const prior = store.get<string>(pointer);
      const mirror =
        process.env.HEDERA_MIRROR_URL ??
        "https://testnet.mirrornode.hedera.com";
      let nativeId = prior
        ? TransactionId.fromString(prior)
        : TransactionId.generate(AccountId.fromString(payer));
      if (prior) {
        const endpoint = new URL(
          "/api/v1/transactions/" + mirrorTx(prior),
          mirror,
        );
        const lookup = async () => {
          const res = await fetch(endpoint, {
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          });
          if (res.status === 404) return;
          if (!res.ok) throw Error("Mirror HCS submission lookup unavailable");
          const body = (await res.json()) as { transactions: MirrorTx[] };
          return body.transactions.find(
            (t) =>
              mirrorTx(t.transaction_id) === mirrorTx(prior) &&
              t.nonce === 0 &&
              !t.scheduled &&
              t.name === "CONSENSUSSUBMITMESSAGE" &&
              t.result !== "DUPLICATE_TRANSACTION",
          );
        };
        let known = await lookup();
        const expires = Number(prior.split("@")[1]?.split(".")[0]) + 120;
        if (!known) {
          if (!(await mirrorPastExpiry(mirror, expires)))
            throw Error("Awaiting existing HCS transaction " + prior);
          known = await lookup();
        }
        if (known?.result === "SUCCESS") return prior;
        nativeId = TransactionId.generate(AccountId.fromString(payer));
      }
      store.db.transaction(() => {
        store.set(pointer, nativeId.toString());
        store.set("hcs-post:" + nativeId.toString(), {
          tx: nativeId.toString(),
          feeReport:
            data.kind === "ledger" &&
            data.category === "network-fee" &&
            data.counterparty === "Hedera HCS",
        });
      })();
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
        .setRegenerateTransactionId(false)
        .setTransactionValidDuration(120)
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
