import {
  bytesToHex,
  concatHex,
  createPublicClient,
  decodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hashTypedData,
  hexToBytes,
  http,
  isAddress,
  isAddressEqual,
  namehash,
  padHex,
  parseAbi,
  recoverTypedDataAddress,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { normalize, packetToBytes } from "viem/ens";
import { hederaTestnet, sepolia } from "viem/chains";
import deployment from "../generated/ens-sepolia.json";

export const usdcId = "0.0.429274";
export const usdc = getAddress(padHex(toHex(429274), { size: 20 }));
export const hederaCoinType = (1n << 31n) + BigInt(hederaTestnet.id);
const resolver = parseAbi([
  "function resolve(bytes,bytes) view returns (bytes,address)",
]);
const records = parseAbi([
  "function data(bytes32,string) view returns (bytes)",
  "function text(bytes32,string) view returns (string)",
  "function addr(bytes32,uint256) view returns (bytes)",
]);
export const paymentPreference = concatHex(["0x0001000002012814", usdc]);

// Rentless accepts EVM-chain preferences; reject an unsupported profile as a whole.
export function prefersTestnetUsdc(record: Hex) {
  const bytes = hexToBytes(record);
  let found = false;
  for (let i = 0; i < bytes.length; ) {
    if (
      i + 6 > bytes.length ||
      bytes[i] !== 0 ||
      bytes[i + 1] !== 1 ||
      bytes[i + 2] !== 0 ||
      bytes[i + 3] !== 0
    )
      return false;
    const chainLength = bytes[i + 4];
    if (!chainLength) return false;
    const end = i + 5 + chainLength;
    if (end >= bytes.length || (chainLength > 1 && bytes[i + 5] === 0))
      return false;
    const size = bytes[end];
    if (size === undefined) return false;
    if ((size !== 0 && size !== 20) || end + 1 + size > bytes.length)
      return false;
    const chainId = BigInt(bytesToHex(bytes.slice(i + 5, end)));
    const target = bytesToHex(bytes.slice(end + 1, end + 1 + size));
    if (chainId === 296n && target.toLowerCase() === usdc.toLowerCase())
      found = true;
    i = end + 1 + size;
  }
  return found;
}

export function consent(name: string, account: Address, expiresAt: bigint) {
  return {
    domain: {
      name: "ENS Name Owned Accounts",
      version: "1",
      chainId: sepolia.id,
    },
    types: {
      Consent: [
        { name: "node", type: "bytes32" },
        { name: "accountChainId", type: "uint256" },
        { name: "account", type: "address" },
        { name: "expiresAt", type: "uint256" },
      ],
    },
    primaryType: "Consent",
    message: {
      node: namehash(normalize(name)),
      accountChainId: 296n,
      account,
      expiresAt,
    },
  } as const;
}
type ConsentVerifier = (
  account: Address,
  data: ReturnType<typeof consent>,
  signature: Hex,
) => Promise<boolean>;

export async function verifiedAccounts(
  name: string,
  listing: Hex,
  proofFor: (key: string) => Promise<Hex>,
  now: bigint,
  verify: ConsentVerifier,
): Promise<Address[]> {
  if ((listing.length - 2) % 64 !== 0 || listing.length > 2 + 64 * 64)
    throw Error("Invalid or oversized ENS account listing");
  const verified = await Promise.all(
    Array.from({ length: (listing.length - 2) / 64 }, async (_, i) => {
      const word = listing.slice(2 + 64 * i, 66 + 64 * i);
      if (!/^0{24}[0-9a-f]{40}$/i.test(word))
        throw Error("Malformed ENS account word");
      const account = getAddress("0x" + word.slice(24));
      if (account === zeroAddress) return;
      const proof = await proofFor(`accounts[296][${account.toLowerCase()}]`);
      try {
        const [expiresAt, signature] = decodeAbiParameters(
          [{ type: "uint256" }, { type: "bytes" }],
          proof,
        );
        if (
          expiresAt <= now ||
          expiresAt > now + 2n * 365n * 86400n ||
          signature === "0x"
        )
          return;
        if (await verify(account, consent(name, account, expiresAt), signature))
          return account;
      } catch {
        /* An invalid account proof cannot authorize payment. */
      }
    }),
  );
  return verified.filter(
    (account): account is Address => account !== undefined,
  );
}

export function authenticatedEndpoint(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error("Invalid ENS feed URL");
  return url.href;
}

export async function resolveAgent(
  input: string,
  options: { sepoliaRpc?: string; hederaRpc?: string } = {},
) {
  const name = normalize(input);
  if (!name.endsWith(".eth")) throw Error("Expected a Sepolia .eth name");
  const eth = createPublicClient({
    chain: sepolia,
    transport: http(
      options.sepoliaRpc ||
        process.env.SEPOLIA_RPC_URL ||
        "https://ethereum-sepolia-rpc.publicnode.com",
      { timeout: 8000, retryCount: 0 },
    ),
  });
  const hedera = createPublicClient({
    chain: hederaTestnet,
    transport: http(
      options.hederaRpc ||
        process.env.HEDERA_RPC_URL ||
        hederaTestnet.rpcUrls.default.http[0],
      { timeout: 8000, retryCount: 0 },
    ),
  });
  const [ethId, hederaId, block] = await Promise.all([
    eth.getChainId(),
    hedera.getChainId(),
    eth.getBlock(),
  ]);
  if (ethId !== sepolia.id || hederaId !== hederaTestnet.id)
    throw Error("Unexpected ENS or payment chain");
  const dns = toHex(packetToBytes(name)),
    node = namehash(name);
  async function read(call: Hex) {
    const [value] = await eth.readContract({
      address: getAddress(deployment.UpgradableUniversalResolverProxy),
      abi: resolver,
      functionName: "resolve",
      args: [dns, call],
      blockNumber: block.number,
    });
    return value;
  }
  async function data(key: string) {
    const value = await read(
      encodeFunctionData({
        abi: records,
        functionName: "data",
        args: [node, key],
      }),
    );
    return decodeAbiParameters([{ type: "bytes" }], value)[0];
  }
  async function text(key: string) {
    const value = await read(
      encodeFunctionData({
        abi: records,
        functionName: "text",
        args: [node, key],
      }),
    );
    return decodeAbiParameters([{ type: "string" }], value)[0];
  }
  const [context, url, prefs, listing, addr] = await Promise.all([
    text("agent-context"),
    text("agent-endpoint[x402]"),
    data("payment-preference"),
    data("accounts[296]"),
    read(
      encodeFunctionData({
        abi: records,
        functionName: "addr",
        args: [node, hederaCoinType],
      }),
    ),
  ]);
  if (!context.trim() || !prefersTestnetUsdc(prefs))
    throw Error("Missing agent context or Hedera USDC preference");
  const endpoint = authenticatedEndpoint(url);
  const [payee] = decodeAbiParameters([{ type: "bytes" }], addr);
  if (!isAddress(payee)) throw Error("Name has no Hedera payment address");
  const accounts = await verifiedAccounts(
    name,
    listing,
    data,
    BigInt(Math.floor(Date.now() / 1000)),
    async (account, typed, signature) => {
      const code = await hedera.getCode({ address: account });
      if (code && code !== "0x") {
        const value = await hedera.readContract({
          address: account,
          abi: parseAbi([
            "function isValidSignature(bytes32,bytes) view returns(bytes4)",
          ]),
          functionName: "isValidSignature",
          args: [hashTypedData(typed), signature],
        });
        return value === "0x1626ba7e";
      }
      return isAddressEqual(
        account,
        await recoverTypedDataAddress({ ...typed, signature }),
      );
    },
  );
  if (!accounts.some((a) => isAddressEqual(a, payee)))
    throw Error("ENS payee has no valid consent for this name");
  const origin =
    process.env.HEDERA_MIRROR_URL || "https://testnet.mirrornode.hedera.com";
  const response = await fetch(new URL("/api/v1/accounts/" + payee, origin), {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("Hedera account lookup unavailable");
  const mirror = (await response.json()) as {
    deleted?: boolean;
    account?: unknown;
    evm_address?: string;
  };
  if (
    mirror.deleted !== false ||
    typeof mirror.account !== "string" ||
    !/^0\.0\.\d+$/.test(mirror.account) ||
    !mirror.evm_address ||
    !isAddress(mirror.evm_address) ||
    !isAddressEqual(mirror.evm_address, payee)
  )
    throw Error("Hedera payee alias mismatch");
  return {
    name,
    endpoint,
    context,
    payTo: mirror.account,
    payee: getAddress(payee),
    accounts,
    asset: usdc,
    assetId: usdcId,
    network: "hedera:testnet" as const,
  };
}
