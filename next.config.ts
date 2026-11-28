import type { NextConfig } from "next";

const config: NextConfig = {
  serverExternalPackages: ["pg", "@electric-sql/pglite"],
  typedRoutes: false,
  agentRules: false,
  outputFileTracingIncludes: { "/api/demo/send": ["./tests/fixtures/emails/*.json"], "/settings": ["./tests/fixtures/emails/*.json"] },
};

export default config;
