import { defineConfig } from "tsdown"

// The npm package's dist/: one JavaScript file per source module, keeping src/'s layout
export default defineConfig({
  entry: ["src/bigendian.ts", "src/mod.ts"],
  fixedExtension: false,
  root: "src",
  unbundle: true,
})
