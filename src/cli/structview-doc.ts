#!/usr/bin/env node
/**
 * @file `structview-doc`: write Markdown documentation for the struct and array classes that
 *   modules export. See `toMarkdown` in doc.ts.
 */

import { writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { toMarkdown } from "#src/doc.ts"

const USAGE = `Usage: structview-doc [options] <module>...

Write Markdown documentation for the struct and array classes each module exports.

Options:
  -o, --out <file>           Write to a file instead of standard output
  -t, --title <title>        A heading for the whole document
  -l, --heading-level <n>    The level of the first heading, from 1 to 6 (default 1)
  -h, --help                 Show this help
`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string", short: "o" },
    title: { type: "string", short: "t" },
    "heading-level": { type: "string", short: "l" },
    help: { type: "boolean", short: "h" },
  },
})

if (values.help || positionals.length === 0) {
  ;(values.help ? process.stdout : process.stderr).write(USAGE)
  process.exit(values.help ? 0 : 2)
}

// Every module's exports, in order. A later module's export of the same name gets a new key, so
// that it is documented too.
const exports: Record<string, unknown> = {}
for (const path of positionals) {
  const module = (await import(pathToFileURL(resolve(path)).href)) as Record<string, unknown>
  for (const [name, value] of Object.entries(module)) {
    let key = name
    for (let i = 2; Object.hasOwn(exports, key); i++) key = `${name}${i}`
    exports[key] = value
  }
}

const headingLevel = values["heading-level"]
const markdown = toMarkdown(exports, {
  title: values.title,
  headingLevel: headingLevel === undefined ? undefined : Number(headingLevel),
})
if (values.out === undefined) process.stdout.write(markdown)
else await writeFile(values.out, markdown)
