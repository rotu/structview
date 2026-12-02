# structview agent and developer notes

This file holds repository workflow documentation that is mainly useful for contributors and coding agents.

## Local git hooks

Install repository hooks with:

```sh
git config core.hooksPath .githooks
```

This enables the hooks in `.githooks/`.

1. `pre-commit`: runs `lint-staged`, which formats staged files with oxfmt and fixes what oxlint can (configured under `lint-staged` in `package.json`).

## Fixups

Run these after changing package metadata or CI/package validation behavior.

1. `node --run jsr:sync`: rewrite `jsr.json` from `package.json` metadata.
2. `node --run validate`: verify metadata sync, formatting and linting, the test suite, and the JSR dry-run.
3. `npm ci --ignore-scripts`: install local dev dependencies from the current lockfile. Do this before running any of the commands below locally.

## Commands

Every command is a `package.json` script, so `node --run <name>` (built into Node 22+, no package manager needed), `npm run <name>`, `pnpm run <name>`, `bun run <name>`, and `deno task <name>` all work. Scripts call each other with `node --run`, never with a package manager. `npm run` with no arguments lists them.

1. `validate`: verify metadata sync, formatting and linting, the test suite, and the JSR dry-run.
2. `build`: emit the npm `dist/` JavaScript files with tsdown (`tsdown.config.ts`) while preserving the source module layout. `prepack` runs the same thing before `npm pack` and `npm publish`.
3. `check:static`: verify synced metadata, formatting (oxfmt), and type-aware linting with type checking (oxlint). `fix` formats and applies oxlint's fixes.
4. `test` (or `npm test`): run the test suite once in each Vitest environment the library supports: Node (whichever Node runs Vitest) and `edge-runtime`. These are test projects in `vitest.config.ts`, which is the one place to add or change environments; run a single one with `--project <name>`. Benchmarks run in the `node` project only. CI runs the whole suite, and the benchmarks, once per supported Node version (22, 24, and 26) in a job matrix (`.github/workflows/ci.yml`); to do the same locally, run `node --run test` with each Node, for example `mise exec node@22 -- node --run test`.
5. `bench`: run the benchmarks with `vitest bench --run --experimental.viteModuleRunner=false --reporter=verbose`. Don't drop the flag: Vite's module runner turns every imported binding into a getter call, which costs more than the field accessors being measured. Without the verbose reporter, no result tables are printed when output isn't a terminal.
6. `jsr:sync` and `release`: see Fixups and Releases.

CI calls these same scripts. Run the CI workflow locally with `act -W .github/workflows/ci.yml` when `act` is installed.

## Benchmarks

`tests/struct.bench.ts` and `tests/arrays.bench.ts` compare the library with hand-written DataView code doing the same work, and fail if the library takes more than a set multiple as long (`expectWithinRatio` in `tests/bench-ratio.ts`, which also prints the current ratio). The limits are deliberately loose and record where performance is now: lower one when the printed ratio has come down.

Pass `interleaved` (from `tests/bench-ratio.ts`) to every `bench.compare` call, and keep `expectWithinRatio` comparing medians (`latency.p50`). `interleaved` is `{ concurrency: "bench" }`, which makes tinybench run the benchmarks' iterations in turn. Without it, Vitest 5 runs each benchmark in one stretch, whatever its guide says, so a busy few seconds or a few garbage collections during one of them moved the ratio a lot. Vitest's own `toBeSlowerThan` compares means, which outliers move too.

CI runs the benchmarks on Node 24 and 26, not 22: struct code is known to be several times slower in Node 22 (see below), and that is accepted rather than tracked. On Node 22, `expectWithinRatio` prints ratios without checking them. A limit can be one number, or `{ default, node26: … }` when one Node major version differs a lot; prefer one number.

`docs/performance.md` lists the V8 optimization pitfalls found so far, with how to detect and avoid each. Read it before changing code on a hot path (field accessors, `Maker`, array methods, iterators).

A struct is a plain object holding the DataView of its whole buffer (one per buffer, shared by every struct over it), where it starts in that DataView, and its length, under symbol keys (`src/internals.ts`). Field accessors call the DataView's methods. Making a struct makes no DataView: creating a DataView is far slower than creating a small object, and V8 can often avoid allocating a struct at all. Some findings to keep in mind before changing this:

