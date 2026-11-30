import { execFileSync } from "node:child_process"
import { delimiter } from "node:path"
import process from "node:process"
import { defineConfig } from "vitest/config"

import { executablePool } from "./scripts/vitest-executable-pool.ts"

/**
 * One test project per Node binary listed in VITEST_NODE_EXECUTABLES, separated like PATH, each
 * named after its version. Without the variable, a single project in the Node running Vitest.
 */
function nodeProjects() {
  const executables = (process.env.VITEST_NODE_EXECUTABLES ?? "").split(delimiter).filter(Boolean)
  if (executables.length === 0) {
    return [{ extends: true, test: { name: "node", environment: "node" } }]
  }
  return executables.map((execPath) => {
    const version = execFileSync(execPath, ["--version"], { encoding: "utf8" }).trim()
    return {
      extends: true,
      test: {
        name: `node@${version.slice(1)}`,
        environment: "node",
        pool: executablePool(execPath),
      },
    }
  })
}

// Run every test file in each environment the library supports. Benchmarks run under node only.
export default defineConfig({
  test: {
    projects: [
      ...nodeProjects(),
      {
        extends: true,
        test: { name: "edge-runtime", environment: "edge-runtime", benchmark: { include: [] } },
      },
    ],
  },
})
