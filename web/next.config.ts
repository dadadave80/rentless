import type { NextConfig } from "next";
import path from "node:path";
const config: NextConfig = {
  serverExternalPackages: ["@hiero-ledger/sdk", "@hiero-ledger/proto"],
  outputFileTracingRoot: path.resolve(import.meta.dirname, ".."),
  turbopack: { root: path.resolve(import.meta.dirname, "..") },
};
export default config;
