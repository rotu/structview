import { defineConfig } from "tsdown"

/** Where the source is */
const SRC = "src"

// The npm package, in dist/: bundled JavaScript with source maps (which embed the TypeScript source,
// so debuggers show it), and declarations
export default defineConfig({
  // Write package.json's exports from the entry points. tsdown makes only an entry named index the
  // package root ("."), so turn the "./mod" it writes for mod.ts into "."
  exports: {
    // package.json's bin runs the command-line tool, which is not for importing
    customExports({ "./mod": root, "./cli/structview-doc": _cli, ...rest }) {
      if (root === undefined) {
        throw new Error('tsdown wrote no "./mod" export to make the package root')
      }
      return { ".": root, ...rest }
    },
    legacy: false,
    bin: { "structview-doc": `${SRC}/cli/structview-doc.ts` },
  },
  // Declarations from oxc, without TypeScript: exports must have explicit types, as for
  // isolatedDeclarations (not set in tsconfig.json, where allowJs rules it out), or the build fails
  dts: { generator: "oxc" },
  entry: [`${SRC}/bigendian.ts`, `${SRC}/cli/structview-doc.ts`, `${SRC}/doc.ts`, `${SRC}/mod.ts`],
  fixedExtension: false,
  // Name shared chunks after their module (fields.js), with no content hash, so the files keep their
  // names from one build to the next and diff cleanly
  hash: false,
  root: SRC,
  sourcemap: true,
  // Check the packed package after building: publint for package.json mistakes, and arethetypeswrong
  // that every export resolves to JavaScript with types, under Node's ESM resolution and bundlers'
  // (esm-only: not node10, which ignores exports, nor require from CommonJS). Problems fail the build
  publint: true,
  attw: { profile: "esm-only", level: "error" },
})
