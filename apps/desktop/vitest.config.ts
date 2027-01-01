import { defineConfig } from "vitest/config";

// Roomy on purpose: a busy PC or a slow build machine must not fail a test that only needed longer.
export default defineConfig({ test: { testTimeout: 20_000 } });
