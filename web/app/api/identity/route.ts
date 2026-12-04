import { resolveAgent } from "../../../../identity";
export const dynamic = "force-dynamic";
export async function GET() {
  const name =
    process.env.ENS_AGENT_NAME ||
    (process.env.ENS_PARENT_NAME
      ? "feed." + process.env.ENS_PARENT_NAME
      : undefined);
  if (!name)
    return Response.json(
      { error: "The operator has yet to publish an agent name." },
      { status: 503 },
    );
  try {
    const id = await resolveAgent(name, {
      sepoliaRpc: process.env.SEPOLIA_RPC_URL,
      hederaRpc: process.env.HEDERA_RPC_URL,
    });
    return Response.json(
      {
        name: id.name,
        endpoint: id.endpoint,
        context: id.context,
        payee: id.payee,
        payTo: id.payTo,
        network: id.network,
        assetId: id.assetId,
        accounts: id.accounts,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      {
        error:
          "The agent’s name, payment preference and account consent could not all be verified on Sepolia. Try resolving again after the records are published.",
      },
      { status: 503 },
    );
  }
}
