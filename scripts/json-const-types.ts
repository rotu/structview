#!/usr/bin/env node
/**
 * @file Write a declaration file giving a JSON file's exact literal type, so that importing the
 *   JSON gives `"u4"` rather than `string` (TypeScript widens what it infers from a JSON module,
 *   and has no `as const` for one). For `spec.json`, it writes `spec.d.json.ts`, which TypeScript
 *   uses in place of the JSON's inferred type when `allowArbitraryExtensions` is on. Usage: node
 *   scripts/json-const-types.ts path/to/file.json [...]
 */

import { readFileSync, writeFileSync } from "node:fs"
import { basename } from "node:path"

/** A TypeScript type, written out, for a JSON value: literal types, readonly objects and tuples */
function typeOf(value: unknown, indent: string): string {
  const inner = indent + "  "
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return "readonly []"
    return `readonly [\n${value.map((v) => inner + typeOf(v, inner)).join(",\n")},\n${indent}]`
  }
  const entries = Object.entries(value)
  if (entries.length === 0) return "{}"
  return `{\n${entries
    .map(([k, v]) => `${inner}readonly ${JSON.stringify(k)}: ${typeOf(v, inner)}`)
    .join("\n")}\n${indent}}`
}

for (const path of process.argv.slice(2)) {
  if (!path.endsWith(".json")) throw new Error(`Not a .json file: ${path}`)
  const value: unknown = JSON.parse(readFileSync(path, "utf8"))
  const out = path.replace(/\.json$/, ".d.json.ts")
  writeFileSync(
    out,
    `// Generated from ${basename(path)} by scripts/json-const-types.ts. Do not edit.\n\n` +
      `declare const value: ${typeOf(value, "")}\n\nexport default value\n`,
  )
  console.log(`Wrote ${out}`)
}
