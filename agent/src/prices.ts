import { keccak256, stringToHex, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";

export const skus = ["lightsail-nano", "lightsail-micro", "azure-b1s"] as const;
export type Sku = (typeof skus)[number];
export const machineId = (sku: string) => keccak256(stringToHex(sku));
const aws =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonLightsail/current/us-east-1/index.json";
const azure = new URL("https://prices.azure.com/api/retail/prices");
azure.searchParams.set(
  "$filter",
  "serviceName eq 'Virtual Machines' and armRegionName eq 'eastus' and armSkuName eq 'Standard_B1s' and priceType eq 'Consumption'",
);
export type Price = { sku: Sku; annualUsd6: string; source: string };
export type Fixing = Price & {
  v: 1;
  kind: "fixing";
  oracle: Address;
  blockNumber?: string;
  machineType: Hex;
  observedAt: number;
  signature: Hex;
};
export const fixingTypes = {
  Fixing: [
    { name: "machineType", type: "bytes32" },
    { name: "annualUsd6", type: "uint128" },
    { name: "observedAt", type: "uint64" },
  ],
} as const;

export function annualize(hourly: string) {
  if (!/^\d{1,8}(\.\d{1,12})?$/.test(hourly)) throw Error("Invalid hourly USD");
  const [whole, fraction = ""] = hourly.split(".");
  const denominator = 10n ** BigInt(fraction.length);
  const annual =
    (BigInt(whole + fraction) * 8760_000000n + denominator - 1n) / denominator;
  if (!annual) throw Error("Zero annual price");
  return annual.toString();
}

type Dimension = {
  unit: string;
  pricePerUnit: { USD: string };
  beginRange: string;
  endRange: string;
};
type AWS = {
  products: Record<string, { attributes: Record<string, string> }>;
  terms: {
    OnDemand: Record<
      string,
      Record<string, { priceDimensions: Record<string, Dimension> }>
    >;
  };
};
type AzurePage = {
  Items: {
    armSkuName: string;
    armRegionName: string;
    productName: string;
    meterName: string;
    currencyCode: string;
    unitOfMeasure: string;
    type: string;
    retailPrice: number;
    isPrimaryMeterRegion: boolean;
    effectiveStartDate: string;
  }[];
  NextPageLink: string | null;
};

export function awsPrices(catalog: AWS): Price[] {
  return (["Nano", "Micro"] as const).map((power) => {
    const products = Object.entries(catalog.products).filter(
      ([, { attributes: a }]) =>
        a.regionCode === "us-east-1" &&
        a.operatingSystem === "Linux" &&
        a.group === "Lightsail Container" &&
        a.power === power &&
        a.isfree === "No",
    );
    if (products.length !== 1)
      throw Error("Missing or ambiguous AWS " + power + " SKU");
    const product = products[0]![0];
    const dims = Object.values(catalog.terms.OnDemand[product] ?? {})
      .flatMap((t) => Object.values(t.priceDimensions))
      .filter(
        (d) => d.unit === "Hrs" && d.beginRange === "0" && d.endRange === "Inf",
      );
    if (dims.length !== 1) throw Error("Missing or ambiguous AWS hourly rate");
    return {
      sku: power === "Nano" ? "lightsail-nano" : "lightsail-micro",
      annualUsd6: annualize(dims[0]!.pricePerUnit.USD),
      source: aws,
    };
  });
}

export function azurePrice(page: AzurePage, now: number): Price {
  const prices = page.Items.filter(
    (p) =>
      p.armSkuName === "Standard_B1s" &&
      p.armRegionName === "eastus" &&
      p.productName === "Virtual Machines BS Series" &&
      p.meterName === "B1s" &&
      p.type === "Consumption" &&
      p.unitOfMeasure === "1 Hour" &&
      p.currencyCode === "USD" &&
      p.isPrimaryMeterRegion &&
      Date.parse(p.effectiveStartDate) <= now,
  );
  if (page.NextPageLink || prices.length !== 1)
    throw Error("Incomplete or ambiguous Azure price");
  return {
    sku: "azure-b1s",
    annualUsd6: annualize(String(prices[0]!.retailPrice)),
    source: azure.href,
  };
}

export async function json(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    redirect: "error",
    ...init,
  });
  if (!response.ok)
    throw Error(new URL(url).hostname + " returned HTTP " + response.status);
  return response.json();
}

export async function fetchPrices(): Promise<Price[]> {
  const [amazon, microsoft] = await Promise.all([json(aws), json(azure.href)]);
  return [
    ...awsPrices(amazon as AWS),
    azurePrice(microsoft as AzurePage, Date.now()),
  ];
}

export function typedFixing(
  address: Address,
  machineType: Hex,
  annualUsd6: string,
  observedAt: number,
) {
  return {
    domain: {
      name: "Rentless",
      version: "1",
      chainId: 296,
      verifyingContract: address,
    },
    primaryType: "Fixing",
    types: fixingTypes,
    message: {
      machineType,
      annualUsd6: BigInt(annualUsd6),
      observedAt: BigInt(observedAt),
    },
  } as const;
}

export async function signFixing(
  price: Price,
  signer: PrivateKeyAccount,
  address: Address,
  observedAt: number,
): Promise<Fixing> {
  const machineType = machineId(price.sku);
  const signature = await signer.signTypedData(
    typedFixing(address, machineType, price.annualUsd6, observedAt),
  );
  return {
    v: 1,
    kind: "fixing",
    oracle: address,
    ...price,
    machineType,
    observedAt,
    signature,
  };
}
