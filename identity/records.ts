import {
  encodeAbiParameters,
  encodeFunctionData,
  padHex,
  parseAbi,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { normalize, packetToBytes } from "viem/ens";
import {
  authenticatedEndpoint,
  consent,
  hederaCoinType,
  paymentPreference,
} from "./index";

const writes = parseAbi([
  "function setText(bytes,string,string)",
  "function setData(bytes,string,bytes)",
  "function setAddress(bytes,uint256,bytes)",
  "function multicall(bytes[])",
]);
export async function recordBatch(
  input: string,
  endpoint: string,
  key: Hex,
  expiresAt: bigint,
) {
  const name = normalize(input),
    dns = toHex(packetToBytes(name)),
    signer = privateKeyToAccount(key);
  const signature = await signer.signTypedData(
    consent(name, signer.address, expiresAt),
  );
  const setData = (k: string, v: Hex) =>
    encodeFunctionData({
      abi: writes,
      functionName: "setData",
      args: [dns, k, v],
    });
  const setText = (k: string, v: string) =>
    encodeFunctionData({
      abi: writes,
      functionName: "setText",
      args: [dns, k, v],
    });
  const calls = [
    setText(
      "agent-context",
      "Rentless sells signed annual compute prices on Hedera testnet. Discover the feed with agent-endpoint[x402].",
    ),
    setText("agent-endpoint[x402]", authenticatedEndpoint(endpoint)),
    encodeFunctionData({
      abi: writes,
      functionName: "setAddress",
      args: [dns, hederaCoinType, signer.address],
    }),
    setData("payment-preference", paymentPreference),
    setData("accounts[296]", padHex(signer.address)),
    setData(
      `accounts[296][${signer.address.toLowerCase()}]`,
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "bytes" }],
        [expiresAt, signature],
      ),
    ),
  ];
  return encodeFunctionData({
    abi: writes,
    functionName: "multicall",
    args: [calls],
  });
}
if (import.meta.main) {
  const { AGENT_PRIVATE_KEY, ENS_AGENT_NAME, FEED_ORIGIN } = process.env;
  if (!AGENT_PRIVATE_KEY || !ENS_AGENT_NAME || !FEED_ORIGIN)
    throw Error("Set AGENT_PRIVATE_KEY, ENS_AGENT_NAME and FEED_ORIGIN");
  const key = AGENT_PRIVATE_KEY.replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/i.test(key)) throw Error("Invalid agent secp256k1 key");
  console.log(
    await recordBatch(
      ENS_AGENT_NAME,
      FEED_ORIGIN,
      `0x${key}`,
      BigInt(Math.floor(Date.now() / 1000) + 7 * 86400),
    ),
  );
}
