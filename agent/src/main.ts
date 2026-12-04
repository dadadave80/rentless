import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { isAddressEqual } from "viem";
import { recoverInput } from "./input";
import { buy } from "./buyer";
import { connection, decide, fresh, maintainRent, publish } from "./chain";
import { syncBooks } from "./books";
import { accountId, key, owners, required } from "./config";
import { checkTopic, createTopic, flush } from "./hcs";
import { facilitatorFeePayer, feed, makeQuote } from "./payments";
import { fetchPrices, json } from "./prices";
import { recoverSales, settleDurably } from "./reconcile";
import { Store } from "./store";

function database() {
  const path = process.env.AGENT_DB || ".rentless/feed.sqlite";
  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.AGENT_DB || !isAbsolute(path))
  )
    throw Error(
      "Mount a persistent volume and set AGENT_DB to its absolute SQLite path",
    );
  mkdirSync(dirname(path), { recursive: true });
  // A separate SQLite lock leaves checkout writes available while excluding another signer process.
  const lease = new Database(path + ".runner.sqlite", { create: true });
  try {
    lease.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
  } catch {
    lease.close();
    throw Error("Another agent command already owns this database and signer");
  }
  process.once("exit", () => lease.close());
  return new Store(path);
}
function cors(response: Response) {
  response.headers.set("access-control-allow-origin", "*");
  response.headers.set("access-control-allow-methods", "GET, OPTIONS");
  response.headers.set("access-control-allow-headers", "payment-signature");
  response.headers.set(
    "access-control-expose-headers",
    "payment-required, payment-response",
  );
  return response;
}
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "prices") return fetchPrices();
  if (command === "init-topic") return createTopic();
  if (command === "buy") {
    const [name, sku, max] = args;
    if (!name || !sku || !max || !/^[1-9]\d*$/.test(max))
      throw Error("Usage: buy <ENS name> <SKU> <max price in micro-USDC>");
    return buy(name, sku, BigInt(max));
  }
  const store = database();
  if (command === "flush") return flush(store);
  const c = await connection();
  if (command === "publish") return publish(store, c);
  if (command === "decide") return decide(store, c);
  if (command === "rent") return maintainRent(store, c);
  if (command === "books") return syncBooks(store, c);
  if (command !== "serve")
    throw Error(
      "Use serve, prices, init-topic, publish, decide, books, flush or buy",
    );
  const origin = new URL(required("FEED_ORIGIN"));
  if (
    origin.protocol !== "https:" &&
    !["127.0.0.1", "localhost"].includes(origin.hostname)
  )
    throw Error("Set an HTTPS FEED_ORIGIN");
  const payTo = accountId("AGENT_ACCOUNT_ID");
  const topic = accountId("HCS_TOPIC_ID");
  const ownerAccounts = owners();
  const facilitator =
    process.env.X402_FACILITATOR_URL ?? "https://api.testnet.blocky402.com";
  if (new URL(facilitator).protocol !== "https:")
    throw Error("Expected HTTPS facilitator");
  const mirror =
    process.env.HEDERA_MIRROR_URL ?? "https://testnet.mirrornode.hedera.com";
  const identity = (await json(
    new URL("/api/v1/accounts/" + payTo, mirror).href,
  )) as { evm_address: string };
  if (
    !identity.evm_address ||
    !isAddressEqual(
      identity.evm_address as `0x${string}`,
      privateKeyToAccount(key("AGENT_PRIVATE_KEY")).address,
    )
  )
    throw Error("Feed payee does not match the agent key");
  await checkTopic(topic, mirror);
  const feePayer = facilitatorFeePayer(
    await json(facilitator.replace(/\/$/, "") + "/supported"),
  );
  const handle = feed({
    store,
    origin: origin.href,
    owners: ownerAccounts,
    topic,
    quote: async () =>
      makeQuote(
        await c.rpc.readContract({ ...c.contract, functionName: "feedPrice" }),
        payTo,
        feePayer,
      ),
    fixing: (sku) => fresh(store, c, sku),
    settle: (p, q, prepared) =>
      settleDurably(store, facilitator, mirror, p, q, prepared),
  });
  const port = Number(process.env.PORT ?? 8787);
  const server = Bun.serve({
    port,
    fetch: async (req) => {
      if (req.method === "OPTIONS")
        return cors(new Response(null, { status: 204 }));
      try {
        return cors(await handle(req));
      } catch (error) {
        console.error(
          "Feed request failed",
          error instanceof Error ? error.name : "error",
        );
        return cors(
          new Response(
            "Unable to verify or settle request. Retry with the same payment.",
            { status: 503 },
          ),
        );
      }
    },
  });
  console.log("Rentless feed listening on", server.port);
  // One writer owns this database and agent key. Each iteration finishes before the next begins.
  let lastPublish = 0;
  while (true) {
    const jobs: [string, () => Promise<void>][] = [];
    if (Date.now() - lastPublish > 15 * 60 * 1000)
      jobs.push([
        "publish",
        async () => {
          await publish(store, c);
          lastPublish = Date.now();
        },
      ]);
    jobs.push(
      ["sales", () => recoverSales(store, mirror, ownerAccounts)],
      ["vendor receipt", () => recoverInput(store, mirror)],
      ["books", () => syncBooks(store, c)],
      ["flush", () => flush(store)],
    );
    if (process.env.POSITION_ID)
      jobs.push(["rent", () => maintainRent(store, c)]);
    if (process.env.ANTHROPIC_API_KEY && process.env.POSITION_ID)
      jobs.push(["decide", () => decide(store, c)]);
    for (const [name, run] of jobs) {
      try {
        await run();
      } catch (error) {
        console.error(
          name,
          error instanceof Error
            ? error.message.replace(/https?:\/\/\S+/g, "[service]")
            : "failed",
        );
      }
    }
    await Bun.sleep(60_000);
  }
}
if (import.meta.main)
  main()
    .then((result) => {
      if (result !== undefined) console.log(JSON.stringify(result, null, 2));
    })
    .catch((error) => {
      console.error(
        error instanceof Error
          ? error.message.replace(/https?:\/\/\S+/g, "[service]")
          : "Command failed",
      );
      process.exitCode = 1;
    });
