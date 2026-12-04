import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  http,
  isAddressEqual,
  keccak256,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { rentlessAbi, deployments } from "../../generated/contracts";
import { addr, key, positive, required } from "./config";
import {
  fetchPrices,
  machineId,
  signFixing,
  skus,
  type Fixing,
  type Sku,
} from "./prices";
import { Store, type Decision } from "./store";
import {
  chooseArgs,
  materialObservation,
  think,
  validateChoice,
  type Observation,
} from "./model";
import { externalInput } from "./input";
import { flush } from "./hcs";

export async function connection() {
  const deployed = deployments[296]?.address;
  const address = addr(
    process.env.RENTLESS_DIAMOND_ADDRESS || deployed || "",
    "Rentless Diamond",
  );
  if (deployed && !isAddressEqual(address, deployed))
    throw Error("Configured Diamond differs from deployment receipt");
  const transport = http(required("HEDERA_RPC_URL"));
  const rpc = createPublicClient({ chain: hederaTestnet, transport });
  if ((await rpc.getChainId()) !== 296 || !(await rpc.getCode({ address })))
    throw Error("Expected a deployed Diamond on Hedera testnet");
  return { address, rpc, contract: { address, abi: rentlessAbi } as const };
}
type Chain = Awaited<ReturnType<typeof connection>>;
export async function fresh(store: Store, chain: Chain, sku: Sku) {
  const local = store.get<Fixing>("fixing:" + sku);
  if (
    !local ||
    local.oracle.toLowerCase() !== chain.address.toLowerCase() ||
    Date.now() / 1000 - local.observedAt > 36 * 3600
  )
    return;
  const blockNumber = await chain.rpc.getBlockNumber();
  const latest = await chain.rpc.readContract({
    ...chain.contract,
    blockNumber,
    functionName: "latestFixing",
    args: [machineId(sku)],
  });
  if (
    local.annualUsd6 === String(latest[0]) &&
    local.observedAt === Number(latest[1])
  )
    return { ...local, blockNumber: String(blockNumber) };
}

function caller(chain: Chain) {
  const account = privateKeyToAccount(key("AGENT_PRIVATE_KEY"));
  const wallet = createWalletClient({
    chain: hederaTestnet,
    account,
    transport: http(required("HEDERA_RPC_URL")),
  });
  return { account, wallet, ...chain };
}
type Signer = ReturnType<typeof caller>;
// Journal the signed bytes before broadcast; a lost acknowledgement can only rebroadcast that same transaction.
async function transact(c: Signer, store: Store, id: string, data: Hex) {
  let signed = store.get<Hex>("signed:" + id);
  if (!signed) {
    await c.rpc.call({ account: c.account.address, to: c.address, data });
    const prepared = await c.wallet.prepareTransactionRequest({
      account: c.account,
      to: c.address,
      data,
    });
    signed = await c.wallet.signTransaction(prepared);
    store.set("signed:" + id, signed);
  }
  const hash = keccak256(signed);
  const found = await c.rpc.getTransactionReceipt({ hash }).catch(() => null);
  if (!found) {
    try {
      await c.rpc.sendRawTransaction({ serializedTransaction: signed });
    } catch (error) {
      if (!(await c.rpc.getTransaction({ hash }).catch(() => null)))
        throw error;
    }
  }
  const receipt =
    found ?? (await c.rpc.waitForTransactionReceipt({ hash, timeout: 90000 }));
  const fee =
    (receipt.gasUsed * receipt.effectiveGasPrice + 9999999999n) / 10000000000n;
  store.logEvmFee(hash, fee, "agent");
  return { hash, status: receipt.status };
}

export async function publish(store: Store, c: Chain) {
  const prices = await fetchPrices();
  const signer = privateKeyToAccount(key("PUBLISHER_PRIVATE_KEY"));
  const [publisher, block] = await Promise.all([
    c.rpc.readContract({ ...c.contract, functionName: "publisher" }),
    c.rpc.getBlock(),
  ]);
  if (!isAddressEqual(signer.address, publisher))
    throw Error("Publisher does not own the configured oracle key");
  const sender = caller(c);
  for (const price of prices) {
    const prev = await fresh(store, c, price.sku);
    if (
      prev?.annualUsd6 === price.annualUsd6 &&
      Number(block.timestamp) - prev.observedAt < 12 * 3600
    )
      continue;
    let fixing = store.get<Fixing>("pending-fixing:" + price.sku);
    if (fixing && Number(block.timestamp) - fixing.observedAt > 36 * 3600)
      fixing = undefined;
    if (!fixing) {
      fixing = await signFixing(
        price,
        signer,
        c.address,
        Number(block.timestamp),
      );
      store.set("pending-fixing:" + price.sku, fixing);
    }
    const id = "fix:" + fixing.sku + ":" + fixing.observedAt;
    store.log(id, fixing);
    await flush(store);
    const latest = await c.rpc.readContract({
      ...c.contract,
      functionName: "latestFixing",
      args: [fixing.machineType],
    });
    if (BigInt(fixing.observedAt) > latest[1]) {
      const data = encodeFunctionData({
        abi: rentlessAbi,
        functionName: "publishFixing",
        args: [
          fixing.machineType,
          BigInt(fixing.annualUsd6),
          BigInt(fixing.observedAt),
          fixing.signature,
        ],
      });
      const result = await transact(sender, store, id, data);
      if (result.status !== "success") {
        store.set("pending-fixing:" + price.sku, null);
        throw Error("Relay reverted: " + result.hash);
      }
    }
    store.set("fixing:" + price.sku, fixing);
    store.set("pending-fixing:" + price.sku, null);
  }
}

