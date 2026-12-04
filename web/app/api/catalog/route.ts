import { fetchPrices } from "../../../../agent/src/prices";
// Provider catalogs change less frequently than Hedera blocks. Keep one refresh in flight per server.
let cached:
  | Promise<{
      prices: Awaited<ReturnType<typeof fetchPrices>>;
      checked: number;
    }>
  | undefined;
let expires = 0;
export async function GET() {
  if (!cached || Date.now() >= expires) {
    expires = Date.now() + 300_000;
    cached = fetchPrices()
      .then((prices) => ({ prices, checked: Date.now() }))
      .catch((e) => {
        cached = undefined;
        throw e;
      });
  }
  try {
    return Response.json(await cached, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=60",
      },
    });
  } catch {
    return Response.json(
      { error: "Provider catalogs are currently unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
