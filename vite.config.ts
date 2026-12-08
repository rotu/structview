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
        command: "vp fmt --check . && vp lint --type-aware",
      },
      release: {
        cache: false,
        command: "./scripts/release.ts",
      },
      validate: {
        cache: false,
        command: "vp run check && vitest run",
      },
    },
  },
  staged: { "*": "vp check --fix" },
  pack: {
    entry: ["src/bigendian.ts", "src/mod.ts"],
    fixedExtension: false,
    root: "src",
    unbundle: true,
  },
})