async function observe(store: Store, c: Signer): Promise<Observation> {
  const position = positive("POSITION_ID");
  const [details, config, feedPrice] = await Promise.all([
    c.rpc.readContract({
      ...c.contract,
      functionName: "position",
      args: [position],
    }),
    c.rpc.readContract({ ...c.contract, functionName: "configuration" }),
    c.rpc.readContract({ ...c.contract, functionName: "feedPrice" }),
  ]);
  if (!isAddressEqual(config.agent, c.account.address))
    throw Error("Signer differs from configured agent");
  const [balance, allowance, fixings] = await Promise.all([
    c.rpc.readContract({
      abi: erc20Abi,
      address: config.asset,
      functionName: "balanceOf",
      args: [c.account.address],
    }),
    c.rpc.readContract({
      abi: erc20Abi,
      address: config.asset,
      functionName: "allowance",
      args: [c.account.address, c.address],
    }),
    Promise.all(
      skus.map(
        async (sku) =>
          [
            sku,
            await c.rpc.readContract({
              ...c.contract,
              functionName: "latestFixing",
              args: [machineId(sku)],
            }),
          ] as const,
      ),
    ),
  ]);
  const prices = Object.fromEntries(
    fixings
      .filter(
        ([, v]) => v[0] > 0n && Number(v[1]) + 36 * 3600 > Date.now() / 1000,
      )
      .map(([sku, v]) => [sku, String(v[0])]),
  );
  const machine = skus.find((s) => machineId(s) === details[0]);
  if (!machine || !prices[machine]) throw Error("Position has no fresh fixing");
  // A demo asset cannot represent earnings received as native testnet USDC.
  const actualUsdc = BigInt(config.asset) === 429274n;
  return {
    position: String(position),
    machine,
    annualUsd6: prices[machine],
    valueUsd6: String(details[1]),
    healthWad: String(details[2]),
    availableRevenueUsd6: String(actualUsdc ? store.revenueAvailable() : 0n),
    balanceUsd6: String(balance),
    allowanceUsd6: String(allowance),
    feedPriceUsd6: String(feedPrice),
    prices,
    grossRevenueUsd6: String(store.grossRevenue()),
  };
}
type Job = {
  id: string;
  fingerprint: string;
  obs: Observation;
  input: unknown;
  cost: string;
  modelId: string;
  usage?: { input_tokens: number; output_tokens: number };
};
export async function decide(store: Store, chain: Chain) {
  const c = caller(chain);
  let job = store.get<Job>("pending-decision");
  if (!job) {
    let obs = await observe(store, c);
    let fingerprint = keccak256(
      new TextEncoder().encode(materialObservation(obs)),
    );
    if (store.get<string>("observed") === fingerprint) return;
    const config = {
      key: required("ANTHROPIC_API_KEY"),
      model: required("ANTHROPIC_MODEL"),
      inputPrice: required("MODEL_INPUT_USD6_PER_MILLION"),
      outputPrice: required("MODEL_OUTPUT_USD6_PER_MILLION"),
    };
    if (!/^\d+$/.test(config.inputPrice) || !/^\d+$/.test(config.outputPrice))
      throw Error("Invalid model rates");
    if (process.env.EXTERNAL_INPUT_URL) {
      const metric = await externalInput(
        store,
        BigInt(obs.availableRevenueUsd6),
        BigInt(obs.balanceUsd6),
      ).catch(() => undefined);
      obs = { ...(await observe(store, c)), utilization: metric };
      fingerprint = keccak256(
        new TextEncoder().encode(materialObservation(obs)),
      );
    }
    const result = await think(obs, config);
    job = {
      id: result.id,
      fingerprint,
      obs,
      input: result.input,
      cost: result.cost,
      modelId: result.id,
      usage: result.usage,
    };
    store.set("pending-decision", job);
  }
  const { id, obs } = job;
  const ref = "decision:" + id;
  const end = (event: Decision) => {
    store.db.transaction(() => {
      store.log(ref + ":" + event.status, event);
      store.set("observed", job!.fingerprint);
      store.set("pending-decision", null);
    })();
  };
  const inference = job;
  const bookInference = (tx: string) =>
    store.log("inference:" + inference.modelId, {
      v: 1,
      kind: "ledger",
      category: "inference",
      unit: "USD6",
      amount: inference.cost,
      counterparty: "Anthropic/" + inference.modelId,
      tx,
      inputTokens: inference.usage?.input_tokens,
      outputTokens: inference.usage?.output_tokens,
    });
  let choice;
  try {
    choice = validateChoice(job.input);
  } catch {
    const invalid = {
      v: 1,
      kind: "decision",
      action: "hold",
      status: "refused",
      reason: "Invalid model tool response",
      alternative: "No transaction",
      observation: id,
    } as const;
    store.log(ref + ":refused", invalid);
    await flush(store);
    const tx = store.db
      .query<{ tx: string }, [string]>("SELECT tx FROM audit WHERE id=?")
      .get(ref + ":refused")?.tx;
    if (!tx) throw Error("Invalid model response audit pending");
    bookInference(tx);
    end(invalid);
  }
  if (choice) {
    const base = {
      v: 1,
      kind: "decision",
      action: choice.action,
      reason: choice.reason,
      alternative: choice.alternative,
      observation: id,
      amount: choice.amount,
      sku: choice.sku,
      position: obs.position,
      healthWad: obs.healthWad,
      availableRevenueUsd6: obs.availableRevenueUsd6,
      utilizationPct: obs.utilization?.utilizationPct,
    } as const;
    store.log(ref + ":proposed", { ...base, status: "proposed" });
    await flush(store);
    const tx = store.db
      .query<{ tx: string }, [string]>("SELECT tx FROM audit WHERE id=?")
      .get(ref + ":proposed")?.tx;
    if (!tx) throw Error("Decision has not reached HCS");
    bookInference(tx);
    if (choice.action === "hold") end({ ...base, status: "held" });
    else {
      try {
        chooseArgs(choice, obs);
      } catch (e) {
        end({ ...base, status: "refused", reason: String(e).slice(0, 180) });
        await flush(store);
        return;
      }
      const position = BigInt(obs.position);
      const action = choice.action;
      const data =
        action === "topUp"
          ? encodeFunctionData({
              abi: rentlessAbi,
              functionName: "topUp",
              args: [position, BigInt(choice.amount)],
            })
          : action === "migrate"
            ? encodeFunctionData({
                abi: rentlessAbi,
                functionName: "migrate",
                args: [position, machineId(choice.sku)],
              })
            : action === "windDown"
              ? encodeFunctionData({
                  abi: rentlessAbi,
                  functionName: "windDown",
                  args: [
                    position,
                    addr(required("POSITION_HOLDER"), "position holder"),
                  ],
                })
              : encodeFunctionData({
                  abi: rentlessAbi,
                  functionName: "setFeedPrice",
                  args: [BigInt(choice.amount)],
                });
      try {
        const result = await transact(c, store, ref, data);
        store.db.transaction(() => {
          if (action === "topUp" && result.status === "success")
            store.log("reinvest:" + result.hash, {
              v: 1,
              kind: "ledger",
              category: "reinvestment",
              unit: "USDC6",
              amount: choice.amount,
              tx: result.hash,
              counterparty: c.address,
            });
          end({
            ...base,
            status: result.status === "success" ? "confirmed" : "refused",
            tx: result.hash,
          });
        })();
      } catch (error) {
        if (store.get("signed:" + ref) || !/revert/i.test(String(error)))
          throw error;
        end({
          ...base,
          status: "refused",
          reason: "Contract simulation reverted. " + choice.reason,
        });
      }
    }
  }
  await flush(store);
}