- V8 avoids allocating a short-lived object only where it can see where the object is made and used, and never for an instance of a class that `extends` another (every struct class does). So `item(i)`, iteration, and `substruct` fields make structs with `viewMaker`: a plain function whose `prototype` is the struct class's. `Object.create`, `Reflect.construct`, `Object.setPrototypeOf` and `__proto__` in a literal were all slower, most of them much slower.
- V8 shares what it learns about a function among every closure made from the same code. A method shared by every array class (such as `item` or a `length` getter) is only fast where its code is fast for every class it has seen: give fixed-length and variable-length arrays separate `length` getters, and keep per-class values (`Maker`, `byteStride`) in the closure rather than reading them from an object.
- Use the internal symbols through module-local constants, never through an import or export binding directly (`const DATAVIEW = importedDATAVIEW`; in `internals.ts`, the non-exported originals). V8 does not treat module bindings as constants, and a symbol-keyed access whose key it cannot see as a constant stays a generic lookup once the code has seen more than four struct classes. Reading the exported symbols in the shared `Maker` made nested access 10-40x slower than it is now.
- Keep the code on the struct-access path small: `item()`, the index checks, `Maker`, `byteLengthOf`, and field and `substruct` getters. V8 inlines at most about 920 bytes of bytecode into one optimized function (`--max-inlined-bytecode-size-cumulative`); a function that reaches many structs runs out, and past that point the structs are allocated and every access is a call (`nested_access_repeated` was about 40x DataView, now about 2x). Two things cost bytes there: a `throw` with its message (put it in a separate function that only the error path calls), and reading a `const` or `let` of an enclosing function or module, which gets a check that it has been initialized on every read. Pass such values in as parameters of the function that makes the closure instead (`newMaker`, `structArrayClassWith`, `substructGetter`): parameters that are never reassigned have no check, and V8 still treats them as constants. Not `var`: V8 treats a module-level `var` as mutable, so symbol keys held in one stop being constants, and code shared by many struct classes goes back to generic lookups (about 40x slower).
- Every array class's iterator is an instance of one shared class (`ArrayIterator`), so all iterators have one shape and V8 reads their fields directly in code shared by many array classes; a class per array class made those reads generic lookups once more than four array types had been iterated (`for..of` about 5x slower). Each array class passes its own `next`, which `for..of` reads once, right after making the iterator, so V8 knows the function and its per-class constants. `next` has one `return` of one object literal whose `value` is always the same kind of value (a struct, or for scalars a number even once done): with two `return`s, or `value` sometimes `undefined`, V8 allocates the result, the item, or a boxed number on every step.
- In Node 22 (V8 12.4), a symbol-keyed property load or store goes slow once a field getter has seen more than four struct classes, which makes field access several times slower there. Private fields are as slow, a `WeakMap` and grouping the three under one symbol slower still. String keys are not, but would show up in `Object.keys` and could collide with field names. Node 24 and later are not affected.
- Idea saved for later, not pursued yet: generated code, one function body per struct class (field getters and setters, `Maker`, array methods). That fixes Node 22 (field reads about 4-5x faster in a program with many struct classes) but gains nothing measurable on Node 24 and 26. Findings so far:
  - The source text must differ per generated function (a counter comment will do). V8 caches identical source for `new Function`, direct and indirect `eval`, in Node 22 and 26 alike, and every function compiled from it shares one body and one set of type feedback, which is what we are trying to avoid.
  - With unique source, each getter costs about 11-26 µs to create and compile, and 0.85-1.7 KB of memory, against under 1 µs and about 110 bytes for a closure. Calling it costs the same as calling a closure.
  - `new Function` and `eval` throw where code generation from strings is disallowed (a CSP without `'unsafe-eval'`, or `--disallow-code-generation-from-strings`), so they need a fallback to today's closures.
  - The idea under consideration: a dynamic `import()` of generated module source, passing the field definitions in the URL (a query string on a library module, or the whole source in a `data:` or `blob:` URL). Node 22 and 26 import `data:` URLs but reject `blob:` URLs (`ERR_UNSUPPORTED_ESM_URL_SCHEME`); browsers import both, subject to CSP `script-src`. Importing the same URL twice gives the same module instance, so each class needs a distinct URL. The import is asynchronous, so defining a struct class would become async; bundlers may not handle a query-string import of the library's own module; and module instances are never freed.

1. Benchmarks import `#src/…`, not `@rotu/structview`, which resolves to `dist/` under Node.
2. `tests/struct.bench.ts` uses many struct types before measuring, because V8 shares type feedback between field getters created by the same factory. Keep that setup at the top of the file.
3. Keep each benchmarked function long enough to time accurately (loop over many elements or records); timing a sub-microsecond function one call at a time mostly measures the timer.

## Releases

Releases are prepared locally and published from CI on tag push.

1. Ensure `CHANGELOG.md` includes a matching `## X.Y.Z` section.
2. Run `node --run release -- prepare <patch|minor|major|X.Y.Z>` to rehearse the release and update local version metadata. Use `node --run release -- dry-run <...>` if you only want the rehearsal.
3. Review `package.json`, `jsr.json`, and `package-lock.json` when present, then create the release commit and annotated tag `vX.Y.Z` manually.
4. Push with `git push origin HEAD --follow-tags`.
5. The tag-triggered publish workflow validates the tagged commit and publishes to npm and JSR.

## Tooling

`package.json` `scripts` holds every command. Each tool reads its own standard config file:

1. `vitest.config.ts`: test projects (`node` and `edge-runtime`).
2. `.oxfmtrc.json`: oxfmt formatting.
3. `.oxlintrc.json`: oxlint rules, plus its `options` (type-aware rules through `oxlint-tsgolint`, type checking, warnings as errors), so plain `oxlint` and editor integrations apply the same checks as `check:static`.
4. `tsdown.config.ts`: the `dist/` build.
5. `package.json` `lint-staged`: the pre-commit hook's commands.
6. `.npmrc`: `install-strategy=linked`, so npm installs like pnpm (each package in `node_modules/.store`, linked into place) and code can only import what it declares. npm documents this as experimental; pnpm and Bun ignore it.
