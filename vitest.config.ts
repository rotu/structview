import { defineConfig } from "vitest/config"

// Run every test file in each environment the library supports: Node (whichever runs Vitest; CI
// runs the suite once per supported Node version) and edge-runtime. Benchmarks run under node only.
export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "node", environment: "node" } },
      {
        extends: true,
        test: { name: "edge-runtime", environment: "edge-runtime", benchmark: { include: [] } },
      },
    ],
  },
})
