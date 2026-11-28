import { defineConfig } from "vite-plus"

// Commands live in package.json "scripts", which `vp run` also reads. Keep them there, not in a
// `run.tasks` block here, so `npm run`, `bun run`, and `vp run` all list the same commands.
export default defineConfig({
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
