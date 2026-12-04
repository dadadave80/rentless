import { isAddress } from "viem";
import { confirmed } from "../../../../agent/src/mirror-settlement";
import { skus } from "../../../../agent/src/prices";
import { verifyFixing } from "../../../lib/fixing-proof";
import { validOffer } from "../../../lib/checkout";
import { unsignedBody, signedTransaction } from "../../../lib/transfer";
import { record } from "../../../lib/statement";
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length")) > 16384)
    return new Response(null, { status: 413 });
  try {
    const reader = request.body?.getReader();
    if (!reader) throw Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 16384) {
        await reader.cancel();
        return new Response(null, { status: 413 });
      }
      chunks.push(part.value);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    const v: unknown = JSON.parse(text);
    if (!record(v)) throw Error();
    if (
      v.action === "prepare" &&
      validOffer(v.offer) &&
      typeof v.payer === "string"
    )
      return Response.json(unsignedBody(v.offer, v.payer));
    if (
      v.action === "verify" &&
      validOffer(v.offer) &&
      typeof v.payer === "string" &&
      /^0\.0\.[1-9]\d{0,17}$/.test(v.payer) &&
      typeof v.tx === "string" &&
      /^0\.0\.\d+@\d{9,12}\.\d{1,9}$/.test(v.tx) &&
      typeof v.payee === "string" &&
      isAddress(v.payee)
    ) {
      const sku = skus.find((s) => s === v.sku);
      if (!sku || !v.tx.startsWith(v.offer.extra.feePayer + "@")) throw Error();
      const receipt = await confirmed(
        { id: v.tx, tx: v.tx, payer: v.payer, quote: v.offer },
        process.env.HEDERA_MIRROR_URL ||
          "https://testnet.mirrornode.hedera.com",
      );
      if (!receipt)
        return Response.json(
          {
            error:
              "The matching native USDC transfer has yet to appear on the Mirror Node.",
          },
          { status: 409 },
        );
      const verified = await verifyFixing(v.fixing, sku, v.payee).catch(
        () => false,
      );
      return Response.json({
        paymentConfirmed: true,
        fixingVerified: verified,
        transaction: receipt.transaction,
      });
    }
    if (
      v.action === "encode" &&
      typeof v.body === "string" &&
      typeof v.signature === "string"
    )
      return Response.json({
        transaction: signedTransaction(v.body, v.signature),
      });
  } catch {}
  return Response.json(
    {
      error:
        "The wallet’s testnet transfer could not be encoded. Review the selected account and try again.",
    },
    { status: 400 },
  );
}
