import { execFileSync } from "node:child_process"
import { delimiter } from "node:path"
import process from "node:process"
import { defineConfig } from "vite-plus"

import { executablePool } from "./scripts/vitest-executable-pool.ts"

/**
 * Node flags for benchmark runs (`vitest bench`). Without background compilation, V8 optimizes a
 * function as soon as it decides to, in the same thread, rather than whenever a background thread
 * finishes. Some benchmarks swung between two results from run to run without it, as V8 decided
 * differently in different runs.
 */
const benchExecArgv = process.argv.slice(2).includes("bench")
  ? ["--no-concurrent-recompilation"]
  : []

/**
 * One test project per Node binary listed in VITEST_NODE_EXECUTABLES, separated like PATH, each
 * named after its version. Without the variable, a single project in the Node running Vitest.
 */
function nodeProjects() {
  const executables = (process.env.VITEST_NODE_EXECUTABLES ?? "").split(delimiter).filter(Boolean)
  if (executables.length === 0) {
    return [{ extends: true, test: { name: "node", environment: "node", execArgv: benchExecArgv } }]
  }
  return executables.map((execPath) => {
    const version = execFileSync(execPath, ["--version"], { encoding: "utf8" }).trim()
    return {
      extends: true,
      test: {
        name: `node@${version.slice(1)}`,
        environment: "node",
        pool: executablePool(execPath),
        execArgv: benchExecArgv,
      },
    }
  })
}

// Commands live in package.json "scripts", which `vp run` also reads. Keep them there, not in a
// `run.tasks` block here, so `npm run`, `bun run`, and `vp run` all list the same commands.
export default defineConfig({
  staged: { "*": "vp check --fix" },
  // Run every test file in each environment the library supports. Benchmarks run under node only.
  test: {
    projects: [
      ...nodeProjects(),
      {
        extends: true,
        test: { name: "edge-runtime", environment: "edge-runtime", benchmark: { include: [] } },
      },
    ],
  },
  // Oxfmt settings. Vite+ reads these instead of a standalone .oxfmtrc.json.
  fmt: {
    ignorePatterns: ["dist", "jsr.json", "node_modules"],
    overrides: [
      {
        files: ["**/*.jsonc", "**/*.json"],
        options: {
          trailingComma: "none",
        },
      },
    ],
    semi: false,
    sortPackageJson: true,
    jsdoc: true,
    proseWrap: "never",
  },
  // Oxlint settings. Vite+ reads these instead of a standalone .oxlintrc.json.
  lint: {
    ignorePatterns: ["dist", "node_modules"],
    options: {
      typeAware: true,
      typeCheck: true,
      denyWarnings: true,
      reportUnusedDisableDirectives: "error",
    },
    plugins: ["typescript", "unicorn", "oxc", "import"],
    rules: {
      "import/no-relative-parent-imports": "warn",
      // The library must not write to the console. Tests and scripts are exempt below.
      "no-console": "error",
    },
    overrides: [
      {
        files: ["tests/**/*.ts"],
        env: {
          node: true,
        },
        plugins: ["typescript", "unicorn", "oxc", "import", "vitest"],
        rules: { "no-console": "off" },
      },
      {
        files: ["scripts/**/*.ts"],
        env: {
          node: true,
        },
        rules: { "no-console": "off" },
      },
    ],
  },
  pack: {
    entry: ["src/bigendian.ts", "src/mod.ts"],
    fixedExtension: false,
    root: "src",
    unbundle: true,
  },
})
