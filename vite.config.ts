import { defineConfig } from "vite-plus"

export default defineConfig({
  run: {
    tasks: {
      bench: {
        cache: false,
        command: "vitest bench --run",
      },
      build: {
        cache: false,
        command: "vp pack",
      },
      check: {
        command:
          "./scripts/sync-jsr-metadata.ts --check && vp fmt --check . && vp lint --type-aware",
      },
      "jsr:sync": {
        cache: false,
        command: "./scripts/sync-jsr-metadata.ts",
      },
      release: {
        cache: false,
        command: "./scripts/release.ts",
      },
      validate: {
        cache: false,
        command: "vp run check && vitest run && jsr publish --dry-run --allow-dirty",
      },
    },
  },
  staged: { "*": "vp check --fix" },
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
    },
    overrides: [
      {
        files: ["tests/**/*.ts"],
        env: {
          node: true,
        },
        plugins: ["typescript", "unicorn", "oxc", "import", "vitest"],
      },
      {
        files: ["scripts/**/*.ts"],
        env: {
          node: true,
        },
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
