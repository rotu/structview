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
4. `test` (or `npm test`): run the test suite once in each Vitest environment the library supports: Node and `edge-runtime`. These are test projects in `vitest.config.ts`, which is the one place to add or change environments; run a single one with `--project <name>`. Benchmarks run in the Node projects only. To run in several Node versions, list their binaries in `VITEST_NODE_EXECUTABLES`, separated like `PATH` (for example `VITEST_NODE_EXECUTABLES="$(mise where node@22)/bin/node:$(mise where node@26)/bin/node"`): each becomes a project named after its version, such as `node@22.23.5`, whose workers run in that binary through `scripts/vitest-executable-pool.ts` and `scripts/vitest-executable-worker.js`, built on Vitest's documented custom pool API. Without it, there is one `node` project in the Node running Vitest. CI runs Node 22, 24, and 26 this way (`.github/actions/setup-node-versions`).
5. `bench`: run the benchmarks with `vitest bench --run --experimental.viteModuleRunner=false --reporter=verbose`. Don't drop the flag: Vite's module runner turns every imported binding into a getter call, which costs more than the field accessors being measured. Without the verbose reporter, no result tables are printed when output isn't a terminal.
6. `jsr:sync` and `release`: see Fixups and Releases.

CI calls these same scripts. Run the CI workflow locally with `act -W .github/workflows/ci.yml` when `act` is installed.

## Benchmarks

`tests/struct.bench.ts` and `tests/arrays.bench.ts` compare the library with hand-written DataView code doing the same work, and fail if the library takes more than a set multiple as long (`expectWithinRatio` in `tests/bench-ratio.ts`, which also prints the current ratio). The limits are deliberately loose and record where performance is now: lower one when the printed ratio has come down.

Pass `interleaved` (from `tests/bench-ratio.ts`) to every `bench.compare` call, and keep `expectWithinRatio` comparing medians (`latency.p50`). `interleaved` is `{ concurrency: "bench" }`, which makes tinybench run the benchmarks' iterations in turn. Without it, Vitest 5 runs each benchmark in one stretch, whatever its guide says, so a busy few seconds or a few garbage collections during one of them moved the ratio a lot. Vitest's own `toBeSlowerThan` compares means, which outliers move too.

CI runs the benchmarks on Node 22, 24, and 26. A limit can be one number, or `{ default, node22: … }` when one Node major version differs a lot; prefer one number.

A struct is a DataView internally (`Struct` extends `DataView`, with `Struct.prototype` cut off from `DataView.prototype`), and field accessors call saved DataView methods on the struct itself. Don't go back to storing a separate DataView in each struct: reading it is a property load on `this`, and in Node 22 (V8 12.4) that load goes megamorphic once a field getter has seen more than four struct classes, which made field access several times slower. Also don't add fields to `Struct` itself: one private field made constructing a struct up to 60% slower.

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

1. `vitest.config.ts`: test projects (one per Node binary, plus `edge-runtime`).
2. `.oxfmtrc.json`: oxfmt formatting.
3. `.oxlintrc.json`: oxlint rules, plus its `options` (type-aware rules through `oxlint-tsgolint`, type checking, warnings as errors), so plain `oxlint` and editor integrations apply the same checks as `check:static`.
4. `tsdown.config.ts`: the `dist/` build.
5. `package.json` `lint-staged`: the pre-commit hook's commands.
6. `.npmrc`: `install-strategy=linked`, so npm installs like pnpm (each package in `node_modules/.store`, linked into place) and code can only import what it declares. npm documents this as experimental; pnpm and Bun ignore it.
