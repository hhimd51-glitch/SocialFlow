import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,

  // PGlite is the embedded Postgres used in local mode (no DATABASE_URL). It ships
  // WASM and data files that must be loaded from node_modules, not bundled.
  serverExternalPackages: ["@electric-sql/pglite"],

  // Local mode never runs on Vercel, so keep the embedded database out of the
  // deployed function bundles.
  outputFileTracingExcludes: process.env.VERCEL
    ? { "*": ["node_modules/@electric-sql/**"] }
    : undefined,

  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
