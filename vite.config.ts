import { defineConfig } from "vite-plus"

// Commands live in package.json "scripts", which `vp run` also reads. Keep them there, not in a
// `run.tasks` block here, so `npm run`, `bun run`, and `vp run` all list the same commands.
export default defineConfig({
  staged: { "*": "vp check --fix" },
  // Run every test file in each environment the library supports. Benchmarks run under node only.
  test: {
    projects: [
      { extends: true, test: { name: "node", environment: "node" } },
      {
        extends: true,
        test: { name: "jsdom", environment: "jsdom", benchmark: { include: [] } },
      },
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
