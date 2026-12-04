import {
  createPublicClient,
  decodeEventLog,
  erc4626Abi,
  getAddress,
  http,
  isHex,
  padHex,
  toEventSelector,
  toHex,
  zeroAddress,
  type Hex,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { deployments, rentlessAbi } from "../../generated/contracts";
import { machineId } from "../../agent/src/prices";
import {
  auditRow,
  record,
  skus,
  txHash,
  type Chain,
  type OracleRow,
  type Source,
  type Statement,
} from "./statement";
const rpc = () =>
  createPublicClient({
    chain: hederaTestnet,
    transport: http(process.env.HEDERA_RPC_URL || undefined, {
      timeout: 5000,
      retryCount: 0,
    }),
  });
const mirror = async (path: string): Promise<unknown> => {
  const base =
    process.env.HEDERA_MIRROR_URL || "https://testnet.mirrornode.hedera.com";
  const res = await fetch(new URL(path, base), {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
    redirect: "error",
  });
  if (!res.ok) throw Error("Mirror unavailable");
  return res.json();
};
async function read<T>(fetcher: () => Promise<T>): Promise<Source<T>> {
  try {
    return { state: "ready", data: await fetcher() };
  } catch {
    return { state: "unavailable" };
  }
}
const unconfigured = { state: "unconfigured" } as const;
export function rentQuery(active: string, now: number) {
  const query = new URLSearchParams({
    order: "desc",
    limit: "1",
    topic0: toEventSelector("RentPaid(uint256,address,uint256,uint256,uint64)"),
    topic1: padHex(toHex(BigInt(active)), { size: 32 }),
  });
  query.append("timestamp", "gte:" + String(now - 604799));
  query.append("timestamp", "lte:" + String(now));
  return query;
}
export async function snapshot(before?: string): Promise<Statement> {
  const client = rpc(),
    deployment = deployments[296],
    topic = process.env.HCS_TOPIC_ID,
    operator = process.env.HEDERA_OPERATOR_ID;
  const parent = process.env.ENS_PARENT_NAME,
    name = process.env.ENS_AGENT_NAME || (parent ? "feed." + parent : null);
  const active = process.env.HEDERA_MACHINE_ID || "1";
  const block = read(async () => {
    const [id, b] = await Promise.all([client.getChainId(), client.getBlock()]);
    if (id !== 296) throw Error("Wrong chain");
    return { block: b.number.toString(), time: Number(b.timestamp) };
  });
  const protocol = deployment
    ? read(async (): Promise<Chain> => {
        const b = await block;
        if (b.state !== "ready") throw Error("No verified block");
        const at = {
          address: deployment.address,
          abi: rentlessAbi,
          blockNumber: BigInt(b.data.block),
        } as const;
        const [config, fee, count, asset, publisher, rows] = await Promise.all([
          client.readContract({ ...at, functionName: "configuration" }),
          client.readContract({ ...at, functionName: "feedPrice" }),
          client.readContract({ ...at, functionName: "machineCount" }),
          client.readContract({
            ...at,
            abi: erc4626Abi,
            functionName: "asset",
          }),
          client.readContract({ ...at, functionName: "publisher" }),
          Promise.all(
            skus.map(async (sku): Promise<OracleRow> => {
              const key = machineId(sku);
              const fix = await client.readContract({
                ...at,
                functionName: "latestFixing",
                args: [key],
              });
              const principal = fix[1]
                ? await client
                    .readContract({ ...at, functionName: "quote", args: [key] })
                    .then(String)
                    .catch(() => null)
                : null;
              return {
                sku,
                annual: fix[1] ? String(fix[0]) : null,
                observed: fix[1] ? Number(fix[1]) : null,
                principal,
              };
            }),
          ),
        ]);
        let machine: Chain["machine"] = null;
        if (/^[1-9]\d*$/.test(active) && BigInt(active) <= count) {
          try {
            const [key, value, health, due, schedule] =
              await client.readContract({
                ...at,
                functionName: "position",
                args: [BigInt(active)],
              });
            if (due)
              machine = {
                id: active,
                sku: skus.find((sku) => machineId(sku) === key) ?? key,
                value: String(value),
                health: String(health),
                due: Number(due),
                schedule: schedule === zeroAddress ? null : schedule,
              };
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !error.message.includes("MachineMissing")
            )
              throw error;
          }
        }
        return {
          address: deployment.address,
          asset,
          publisher,
          agent: config.agent,
          simulatedAsset:
            getAddress(asset) !==
            getAddress("0x0000000000000000000000000000000000068CDA"),
          fee: String(fee),
          buffer: config.bufferBps,
          apy: config.yieldBps,
          machine,
          rows,
        };
      })
    : unconfigured;
  const activity =
    topic && /^0\.0\.\d+$/.test(topic) && operator
      ? read(async () => {
          const query = new URLSearchParams({ order: "desc", limit: "100" });
          if (before) query.set("sequencenumber", "lt:" + before);
          const data = await mirror(
            `/api/v1/topics/${topic}/messages?${query}`,
          );
          if (!record(data) || !Array.isArray(data.messages))
            throw Error("Invalid topic");
          const last: unknown = data.messages.at(-1);
          return {
            rows: data.messages
              .map((m) => auditRow(m, operator))
              .filter((r) => r !== null),
            next:
              record(data.links) &&
              data.links.next &&
              record(last) &&
              typeof last.sequence_number === "number"
                ? last.sequence_number
                : null,
          };
        })
      : unconfigured;
  const rent =
    deployment && /^[1-9]\d*$/.test(active)
      ? read(async () => {
          const q = rentQuery(active, Math.floor(Date.now() / 1000));
          const res = await mirror(
            `/api/v1/contracts/${deployment.address}/results/logs?${q}`,
          );
          if (!record(res) || !Array.isArray(res.logs))
            throw Error("Invalid logs");
          const log: unknown = res.logs[0];
          if (!log) return null;
          if (
            !record(log) ||
            !txHash(log.timestamp) ||
            !Array.isArray(log.topics) ||
            !log.topics.every((t) => typeof t === "string" && isHex(t)) ||
            typeof log.data !== "string" ||
            !isHex(log.data)
          )
            throw Error("Invalid rent log");
          const decoded = decodeEventLog({
            abi: rentlessAbi,
            eventName: "RentPaid",
            data: log.data,
            topics: log.topics as [Hex, ...Hex[]],
          });
          return {
            tx: log.timestamp,
            rent: String(decoded.args.rentUsd6),
            yield: String(decoded.args.yieldUsd6),
            time: Number(log.timestamp),
          };
        })
      : unconfigured;
  const [network, p, a, r] = await Promise.all([
    block,
    protocol,
    activity,
    rent,
  ]);
  return {
    name,
    topic: topic || null,
    checked: Date.now(),
    network,
    protocol: p,
    activity: a,
    rent: r,
  };
}
