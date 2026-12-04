import { isAddress, type Address, type Hex } from "viem";
import { isAccount } from "./payments";

export function required(key: string) {
  const value = process.env[key]?.trim();
  if (!value) throw Error("Set " + key);
  return value;
}
export function positive(key: string, defaultValue?: string) {
  const value = process.env[key] ?? defaultValue;
  if (!value || !/^[1-9]\d*$/.test(value))
    throw Error("Set a positive integer " + key);
  return BigInt(value);
}
export function addr(value: string, label: string): Address {
  if (!isAddress(value) || /^0x0{40}$/i.test(value))
    throw Error("Invalid " + label);
  return value;
}
export function key(name: string): Hex {
  const raw = required(name).replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/i.test(raw)) throw Error("Set raw ECDSA " + name);
  return ("0x" + raw) as Hex;
}
export function accountId(name: string) {
  const id = required(name);
  if (!isAccount(id)) throw Error("Invalid " + name);
  return id;
}
export function owners() {
  const accounts = required("OWNER_ACCOUNT_IDS")
    .split(",")
    .map((v) => v.trim());
  if (!accounts.every(isAccount))
    throw Error("OWNER_ACCOUNT_IDS must list numeric Hedera account IDs");
  return new Set([
    ...accounts,
    accountId("AGENT_ACCOUNT_ID"),
    accountId("HEDERA_OPERATOR_ID"),
  ]);
}
