import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // AGENTS.md is coordinator-owned execution guidance; keep `next dev` from rewriting it.
  agentRules: false,
  poweredByHeader: false,
  typedRoutes: true,
};

export default nextConfig;
