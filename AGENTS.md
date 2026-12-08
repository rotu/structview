# structview agent and developer notes

This file holds repository workflow documentation that is mainly useful for contributors and coding agents.

## Fixups

Run these after changing package metadata or CI/package validation behavior.

1. `node --run validate`: verify formatting and linting, the build, and the test suite.
2. `npm ci --ignore-scripts`: install local dev dependencies from the current lockfile. Do this before running any of the commands below locally.

## Commands

Every command is a `package.json` script, so `node --run <name>` (built into Node 22+, no package manager needed), `npm run <name>`, `pnpm run <name>`, `bun run <name>`, and `deno task <name>` all work. Scripts call each other with `node --run`, never with a package manager. `npm run` with no arguments lists them.

1. `validate`: verify formatting and linting, the build, and the test suite.
2. `build`: write the npm package to `dist/` with tsdown (`tsdown.config.ts`): bundled JavaScript with source maps (which embed the TypeScript source) and declaration (`.d.ts`) files. tsdown also writes `package.json`'s `exports` from the entry points. `dist/` is build output, not committed. Declarations come from oxc, without TypeScript, so every export needs the explicit types `isolatedDeclarations` asks for, or the build fails. It then packs the package (with `npm pack`, scripts off) and checks it with publint and arethetypeswrong (`attw`, `esm-only` profile: Node's ESM and bundler resolution, not `node10` or CommonJS), and a problem from either fails the build. `prepack` runs the same thing before `npm pack` and `npm publish`.
3. `check:static`: verify formatting (oxfmt), and type-aware linting with type checking (oxlint). `fix` formats and applies oxlint's fixes.
4. `test` (or `npm test`): run the test suite in the Node that runs Vitest. CI runs the whole suite once per supported Node version (22, 24, and 26) in a job matrix (`.github/workflows/ci.yml`); to do the same locally, run `node --run test` with each Node, for example `mise exec node@22 -- node --run test`.
5. `release`: see Releases.

CI calls these same scripts. Run the CI workflow locally with `act -W .github/workflows/ci.yml` when `act` is installed.

## Releases

Releases are prepared locally and published from CI on tag push.

1. Ensure `CHANGELOG.md` includes a matching `## X.Y.Z` section.
2. Run `node --run release -- prepare <patch|minor|major|X.Y.Z>` to rehearse the release and update local version metadata. Use `node --run release -- dry-run <...>` if you only want the rehearsal.
3. Review `package.json` and `package-lock.json`, then create the release commit and annotated tag `vX.Y.Z` manually.
4. Push with `git push origin HEAD --follow-tags`.
5. The tag-triggered publish workflow validates the tagged commit and publishes to npm.

## Tooling

`package.json` `scripts` holds every command. Each tool reads its own standard config file, except Vitest, which runs with its defaults:

1. `.oxfmtrc.json`: oxfmt formatting.
2. `.oxlintrc.json`: oxlint rules, plus its `options` (type-aware rules through `oxlint-tsgolint`, type checking, warnings as errors), so plain `oxlint` and editor integrations apply the same checks as `check:static`.
3. `tsdown.config.ts`: the `dist/` (npm) build.
4. `tsconfig.json`: type checking for the tooling files (top level and `scripts/`), and the settings `src/tsconfig.json` and `tests/tsconfig.json` extend. Each is a separate program, so the globals that a dependency's types declare (Vite's types bring in Node's, for example) reach only the program that imports it. `src/tsconfig.json` sets `noResolve`, so the library can use only ES2024 and what it declares itself: importing a package there, or a triple-slash reference, fails. `tests/tsconfig.json` adds Node's types.
5. `.npmrc`: `install-strategy=linked`, so npm installs like pnpm (each package in `node_modules/.store`, linked into place) and code can only import what it declares. npm documents this as experimental; pnpm and Bun ignore it.
