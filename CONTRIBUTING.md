# Contributing

Thanks for your interest. vTerminal is a personal tool with a deliberately small scope
([docs/SPEC.md](docs/SPEC.md)): bug reports and focused fixes are welcome; for a new feature,
please open an issue first.

## Setup

macOS 14+ on Apple silicon, Node.js 24 (see `.nvmrc`), Xcode Command Line Tools, git.

```sh
npm ci          # dependencies, the Electron binary and the native addon (native/vtnative)
npm run dev     # runs from source with its own app data and session service
```

## Checks

```sh
npm run typecheck
npm run lint            # ESLint, zero warnings
npm run format:check    # Prettier
npx vitest run          # unit + integration tests
npm run e2e             # builds, then the Playwright end-to-end suite against the real app
npm run check           # all of the above except formatting
```

- **Hidden windows**: `VTERM_E2E_HIDDEN=1 npm run e2e` keeps every app window of the run
  invisible (no Dock icon, no focus changes), so the suite can run while you work.
- The end-to-end suite runs four app windows in parallel and retries a failed test once; a test
  that only passes on retry is reported as flaky — treat that as a bug to look at.
- The SSH integration tests run against a throw-away `sshd` on this Mac and expect `rg` on it,
  as on a server: `brew install ripgrep`.
- Tests always use a temporary app folder, their own session service and their own SSH server on
  localhost. Never point a test at your real app data, `~/.ssh`, or real AI agents.
- After changing commands or their titles, regenerate the README shortcut tables:
  `UPDATE_README=1 npx vitest run tests/unit/docs`.
- `npm run screenshots` regenerates the README images (`docs/images/`) from fixture folders.

## Conventions

- TypeScript `strict`, no unexplained `any`, no TODO/FIXME left behind. `src/shared` has no
  Node, DOM or Electron imports (lint-enforced).
- Every IPC argument is validated with the schemas in `src/shared/schema.ts`; every path is a
  `v.canonicalPath()` and goes through `PathAccess` in main
  ([ARCHITECTURE.md §4](docs/ARCHITECTURE.md#4-path-access-model)).
- UI strings come from the English and Czech dictionaries (`src/shared/i18n/locales`); a lint
  rule rejects literal UI text and a test checks that both languages have the same keys.
- Colours, sizes and spacing come from design tokens only ([DESIGN.md](docs/DESIGN.md)).
- Everything a user can do is a command in the command registry, so it gets a menu entry, a
  palette entry and a rebindable shortcut.
- Every user-visible flow has an end-to-end test; logic has unit tests.
- No network access from the app, ever; no new dependency without a reason that outweighs its
  weight. Never pass `--no-sandbox`.

## Licence

By contributing you agree that your contribution is licensed under the [MIT licence](LICENSE).
