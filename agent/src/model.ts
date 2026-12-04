import { json, skus, type Sku } from "./prices";
export const actions = [
  "hold",
  "topUp",
  "setFeedPrice",
  "migrate",
  "windDown",
] as const;
type Action = (typeof actions)[number];
export type Choice = {
  action: Action;
  amount: string;
  sku: Sku;
  reason: string;
  alternative: string;
};
export type Observation = {
  machine: string;
  position: string;
  valueUsd6: string;
  healthWad: string;
  availableRevenueUsd6: string;
  balanceUsd6: string;
  grossRevenueUsd6?: string;
  utilization?: { utilizationPct: number; observedAt: number };
  allowanceUsd6: string;
  feedPriceUsd6: string;
  prices: Record<string, string>;
  annualUsd6: string;
};
export function materialObservation(obs: Observation) {
  const health = BigInt(obs.healthWad);
  const coverage =
    health < 5n * 10n ** 17n
      ? "wind-down"
      : health < 10n ** 18n
        ? "underfunded"
        : (health / (5n * 10n ** 16n)).toString();
  return JSON.stringify([
    obs.position,
    obs.machine,
    coverage,
    obs.prices,
    obs.grossRevenueUsd6 ?? obs.availableRevenueUsd6,
    obs.balanceUsd6,
    obs.allowanceUsd6,
  ]);
}
export function validateChoice(value: unknown): Choice {
  if (!value || typeof value !== "object")
    throw Error("Invalid model tool response");
  const c = value as Record<string, unknown>;
  if (
    !actions.includes(c.action as Action) ||
    typeof c.amount !== "string" ||
    !/^\d{1,30}$/.test(c.amount) ||
    !skus.includes(c.sku as Sku) ||
    typeof c.reason !== "string" ||
    c.reason.trim().length < 3 ||
    Buffer.byteLength(c.reason) > 180 ||
    typeof c.alternative !== "string" ||
    c.alternative.trim().length < 3 ||
    Buffer.byteLength(c.alternative) > 150
  )
    throw Error("Invalid model decision fields");
  return c as Choice;
}
export function chooseArgs(c: Choice, state: Observation) {
  const amount = BigInt(c.amount);
  if (
    c.action === "topUp" &&
    (amount === 0n ||
      amount > BigInt(state.availableRevenueUsd6) ||
      amount > BigInt(state.balanceUsd6) ||
      amount > BigInt(state.allowanceUsd6))
  )
    throw Error("Requested top-up exceeds earned funds, balance, or approval");
  if (c.action === "setFeedPrice" && amount === 0n)
    throw Error("Feed price must be positive");
  if (
    c.action === "migrate" &&
    (!state.prices[c.sku] ||
      BigInt(state.prices[c.sku]!) >= BigInt(state.annualUsd6))
  )
    throw Error("Migration must reduce annual cost");
}

export async function think(
  obs: Observation,
  config: {
    model: string;
    key: string;
    inputPrice: string;
    outputPrice: string;
  },
) {
  if (!/^\d+$/.test(config.inputPrice) || !/^\d+$/.test(config.outputPrice))
    throw Error("Model rates must be USD micros per million tokens");
  const model = (await json("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": config.key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 384,
      system:
        "You operate one testnet compute endowment. Compare at least two choices; maximize long-term rent coverage and preserve earned cash. Health WAD is 1e18 at break-even. Use only the observed data. Top up from outside revenue only, within the approved allowance. Consider the paid utilization reading when weighing a downgrade. Migrate only to cheaper listed compute. The contract enforces policy. Give a concise rationale and rejected alternative. Supply amount in micro USDC, zero for no amount. A hold is legitimate.",
      messages: [{ role: "user", content: JSON.stringify(obs) }],
      tool_choice: { type: "tool", name: "decide" },
      tools: [
        {
          name: "decide",
          description: "Choose a single action",
          input_schema: {
            type: "object",
            additionalProperties: false,
            properties: {
              action: { type: "string", enum: actions },
              amount: { type: "string" },
              sku: { type: "string", enum: skus },
              reason: { type: "string", maxLength: 180 },
              alternative: { type: "string", maxLength: 150 },
            },
            required: ["action", "amount", "sku", "reason", "alternative"],
          },
        },
      ],
    }),
  })) as {
    id: string;
    content: { type: string; name?: string; input?: unknown }[];
    usage: { input_tokens: number; output_tokens: number };
  };
  const { input_tokens, output_tokens } = model.usage;
  if (
    !Number.isSafeInteger(input_tokens) ||
    input_tokens < 0 ||
    !Number.isSafeInteger(output_tokens) ||
    output_tokens < 0
  )
    throw Error("Invalid model usage");
  const cost =
    (BigInt(input_tokens) * BigInt(config.inputPrice) +
      BigInt(output_tokens) * BigInt(config.outputPrice) +
      999999n) /
    1000000n;
  return {
    id: model.id,
    cost: String(cost),
    usage: model.usage,
    input: model.content.find(
      (c) => c.type === "tool_use" && c.name === "decide",
    )?.input,
  };
}
