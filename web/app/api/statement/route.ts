import { snapshot } from "../../../lib/snapshot";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const cursor = new URL(request.url).searchParams.get("before") || undefined;
  if (cursor && !/^[1-9]\d{0,15}$/.test(cursor))
    return Response.json({ error: "Invalid sequence number" }, { status: 400 });
  return Response.json(await snapshot(cursor), {
    headers: { "Cache-Control": "no-store" },
  });
}
