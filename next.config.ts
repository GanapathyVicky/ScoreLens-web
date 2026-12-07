import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    resolveAlias: {
      "ort.bundle.min.mjs": "./node_modules/onnxruntime-web/dist/ort.bundle.min.mjs",
      fs: { browser: "./app/empty-module.ts" },
      path: { browser: "./app/empty-module.ts" },
      crypto: { browser: "./app/empty-module.ts" },
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
