# structview agent and developer notes

This file holds repository workflow documentation that is mainly useful for contributors and coding agents.

## Local git hooks

Install repository hooks with:

```sh
git config core.hooksPath .vite-hooks
```

This enables the hooks in `.vite-hooks/`.

1. `pre-commit`: runs `vp staged`.

## Fixups

Run these after changing package metadata or CI/package validation behavior.

1. `vp run jsr:sync`: rewrite `jsr.json` from `package.json` metadata.
2. `vp run validate`: verify metadata sync, Vite+ static checks, Node-side tests, and the JSR dry-run.
3. `vp install --ignore-scripts`: refresh local dev dependencies from the current lockfile. This is required before local `vp run validate`, `vitest run`, `npm test`, `npm run test:node`, `bun run test`, and `npm run test:workers` commands.

## Commands

1. `vp run validate`: verify metadata sync, Vite+ static checks, tests, and the JSR dry-run.
2. `vp run build`: emit the npm `dist/` JavaScript files with `vp pack` while preserving the source module layout.
3. `vp run check`: verify synced metadata, formatting, and type-aware linting.
4. `vitest run`, `npm test`, and `npm run test:node`: run the Node-hosted test suite via the canonical Vitest CLI or package scripts.
5. `vp run bench`: run the benchmarks. The task runs `vitest bench --run --experimental.viteModuleRunner=false --reporter=verbose`. Don't drop the flag: Vite's module runner turns every imported binding into a getter call, which costs more than the field accessors being measured. Without the verbose reporter, no result tables are printed when output isn't a terminal.
6. `bun run test`, `npm run test:bun`, `deno x vp run test`, and `npm run test:deno`: run the test suite through Bun or Deno package-script entrypoints.
7. `npm run test:workers` and `vitest run --config ./vitest.workers.config.ts`: run the test suite inside the Cloudflare Workers runtime via the Workers Vitest pool.
8. `act -W .github/workflows/ci.yml`: run the CI workflow locally when `act` is installed.

## Benchmarks

`tests/struct.bench.ts` and `tests/views.bench.ts` compare the library with hand-written DataView code doing the same work, and fail if the library takes more than a set multiple as long (`expectWithinRatio` in `tests/bench-ratio.ts`, which also prints the current ratio). The limits are deliberately loose and record where performance is now: lower one when the printed ratio has come down.

1. Benchmarks import `#src/…`, not `@rotu/structview`, which resolves to `dist/` under Node.
2. `tests/struct.bench.ts` uses many struct types before measuring, because V8 shares type feedback between field getters created by the same factory. Keep that setup at the top of the file.
3. Keep each benchmarked function long enough to time accurately (loop over many elements or records); timing a sub-microsecond function one call at a time mostly measures the timer.

## Releases

Releases are prepared locally and published from CI on tag push.

1. Ensure `CHANGELOG.md` includes a matching `## X.Y.Z` section.
2. Run `vp run release prepare <patch|minor|major|X.Y.Z>` to rehearse the release and update local version metadata. Use `vp run release dry-run <...>` if you only want the rehearsal.
3. Review `package.json`, `jsr.json`, and `package-lock.json` when present, then create the release commit and annotated tag `vX.Y.Z` manually.
4. Push with `git push origin HEAD --follow-tags`.
5. The tag-triggered publish workflow validates the tagged commit and publishes to npm and JSR.

## Tooling

`vite.config.ts` is the single source of truth for Vite+ run tasks, staged hooks, pack configuration, and the Oxc format (`fmt`) and lint (`lint`) settings. Vite+ does not read `.oxfmtrc.json` or `.oxlintrc.json`, so don't add them back.
