import { record } from "./statement";
const native = (v: unknown): v is string =>
  typeof v === "string" && /^0\.0\.[1-9]\d{0,17}$/.test(v);
export type Identity = {
  name: string;
  context: string;
  payee: string;
  endpoint: string;
  payTo: string;
  assetId: string;
  network: string;
  accounts: string[];
};
export type Offer = {
  scheme: "exact";
  network: "hedera:testnet";
  amount: string;
  asset: "0.0.429274";
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { feePayer: string };
};
export type Challenge = {
  resource: Record<string, unknown>;
  offer: Offer;
  url: string;
};
export function validOffer(v: unknown): v is Offer {
  return (
    record(v) &&
    v.scheme === "exact" &&
    v.network === "hedera:testnet" &&
    v.asset === "0.0.429274" &&
    native(v.payTo) &&
    record(v.extra) &&
    native(v.extra.feePayer) &&
    v.extra.feePayer !== v.payTo &&
    (v.extra.assetTransferMethod === undefined ||
      v.extra.assetTransferMethod === "cryptoTransfer") &&
    typeof v.amount === "string" &&
    /^[1-9]\d{0,15}$/.test(v.amount) &&
    BigInt(v.amount) <= BigInt(Number.MAX_SAFE_INTEGER) &&
    Number.isInteger(v.maxTimeoutSeconds) &&
    Number(v.maxTimeoutSeconds) >= 10 &&
    Number(v.maxTimeoutSeconds) <= 180
  );
}
export function parseChallenge(
  data: unknown,
  identity: Identity,
  url: string,
): Challenge {
  if (
    !record(data) ||
    data.x402Version !== 2 ||
    !record(data.resource) ||
    data.resource.url !== url ||
    !Array.isArray(data.accepts)
  )
    throw Error("The feed returned an invalid payment request.");
  const offer = data.accepts.find(
    (v: unknown): v is Offer =>
      validOffer(v) &&
      v.network === identity.network &&
      v.payTo === identity.payTo &&
      v.asset === identity.assetId,
  );
  if (!offer)
    throw Error(
      "The payment request disagrees with the verified ENS payee, asset or network.",
    );
  return { resource: data.resource, offer, url };
}
export function decodeHeader(value: string | null): unknown {
  if (!value || value.length > 65536)
    throw Error("The feed did not send a valid x402 header.");
  return JSON.parse(
    new TextDecoder().decode(
      Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    ),
  );
}
export function encodeHeader(value: unknown) {
  return btoa(
    Array.from(new TextEncoder().encode(JSON.stringify(value)), (c) =>
      String.fromCharCode(c),
    ).join(""),
  );
}

export function validSettlement(
  value: unknown,
  network: string,
  payer: string,
  expectedId: string,
) {
  return (
    record(value) &&
    value.success === true &&
    value.network === network &&
    value.payer === payer &&
    value.transaction === expectedId &&
    /^0\.0\.\d+@\d{9,12}\.\d{1,9}$/.test(expectedId)
  );
}
