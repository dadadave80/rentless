import { getAddress, isAddress } from "viem";

// The Sepolia table links its ABIs to a specific contracts-v2 commit.
const docs = "https://docs.ens.domains/learn/deployments/";
const page = await fetch(docs, { signal: AbortSignal.timeout(20000) });
if (!page.ok) throw Error(`ENS deployments HTTP ${page.status}`);
const html = await page.text();
const names = ["ETHRegistrar", "UpgradableUniversalResolverProxy"] as const;
const output: Record<string, string> = {};
for (const contract of names) {
  const path = html.match(
    new RegExp(
      "ensdomains/contracts-v2/blob/([a-f0-9]{40})/contracts/deployments/sepolia/" +
        contract +
        "\\.json",
    ),
  );
  if (!path) throw Error(`No official Sepolia ABI link for ${contract}`);
  const url =
    "https://raw.githubusercontent.com/" + path[0].replace("/blob/", "/");
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error(`Deployment artifact HTTP ${response.status}`);
  const artifact = await response.json();
  if (!isAddress(artifact.address))
    throw Error("Invalid ENS deployment artifact");
  if (output.revision && output.revision !== path[1])
    throw Error("Mixed ENS deployment revisions");
  output.revision = path[1];
  output[contract] = getAddress(artifact.address);
}
const file = Bun.file(new URL("../generated/ens-sepolia.json", import.meta.url));
const result = JSON.stringify(output, null, 2) + "\n";
if (Bun.argv[2] === "--check") {
  if ((await file.text()) !== result) throw Error("Sepolia contracts changed. Refresh and review the ENS deployment manifest.");
} else {
  await Bun.write(file, result);
}
