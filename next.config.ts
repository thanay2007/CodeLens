import { randomUUID } from "node:crypto";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const nextConfig: NextConfig = {
  ...(process.env.CODELENS_NEXT_DIST_DIR
    ? { distDir: process.env.CODELENS_NEXT_DIST_DIR }
    : {}),
  poweredByHeader: false,
  output: "standalone",
  serverExternalPackages: ["postgres"],
  turbopack: { root: process.cwd() },
};

export default function config(phase: string): NextConfig {
  if (phase !== PHASE_DEVELOPMENT_SERVER) return nextConfig;

  // Webpack reuses chunk names in development. Share one cache key across
  // the dev CLI and its server worker so older chunks cannot hydrate new HTML.
  const deploymentId = (process.env.CODELENS_DEV_DEPLOYMENT_ID ??=
    randomUUID());
  return { ...nextConfig, deploymentId };
}
