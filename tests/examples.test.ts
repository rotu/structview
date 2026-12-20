// examples/surveyor240.js runs as written, and examples/surveyor240.md is what `structview-doc`
// writes for it, as a file snapshot. That file is not formatted (see .oxfmtrc.json): with
// `proseWrap: "never"`, oxfmt would rewrite wide tables. After changing the example or the
// documentation generator, `node --run test -- -u` rewrites it.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { toMarkdown } from "#src/doc.ts"
import { expect, test } from "vitest"

const EXAMPLE = fileURLToPath(new URL("../examples/surveyor240.js", import.meta.url))
/** What the example imports as "@rotu/structview": the same modules as `#src/doc.ts` uses */
const MOD = fileURLToPath(new URL("../src/mod.ts", import.meta.url))

/** Run a module's source, with "@rotu/structview" being this package's source, and get its exports */
async function importSource(source: string): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "structview-example-"))
  try {
    const file = join(dir, "module.js")
    await writeFile(file, source.replaceAll('"@rotu/structview"', JSON.stringify(MOD)))
    return (await import(/* @vite-ignore */ file)) as Record<string, unknown>
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("examples/surveyor240.md is what structview-doc writes for examples/surveyor240.js", async () => {
  const example = await importSource(await readFile(EXAMPLE, "utf8"))
  // The --title in the command at the top of the example
  const markdown = toMarkdown(example, { title: "Surveyor 240-16 packets" })
  await expect(markdown).toMatchFileSnapshot("../examples/surveyor240.md")
})
