"use client";
import { useState } from "react";
import {
  createPublicClient,
  createWalletClient,
  custom,
  erc20Abi,
  formatUnits,
  parseEventLogs,
  isAddressEqual,
} from "viem";
import { hederaTestnet } from "viem/chains";
import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { connect, getAccount, switchChain } from "wagmi/actions";
import { rentlessAbi } from "../../generated/contracts";
import { machineId } from "../../agent/src/prices";
import {
  names,
  scan,
  timestamp,
  type Chain,
  type Sku,
  units,
} from "../lib/statement";
import { runTransaction, type TransactionState } from "../lib/transaction";

const errors = {
  PrincipalLimit: {
    message: "The required principal rose above your approved quote.",
    nextStep: "Refresh the fixing and review the new principal.",
  },
  FixingUnavailable: {
    message: "The oracle has no fresh fixing for this machine.",
    nextStep: "Wait for the next publisher update.",
  },
};
export function Endow({
  protocol,
  sku,
  onRefresh,
}: {
  protocol: Chain;
  sku: Sku;
  onRefresh: () => void;
}) {
  const [state, setState] = useState<TransactionState | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [action, setAction] = useState(""),
    [approval, setApproval] = useState<string | null>(null);
  const [position, setPosition] = useState("");
  const row = protocol.rows.find((r) => r.sku === sku),
    amount = row?.principal;
  async function endow() {
    if (!amount) return;
    setBusy(true);
    setError("");
    setState(null);
    setApproval(null);
    setPosition("");
    try {
      const config = createConfig({
        chains: [hederaTestnet],
        connectors: [injected()],
        transports: { [hederaTestnet.id]: http() },
      });
      const connector = config.connectors[0];
      if (!(await connector.getProvider()))
        throw Error(
          "Open this page in a browser with an EVM wallet that supports Hedera testnet.",
        );
      const { accounts } = await connect(config, { connector });
      if (getAccount(config).chainId !== 296)
        await switchChain(config, { chainId: 296 });
      const provider = await connector.getProvider({ chainId: 296 });
      if (!provider) throw Error("Reconnect your wallet on Hedera testnet.");
      const client = createPublicClient({
        chain: hederaTestnet,
        transport: custom(provider),
      });
      if ((await client.getChainId()) !== 296)
        throw Error("Switch your wallet to Hedera testnet.");
      const account = accounts[0],
        wallet = createWalletClient({
          chain: hederaTestnet,
          account,
          transport: custom(provider),
        });
      const current = await client.readContract({
        address: protocol.address,
        abi: rentlessAbi,
        functionName: "quote",
        args: [machineId(sku)],
      });
      if (current > BigInt(amount))
        throw Error(
          "The quote increased. Refresh this statement and review the new principal.",
        );
      const available = await client.readContract({
        address: protocol.asset,
        abi: erc20Abi,
        functionName: "allowance",
        args: [account, protocol.address],
      });
      const track = {
        transactionUrl: (hash: `0x${string}`) => scan + "/transaction/" + hash,
        onState: setState,
        contractErrors: errors,
        waitForReceipt: (
          hash: `0x${string}`,
          onReplacement: (
            hash: `0x${string}`,
            reason: "cancelled" | "replaced" | "repriced",
          ) => void,
        ) =>
          client.waitForTransactionReceipt({
            hash,
            onReplaced: (r) => onReplacement(r.transaction.hash, r.reason),
          }),
      };
      if (available < current) {
        setAction("Exact token approval");
        const result = await runTransaction({
          ...track,
          simulate: async () =>
            (
              await client.simulateContract({
                address: protocol.asset,
                abi: erc20Abi,
                functionName: "approve",
                args: [protocol.address, current],
                account,
              })
            ).request,
          sign: (req) => wallet.writeContract(req),
        });
        if (result.status !== "confirmed") return;
        setApproval(result.explorerUrl);
      }
      setAction("Machine endowment");
      const result = await runTransaction({
        ...track,
        simulate: async () =>
          (
            await client.simulateContract({
              address: protocol.address,
              abi: rentlessAbi,
              functionName: "endow",
              args: [machineId(sku), BigInt(amount)],
              account,
            })
          ).request,
        sign: (req) => wallet.writeContract(req),
      });
      if (result.status === "confirmed") {
        onRefresh();
        try {
          const receipt = await client.getTransactionReceipt({
            hash: result.hash,
          });
          const mint = parseEventLogs({
            abi: rentlessAbi,
            logs: receipt.logs,
            eventName: "MachineEndowed",
          }).find(
            (e) =>
              isAddressEqual(e.address, protocol.address) &&
              isAddressEqual(e.args.holder, account) &&
              e.args.machineType === machineId(sku),
          );
          if (!mint) throw Error("Missing mint event");
          const [, value, health, due] = await client.readContract({
            address: protocol.address,
            abi: rentlessAbi,
            functionName: "position",
            args: [mint.args.machineId],
            blockNumber: receipt.blockNumber,
          });
          setPosition(
            "Machine #" +
              mint.args.machineId +
              " · " +
              units(String(value)) +
              " " +
              (protocol.simulatedAsset ? "demo tokens" : "USDC") +
              " · " +
              Number(formatUnits(health, 18)).toFixed(2) +
              "× coverage · rent due " +
              timestamp(Number(due)),
          );
        } catch {
          setPosition(
            "Mint confirmed. The new position could not be read yet. Open the transaction receipt for its machine ID.",
          );
        }
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Wallet unavailable. Open your wallet and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="endow">
      <h3>Endow {names[sku]}</h3>
      <p>
        {amount
          ? units(amount) +
            " " +
            (protocol.simulatedAsset ? "demo tokens" : "testnet USDC") +
            " principal. Your wallet will request an exact approval if needed, followed by the mint."
          : "Waiting for a fresh mint quote."}
      </p>
      <button
        className="btn btn-dark"
        onClick={endow}
        disabled={busy || !amount}
      >
        Review in wallet
      </button>
      <div role="status">
        {error ||
          (state && (
            <>
              {action} · {state.status}
              {state.status === "failed" && (
                <p>
                  {state.message} {state.nextStep}
                </p>
              )}
            </>
          ))}
      </div>
      {approval && <a href={approval}>Approval on HashScan ↗</a>}
      {state && "explorerUrl" in state && state.explorerUrl && (
        <a href={state.explorerUrl}>Transaction on HashScan ↗</a>
      )}
    </div>
  );
}
