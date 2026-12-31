# Contributing

## Build and verify

Use Node 24.22.3 (see `.nvmrc`) with the pnpm version in `package.json`.
The DSH source baseline is [0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/29eacede0b60be1d4943f53ab40854d55a207ffd).

```sh
pnpm install --frozen-lockfile
pnpm check
```

Edit the host in `src/index.ts`, the client in `src/browser/`, and the shared
wire contract in `src/rpc-contract.ts` and `src/types.ts`. Update static instructions
in `prompts/` and run `pnpm prompts:format`. Only static instructions are formatted.
Dynamic transcript data and limits stay in `src/generate.ts`.

Run `pnpm build:runtime` after source changes and include the regenerated `lib/`
alongside the changes. The host runs as Node ESM. The web client registers a
module factory. `pnpm check` runs `pnpm typecheck` for both environments,
`pnpm test` for behavior and `pnpm check:dist` for an isolated source rebuild,
byte comparison, packed files, local Git and tarball installs, and Host and
Client loading. The latter uses a disposable Git repository and production
peers. CI does not use model credentials. Tagged builds produce a tarball
without publishing to the upstream npm scope.

Run a single test file while iterating:

```sh
pnpm vitest run tests/sanitize.spec.ts
pnpm vitest run tests/ghost.client.spec.tsx
```

## Version-coupled code (read before editing)

This plugin is built against a **specific** `dsh` release, and the harness
changes its internal contracts between releases. See [AGENTS.md](AGENTS.md) for session and storage boundaries. Check these integration points when upgrading:

- **The client module table is a fixed seed list.** A browser bundle may only
  `require` the platform singletons listed in the harness's `PLATFORM_MODULES`.
  Requiring anything else throws at load time. `CLIENT_EXTERNALS` in
  `tsdown.config.ts` mirrors that list.
- **The composer is a Lexical `contenteditable` host, not a `<textarea>`**, and
  its placeholder is a real sibling element rather than a `::placeholder`
  pseudo-element. Code that assumes a textarea (focus checks, CSS selectors)
  will silently do nothing.
- **Zod schemas cross the host boundary.** Match the version used by DSH for the storage domain and session projections. Check that the lockfile resolves one compatible copy.

When you adapt to a new harness release, update the affected `@deepseek-ai/*`
ranges, pinned versions, lockfile and e2e assertions together.

## Tests

- Add a regression test for every bug fix. Two of this project's shipped bugs
  (duplicate ghost text, and `Tab` not accepting) were invisible to a test suite
  that only exercised the old `<textarea>` shape — so test the DOM shape the
  current harness actually renders.
- `tests/e2e/` drives a real `dsh web` with Playwright and requires
  `DEEPSEEK_API_KEY` and Chromium. Explicitly run `pnpm test:e2e` after checking
  the DSH CLI version and building. This uses a temporary profile, sends synthetic
  inputs to the DeepSeek service and may incur charges. `pnpm test:e2e:local`
  uses the same isolated profile with a visible browser on macOS.
- Manual and browser end-to-end suites are excluded from the default lane via
  `vitest.config.ts`.

## Commits and pull requests

- Conventional-commit subjects (`fix:`, `feat:`, `docs:`, `test:`, `chore:`,
  `refactor:`) keep the history scannable.
- PR commits must not carry Claude/Anthropic markers (for example
  `Co-Authored-By: Claude` or `Generated with Claude Code`); the `No Claude`
  workflow rejects them. Use DSH, CodeBuddy, or similar domestic AI agents.
- Keep a commit focused; unrelated cleanups belong in their own PR.
- Fill in the pull request template, including the **Breaking changes** section
  when you touch the bundle's public surface, the `suggest-prompt` config
  schema, or the `suggestPrompt` session projection.
- Note in the PR how you verified the change. "Ran `pnpm test`" is enough for a
  small fix; contract changes should say what you checked against the harness
  source.

## Reporting bugs

When proposing a fix, include the DSH version, a minimal reproduction, and
the expected and observed behavior. Remove credentials and private session data.
