"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import type { Price } from "../../agent/src/prices";
import { Buyer } from "./buyer";
import {
  names,
  hasFreshFixing,
  zeroYieldRunway,
  scan,
  skus,
  timestamp,
  transactionLink,
  units,
  type AuditRow,
  type Source,
  type Statement,
  type Sku,
} from "../lib/statement";

const Endow = dynamic(() => import("./endow").then((m) => m.Endow), {
  loading: () => <p>Loading wallet controls…</p>,
});
const blank = (s?: Source<unknown>, entity = "source") =>
  !s
    ? "Checking " + entity + "…"
    : s.state === "unavailable"
      ? "The " + entity + " could not be read."
      : "Awaiting " + entity + " configuration.";
function Note({ children }: { children: React.ReactNode }) {
  return <p className="note">{children}</p>;
}
function Evidence({
  tx,
  children,
}: {
  tx?: string;
  children: React.ReactNode;
}) {
  const url = transactionLink(tx);
  return url ? (
    <a href={url} className="evidence">
      {children} <span aria-hidden="true">↗</span>
    </a>
  ) : null;
}
function unique(rows: AuditRow[]) {
  return [
    ...new Map(
      rows
        .slice()
        .reverse()
        .map((r) => [r.key, r]),
    ).values(),
  ].sort((a, b) => b.sequence - a.sequence);
}
export function Dashboard({ initialName }: { initialName: string | null }) {
  const [s, setS] = useState<Statement | null>(null),
    [failed, setFailed] = useState(false),
    [older, setOlder] = useState<AuditRow[]>([]),
    [next, setNext] = useState<number | null | undefined>(),
    [moreError, setMoreError] = useState(false),
    [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<Sku | null>(null),
    [now, setNow] = useState(0);
  const [catalog, setCatalog] = useState<{
    prices: Price[];
    checked: number;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const readCatalog = () => {
      void fetch("/api/catalog", { signal: controller.signal })
        .then(async (res) => {
          if (res.ok) setCatalog(await res.json());
        })
        .catch(() => {});
    };
    readCatalog();
    const timer = setInterval(readCatalog, 300000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  const latestRequest = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++latestRequest.current;
    try {
      const res = await fetch("/api/statement", {
        cache: "no-store",
        signal: AbortSignal.timeout(16000),
      });
      if (!res.ok) throw Error();
      const data: Statement = await res.json();
      if (request !== latestRequest.current) return;
      setS(data);
      setFailed(false);
      setNow(Date.now());
    } catch {
      if (request === latestRequest.current) setFailed(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 20000);
    const clock = setInterval(() => setNow(Date.now()), 10000);
    return () => {
      clearInterval(id);
      clearInterval(clock);
      latestRequest.current++;
    };
  }, [refresh]);
  const protocol = s?.protocol.state === "ready" ? s.protocol.data : null,
    network = s?.network.state === "ready" ? s.network.data : null;
  const activity = s?.activity.state === "ready" ? s.activity.data : null,
    items = unique([...(activity?.rows ?? []), ...older]);
  const current = protocol?.machine,
    health = current ? Number(formatUnits(BigInt(current.health), 18)) : null;
  const reserve = protocol ? protocol.buffer / 10000 : null;
  const reference =
    !current && catalog?.prices.find((p) => p.sku === "lightsail-nano");
  const runway = zeroYieldRunway(current, protocol?.rows ?? []);
  const coverage =
    !current || !protocol
      ? "Awaiting endowment"
      : BigInt(current.health) < 10n ** 18n
        ? "Underfunded"
        : BigInt(current.health) < BigInt(protocol.buffer) * 10n ** 14n
          ? "Watch"
          : "Healthy";
  const blockCurrent = network && now / 1000 - network.time <= 120 && !failed;
  const decisions = items.filter((i) => i.category === "decision"),
    ledger = items.filter((i) => !["decision", "fixing"].includes(i.category));
  const lastRent = s?.rent.state === "ready" ? s.rent.data : null;
  const name = s?.name ?? initialName;
  const canBuy = Boolean(
    name &&
      blockCurrent &&
      hasFreshFixing(protocol?.rows, Math.floor(now / 1000)),
  );
  const cursor = next === undefined ? activity?.next : next;
  async function loadEarlier() {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const res = await fetch("/api/statement?before=" + cursor);
      if (!res.ok) throw Error();
      const page: Statement = await res.json();
      if (page.activity.state !== "ready") throw Error();
      const a = page.activity.data;
      setOlder((prev) => unique([...prev, ...a.rows]));
      setNext(a.next);
    } catch {
      setMoreError(true);
    } finally {
      setLoadingMore(false);
    }
  }
  return (
    <>
      <header className="masthead">
        <a className="brand" href="#top" aria-label="Rentless home">
          <i className="mark" aria-hidden="true" />
          <span>Rentless</span>
        </a>
        <nav aria-label="Main navigation">
          <a href="#prices">Prices</a>
          <a href="#books">Books</a>
          <a href="#buy">
            Buy a fixing <span aria-hidden="true">↗</span>
          </a>
        </nav>
      </header>
      <main id="content">
        <section className="hero" id="top">
          <div className="hero-copy">
            <p className="kicker">
              <span className="rule-dot" /> AUTONOMOUS COMPUTE
            </p>
            <h1>
              An agent that
              <br />
              earns its <em>rent.</em>
            </h1>
            <p className="hero-summary">
              Rentless sells signed cloud prices and puts its earnings into a
              machine endowment. Hedera schedules its rent, even while the agent
              is offline.
            </p>
            <a className="btn btn-dark" href={canBuy ? "#buy" : "#prices"}>
              {canBuy ? "Get a signed fixing" : "Inspect compute prices"}{" "}
              <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div className="instrument">
            <div className="instrument-top">
              <span className="kicker">
                {reference ? "COMPUTE PRICE" : "ENDOWMENT COVERAGE"}
              </span>
              <span className="instrument-id">
                {reference ? "AWS / US EAST" : "HEDERA / 296"}
              </span>
            </div>
            <div className="instrument-number">
              {reference
                ? Number(
                    formatUnits(BigInt(reference.annualUsd6), 6),
                  ).toLocaleString("en-US", {
                    style: "currency",
                    currency: "USD",
                    maximumFractionDigits: 2,
                  })
                : health !== null
                  ? health.toLocaleString("en-US", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })
                  : "—"}
              <small>{reference ? "/yr" : "×"}</small>
            </div>
            <p className="instrument-description">
              {reference
                ? "Lightsail Nano · Linux container"
                : "Annual yield ÷ annual machine cost"}
            </p>
            {reference ? (
              <div className="reference-sources">
                <span>Source</span>
                <a href={reference.source}>AWS Price List ↗</a>
              </div>
            ) : (
              <>
                <div className="meter" aria-hidden="true">
                  <i
                    style={{
                      width:
                        health === null
                          ? "0%"
                          : Math.min(
                              100,
                              (100 * health) / Math.max(1, reserve ?? 1),
                            ) + "%",
                    }}
                  />
                </div>
                <div className="meter-label">
                  <span>0×</span>
                  <span>
                    {reserve
                      ? reserve.toFixed(2) + "× buffer"
                      : "1× break-even"}
                  </span>
                </div>
              </>
            )}
            <div className="instrument-bottom">
              <span className="status-chip">
                {reference
                  ? "Unsigned catalog price"
                  : protocol
                    ? coverage
                    : failed
                      ? "Update unavailable"
                      : s?.protocol.state === "unavailable"
                        ? "Read unavailable"
                        : "Awaiting deployment"}
              </span>
              <span>
                {reference && catalog
                  ? "Checked " + timestamp(catalog.checked / 1000).slice(11)
                  : "Simulated yield"}
              </span>
            </div>
          </div>
        </section>
        <div className="ticker">
          <div>
            <span className={"net-dot" + (blockCurrent ? " active" : "")} />
            <strong>Hedera testnet</strong>
          </div>
          <div>
            {network ? (
              <>
                <a href={scan + "/block/" + network.block}>
                  Block {BigInt(network.block).toLocaleString("en-US")} ↗
                </a>{" "}
                <span>
                  · {blockCurrent ? "observed" : "last observed"}{" "}
                  {timestamp(network.time).slice(11)}
                </span>
              </>
            ) : s ? (
              "RPC unavailable"
            ) : (
              "Reading current block…"
            )}
          </div>
          <button className="text-button" onClick={() => void refresh()}>
            Refresh <span aria-hidden="true">⟳</span>
          </button>
        </div>
        {failed && (
          <p role="status" className="warning">
            The statement could not refresh.{" "}
            {s
              ? "Figures are from " + timestamp(s.checked / 1000) + "."
              : "Retry when the connection recovers."}
          </p>
        )}
        <section id="prices" className="band">
          <div className="section-header">
            <div>
              <p className="kicker">PRICE PUBLISHER</p>
              <h2>Compute fixings</h2>
            </div>
            <span>Annual price · USD</span>
          </div>
          <div className="price-table">
            <div className="price-head">
              <span>Machine</span>
              <span>Annual price</span>
              <span>Evidence</span>
              <span />
            </div>
            {skus.map((sku) => {
              const source = catalog?.prices.find((p) => p.sku === sku);
              const r = protocol?.rows.find((x) => x.sku === sku),
                fix =
                  r &&
                  items.find(
                    (i) =>
                      i.category === "fixing" &&
                      i.sku === sku &&
                      i.observed === r.observed &&
                      i.amount === r.annual,
                  );
              return (
                <div className="price-row" key={sku}>
                  <div className="sku">
                    <span className="provider-glyph" aria-hidden="true">
                      {sku.startsWith("azure") ? "▧" : "▤"}
                    </span>
                    <div>
                      <strong>{names[sku]}</strong>
                      <small>
                        {sku.startsWith("azure")
                          ? "Microsoft Azure · East US"
                          : "AWS Lightsail · US East"}
                      </small>
                    </div>
                  </div>
                  <div className="price">
                    {r?.annual
                      ? "$" + units(r.annual)
                      : source
                        ? "$" + units(source.annualUsd6)
                        : "—"}
                  </div>
                  <div className="source">
                    {r?.observed ? (
                      <>
                        {timestamp(r.observed)}
                        <br />
                        {fix ? (
                          <Evidence tx={fix.time}>HCS #{fix.sequence}</Evidence>
                        ) : (
                          <span>Oracle read</span>
                        )}
                      </>
                    ) : source ? (
                      <a href={source.source}>Unsigned provider catalog ↗</a>
                    ) : protocol ? (
                      "Awaiting first fixing"
                    ) : (
                      blank(s?.protocol, "oracle")
                    )}
                  </div>
                  <div>
                    {r?.principal && (
                      <button
                        className="text-button"
                        onClick={() =>
                          setSelected(selected === sku ? null : sku)
                        }
                        aria-expanded={selected === sku}
                      >
                        {selected === sku ? "Close" : "Endow"} ↗
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {selected && protocol && (
            <Endow
              key={selected}
              sku={selected}
              protocol={protocol}
              onRefresh={() => void refresh()}
            />
          )}
        </section>
        <section className="band">
          <div className="section-header">
            <div>
              <p className="kicker">SCHEDULE SERVICE</p>
              <h2>Machine rent</h2>
            </div>
            {protocol && (
              <a href={scan + "/contract/" + protocol.address}>
                View contract ↗
              </a>
            )}
          </div>
          <dl className="metrics">
            <div>
              <dt>Endowed principal and yield</dt>
              <dd>{current ? units(current.value) : "—"}</dd>
              <small>
                {protocol?.simulatedAsset
                  ? "Labelled demo asset"
                  : "Testnet USDC"}
              </small>
            </div>
            <div>
              <dt>Next rent due</dt>
              <dd className="date">{current ? timestamp(current.due) : "—"}</dd>
              <small>
                {current?.schedule ? (
                  <a
                    href={
                      scan +
                      "/schedule/0.0." +
                      BigInt(current.schedule).toString()
                    }
                  >
                    View booking ↗
                  </a>
                ) : current ? (
                  "No active booking"
                ) : (
                  "Awaiting machine"
                )}
              </small>
            </div>
            <div>
              <dt>Last provider payment · 7 days</dt>
              <dd>{lastRent ? units(lastRent.rent) : "—"}</dd>
              <small>
                {lastRent ? (
                  <Evidence tx={lastRent.tx}>Confirmed on HashScan</Evidence>
                ) : s?.rent.state === "unavailable" ? (
                  "Receipt unavailable"
                ) : (
                  "Simulated bill · testnet transfer"
                )}
              </small>
            </div>
          </dl>
          {runway && (
            <Note>
              <strong>Zero-yield runway</strong> · {runway.years} years of rent
              at the machine’s on-chain annual price of ${runway.annual},
              observed {timestamp(runway.observed)}.
            </Note>
          )}
          {protocol && (
            <Note>
              Simulated annual yield {(protocol.apy / 100).toFixed(2)}% · Target
              coverage {(protocol.buffer / 10000).toFixed(2)}×. Rent is paid to
              a testnet provider address.
            </Note>
          )}
        </section>
        <section className="band activity" id="decisions">
          <div className="section-header">
            <div>
              <p className="kicker">HEDERA CONSENSUS SERVICE</p>
              <h2>Agent decisions</h2>
            </div>
            {s?.topic && <a href={scan + "/topic/" + s.topic}>View topic ↗</a>}
          </div>
          {decisions.length ? (
            <ol className="decisions">
              {decisions.map((row) => (
                <li key={row.key}>
                  <div className="receipt-meta">
                    <span>{row.status}</span>{" "}
                    <Evidence tx={row.time}>HCS #{row.sequence}</Evidence>
                  </div>
                  <h3>{row.title}</h3>
                  <p>{row.detail}</p>
                  <p>
                    <strong>Alternative considered</strong> {row.alternative}
                  </p>
                  <Evidence tx={row.tx}>Transaction</Evidence>
                </li>
              ))}
            </ol>
          ) : (
            <Note>
              {activity
                ? "No decision in the messages shown."
                : blank(s?.activity, "decision topic")}
            </Note>
          )}
        </section>
        <section id="books" className="band">
          <div className="section-header">
            <div>
              <p className="kicker">OPERATING STATEMENT</p>
              <h2>The books</h2>
            </div>
            <span>Hedera testnet</span>
          </div>
          {ledger.length ? (
            <div className="ledger">
              {ledger.map((r) => (
                <div className="ledger-entry" key={r.key}>
                  <div>
                    <strong>{r.title}</strong>
                    <small>
                      {r.detail}
                      {r.funding ? " · " + r.funding : ""}
                    </small>
                  </div>
                  <span>
                    {r.shares ? (
                      <>
                        {units(r.shares)} vault shares
                        <small>Nominal invoice · {units(r.amount!)} USD</small>
                      </>
                    ) : (
                      <>
                        {units(r.amount!, r.unit === "tinybar" ? 8 : 6)}{" "}
                        {r.unit === "tinybar"
                          ? "HBAR"
                          : r.unit === "USDC6"
                            ? "USDC"
                            : "USD"}
                      </>
                    )}
                  </span>
                  <div>
                    <Evidence tx={r.tx}>Transaction</Evidence>
                    <br />
                    <Evidence tx={r.time}>HCS #{r.sequence}</Evidence>
                    {r.fee && (
                      <>
                        <br />
                        <Evidence tx={r.fee.tx}>
                          Posting fee · {r.fee.funding}
                        </Evidence>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Note>
              {activity
                ? "No ledger entries in the messages shown."
                : blank(s?.activity, "ledger topic")}
            </Note>
          )}
          <p className="fineprint">
            Owner capital, payments from external buyers and expenses are
            recorded separately. Inference amounts are metered estimates in USD.
          </p>
          {cursor && (
            <button
              className="text-button"
              onClick={loadEarlier}
              disabled={loadingMore}
            >
              {loadingMore ? "Loading…" : "Load earlier HCS records"}
            </button>
          )}
          {moreError && (
            <Note>Earlier records could not be read. Try again.</Note>
          )}
        </section>
        <Buyer name={name} protocol={protocol} />
      </main>
      <footer>
        <span className="brand">
          <i className="mark" aria-hidden="true" />
          Rentless
        </span>
        <span>Testnet only · Built for ETHGlobal Agentic Markets</span>
      </footer>
    </>
  );
}
