"use client";
import { useState } from "react";

import {
  decodeHeader,
  encodeHeader,
  parseChallenge,
  validSettlement,
  type Challenge,
  type Identity,
} from "../lib/checkout";
import {
  names,
  skus,
  transactionLink,
  units,
  type Chain,
  type Sku,
} from "../lib/statement";

const safeFetch = (url: string, headers?: HeadersInit) =>
  fetch(url, {
    headers,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(20000),
  });
async function encode(body: unknown) {
  const res = await fetch("/api/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw Error(
      "The native transfer could not be prepared. Check the payer and payee accounts.",
    );
  return res.json();
}
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  return (
    <button
      type="button"
      className="text-button"
      onClick={() =>
        void navigator.clipboard
          .writeText(text)
          .then(() => setCopied("Copied"))
          .catch(() => setCopied("Select the text to copy it"))
      }
    >
      {copied ?? label}
    </button>
  );
}
export function Buyer({
  name,
  protocol,
}: {
  name: string | null;
  protocol: Chain | null;
}) {
  const [sku, setSku] = useState<Sku>(skus[0]),
    [identity, setIdentity] = useState<Identity | null>(null),
    [challenge, setChallenge] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(""),
    [message, setMessage] = useState(""),
    [pair, setPair] = useState(""),
    [receipt, setReceipt] = useState(""),
    [fixing, setFixing] = useState<unknown>(null);
  const [pending, setPending] = useState<{
    proof: string;
    payer: string;
    transactionId: string;
  } | null>(null);
  async function resolve() {
    setBusy("Resolving name…");
    setMessage("");
    setChallenge(null);
    setIdentity(null);
    setReceipt("");
    setFixing(null);
    try {
      const res = await safeFetch("/api/identity"),
        data = await res.json();
      if (!res.ok) throw Error(data.error);
      const id: Identity = data;
      setIdentity(id);
      if (protocol && id.payee.toLowerCase() !== protocol.agent.toLowerCase())
        throw Error(
          "The verified ENS payee differs from the agent configured on the deployed Diamond.",
        );
      const endpoint = new URL(id.endpoint);
      if (
        endpoint.protocol !== "https:" ||
        endpoint.username ||
        endpoint.password
      )
        throw Error("The agent’s ENS endpoint must use HTTPS.");
      const url = new URL("fixings/" + sku, endpoint.href.replace(/\/*$/, "/"))
        .href;
      const response = await safeFetch(url);
      if (response.status !== 402)
        throw Error("The feed has no payable fixing for this machine yet.");
      setChallenge(
        parseChallenge(
          decodeHeader(response.headers.get("payment-required")),
          id,
          url,
        ),
      );
    } catch (e) {
      setMessage(
        e instanceof TypeError
          ? "The resolved feed could not be reached. Check the endpoint and retry."
          : e instanceof Error
            ? e.message
            : "Could not resolve a quote.",
      );
    } finally {
      setBusy("");
    }
  }
  async function buy() {
    if (!challenge || !identity || !protocol) return;
    setMessage("");
    setBusy("Connecting native wallet…");
    setPair("");
    let sent = false;
    try {
      let saved = pending;
      if (!saved) {
        const { nativeWallet } = await import("../lib/native-wallet");
        const wallet = await nativeWallet((uri) => {
          setPair(uri);
          setBusy("Waiting for wallet pairing…");
        });
        setPair("");
        setBusy("Review the transfer in your wallet…");
        const { body, transactionId } = await encode({
          action: "prepare",
          offer: challenge.offer,
          payer: wallet.payer,
        });
        const signature = await wallet.sign(body);
        const { transaction } = await encode({
          action: "encode",
          signature,
          body,
        });
        saved = {
          payer: wallet.payer,
          transactionId,
          proof: encodeHeader({
            x402Version: 2,
            resource: challenge.resource,
            accepted: challenge.offer,
            payload: { transaction },
          }),
        };
        setPending(saved);
      }
      setBusy("Checking settlement…");
      sent = true;
      const response = await safeFetch(challenge.url, {
        "payment-signature": saved.proof,
      });
      const settled = decodeHeader(response.headers.get("payment-response"));
      if (
        !response.ok ||
        !validSettlement(
          settled,
          identity.network,
          saved.payer,
          saved.transactionId,
        )
      )
        throw Error("Unexpected settlement receipt");
      const result: unknown = await response.json();
      const proof = await encode({
        action: "verify",
        tx: saved.transactionId,
        fixing: result,
        payer: saved.payer,
        payee: identity.payee,
        sku,
        offer: challenge.offer,
      });
      if (
        proof.paymentConfirmed !== true ||
        proof.transaction !== saved.transactionId
      )
        throw Error("Mirror Node transfer is unconfirmed.");
      setReceipt(saved.transactionId);
      setPending(null);
      setChallenge(null);
      sent = false;
      if (proof.fixingVerified !== true)
        throw Error(
          "Payment settled, but a fresh fixing could not be verified at its evidence block. Keep the receipt.",
        );
      setFixing(result);
      setMessage("Payment confirmed. Publisher signature verified.");
    } catch (e) {
      setMessage(
        sent
          ? "Payment status is uncertain. Check your account before retrying the same signed request."
          : e instanceof Error
            ? e.message
            : "Wallet request failed.",
      );
    } finally {
      setPair("");
      setBusy("");
    }
  }
  const command =
    identity && challenge
      ? `bun run --cwd agent buy ${identity.name} ${sku} ${challenge.offer.amount}`
      : null;
  return (
    <section id="buy" className="purchase band">
      <div className="purchase-intro">
        <p className="kicker">x402 · TESTNET USDC</p>
        <h2>Get a signed fixing.</h2>
        <p>
          Start with the agent’s name. Verify its payment address, then buy the
          current annual price of a machine.
        </p>
      </div>
      <div className="purchase-form">
        <p className="field-label">Agent name on Sepolia</p>
        <div className="ens-value">{name ?? "Awaiting name configuration"}</div>
        <label htmlFor="buy-sku">Machine type</label>
        <select
          id="buy-sku"
          disabled={!!busy || !!pending}
          value={sku}
          onChange={(e) => {
            setSku(e.target.value as Sku);
            setChallenge(null);
            setMessage("");
            setReceipt("");
            setFixing(null);
          }}
        >
          {skus.map((s) => (
            <option key={s} value={s}>
              {names[s]}
            </option>
          ))}
        </select>
        {!pending && (
          <button className="btn" onClick={resolve} disabled={!!busy || !name}>
            Resolve price &amp; payee <span aria-hidden="true">↗</span>
          </button>
        )}
        {identity && (
          <dl className="checkout-dl">
            <div>
              <dt>Agent context</dt>
              <dd>{identity.context}</dd>
            </div>
            <div>
              <dt>Consenting accounts</dt>
              <dd>
                {identity.accounts.map((a) => (
                  <a key={a} href={"https://hashscan.io/testnet/account/" + a}>
                    {a}
                  </a>
                ))}
              </dd>
            </div>
            <div>
              <dt>Verified payee</dt>
              <dd>
                <a
                  href={"https://hashscan.io/testnet/account/" + identity.payTo}
                >
                  {identity.payTo}
                </a>
              </dd>
            </div>
            <div>
              <dt>Endpoint</dt>
              <dd>
                <a href={identity.endpoint}>{identity.endpoint}</a>
              </dd>
            </div>
            <div>
              <dt>Preferred asset</dt>
              <dd>
                {identity.assetId} · {identity.network}
              </dd>
            </div>
          </dl>
        )}
        {challenge && (
          <>
            <p className="quote-line">
              One fixing <strong>{units(challenge.offer.amount)} USDC</strong>
            </p>
            {process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID && (
              <button
                className="btn btn-dark"
                onClick={buy}
                disabled={!!busy || !protocol}
              >
                {pending
                  ? "Retry signed request"
                  : "Pay " + units(challenge.offer.amount) + " USDC"}
              </button>
            )}
            {command && (
              <details open={!process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID}>
                <summary>Buy from an agent</summary>
                <code className="command">{command}</code>
                <CopyButton text={command} label="Copy command" />
              </details>
            )}
          </>
        )}
        {pair && (
          <div>
            <p>Paste this pairing URI into a Hedera wallet on testnet.</p>
            <input aria-label="Wallet pairing URI" readOnly value={pair} />
            <CopyButton text={pair} label="Copy pairing URI" />
          </div>
        )}
        <div role="status">{busy || message}</div>
        {pending && (
          <a href={transactionLink(pending.transactionId)}>
            Check signed transfer on HashScan ↗
          </a>
        )}
        {receipt && (
          <a href={transactionLink(receipt)}>View settlement on HashScan ↗</a>
        )}
        {fixing !== null && (
          <details open>
            <summary>Signed fixing JSON</summary>
            <pre>{JSON.stringify(fixing, null, 2)}</pre>
          </details>
        )}
      </div>
    </section>
  );
}
