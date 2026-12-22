import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// Bundled into the app instead of shipped in node_modules: our shared types (TypeScript source) and the
// AI libraries (ESM-only; bundling keeps the installer small and avoids require() of ES modules).
const externalizeDeps = { exclude: ["@growmos/shared", "ai", "@ai-sdk/provider", "@ai-sdk/provider-utils", "@ai-sdk/gateway", "@ai-sdk/google", "@ai-sdk/anthropic", "@ai-sdk/openai", "@openrouter/ai-sdk-provider", "zod"] };

export default defineConfig({
  main: {
    build: { externalizeDeps },
  },
  preload: {
    build: { externalizeDeps },
  },
  renderer: {
    root: resolve(__dirname, "src/renderer"),
    build: {
      rollupOptions: { input: resolve(__dirname, "src/renderer/index.html") },
    },
    plugins: [react()],
  },
});