export async function maintainRent(store: Store, chain: Chain) {
  const position = positive("POSITION_ID");
  const details = await chain.rpc.readContract({
    ...chain.contract,
    functionName: "position",
    args: [position],
  });
  const height = await chain.rpc.getBlock();
  const overdue = height.timestamp > details[3] + 60n;
  if (!overdue && BigInt(details[4]) !== 0n) return;
  const c = caller(chain);
  const method = overdue ? "payRent" : "armRent";
  const data = overdue
    ? encodeFunctionData({
        abi: rentlessAbi,
        functionName: "payRent",
        args: [position, details[3]],
      })
    : encodeFunctionData({
        abi: rentlessAbi,
        functionName: "armRent",
        args: [position],
      });
  const id = "rent-maintenance:" + method + ":" + position + ":" + details[3];
  await submitRentMaintenance(store, id, (attempt) =>
    transact(c, store, attempt, data),
  );
}

export async function submitRentMaintenance(
  store: Store,
  id: string,
  submit: (
    attempt: string,
  ) => Promise<{ status: "success" | "reverted"; hash: Hex }>,
) {
  const priorRevert = store.get<Hex>("rent-reverted:" + id);
  const result = await submit(priorRevert ? id + ":after:" + priorRevert : id);
  if (result.status === "reverted") {
    // Only final consensus failure releases the next attempt to sign a fresh transaction.
    store.set("rent-reverted:" + id, result.hash);
    throw Error("Rent maintenance reverted: " + result.hash);
  }
}
