import SignClient from "@walletconnect/sign-client";
let client: Promise<SignClient> | undefined;
export async function nativeWallet(onPair: (uri: string) => void) {
  const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
  if (!projectId)
    throw Error(
      "Browser wallet pairing is unavailable. Use the agent command shown below.",
    );
  const origin = location.origin;
  client ??= SignClient.init({
    projectId,
    metadata: {
      name: "Rentless",
      description: "Buy a signed compute fixing on Hedera testnet",
      url: origin,
      icons: [origin + "/icon.svg"],
    },
  }).catch((e) => {
    client = undefined;
    throw e;
  });
  const wallet = await client;
  const chainId = "hedera:testnet",
    method = "hedera_signTransaction";
  const testAccount = (id: string) =>
    /^hedera:testnet:0\.0\.[1-9]\d*$/.test(id);
  let session = wallet.session
    .getAll()
    .find(
      (s) =>
        s.expiry > Date.now() / 1000 &&
        s.namespaces.hedera?.methods.includes(method) &&
        s.namespaces.hedera.accounts.some(testAccount),
    );
  if (!session) {
    const { uri, approval } = await wallet.connect({
      requiredNamespaces: {
        hedera: { chains: [chainId], methods: [method], events: [] },
      },
    });
    if (uri) onPair(uri);
    session = await approval();
  }
  const signer = session.namespaces.hedera?.accounts.find(testAccount);
  if (!signer)
    throw Error("Connect a Hedera testnet wallet with a numeric account ID.");
  const topic = session.topic;
  return {
    payer: signer.split(":")[2],
    sign: async (body: string) => {
      const result = await wallet.request<{ signatureMap: string }>({
        topic,
        chainId,
        request: {
          method,
          params: { signerAccountId: signer, transactionBody: body },
        },
      });
      return result.signatureMap;
    },
  };
}
