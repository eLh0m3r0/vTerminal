# vTerminal architecture

How vTerminal is built, for a reader who has not seen the code. The first part explains the
moving pieces and why they are arranged this way; the appendices are the contributor reference —
where each seam is and how to extend it. [SPEC.md](SPEC.md) states what the product must do,
[DESIGN.md](DESIGN.md) how it looks.

## 1. Overview

vTerminal is an Electron app with one unusual piece: the terminals do not live in the app. They
live in `vtermd`, a small detached session service, so that closing the window, quitting or a
crash never ends a shell or an agent running in it.

```mermaid
flowchart LR
  subgraph app["vTerminal.app — Electron 45"]
    direction LR
    R["Renderer<br/>React 19 · Zustand · xterm.js · CodeMirror 6<br/><i>sandboxed, no Node, strict CSP</i>"]
    P["Preload<br/>exposes the typed IPC contract only"]
    M["Main process<br/>window · menus · IPC handlers<br/>settings / state · PathAccess<br/>LocalHost · SshHost · git · ripgrep"]
    R <-->|"window.vterm"| P
    P <-->|"validated IPC"| M
  end
  subgraph daemon["vtermd — bundled Node.js runtime"]
    D["session registry<br/>headless xterm.js per session<br/>snapshots · flow control"]
  end
  PTY["PTYs: login shells,<br/>agents, TUIs"]
  SSH["ssh ControlMaster<br/>per host"]
  SFTP["SFTP client<br/>over ssh -s sftp"]
  M <-->|"unix socket 0600,<br/>length-prefixed frames"| D
  D --> PTY
  PTY -. "ssh -tt for SSH terminals" .-> SSH
  M --> SFTP --> SSH
```

| Piece    | Runs as                                                                                 | Trusted with                                                                               | Code              |
| -------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------- |
| Renderer | Chromium renderer, `sandbox: true`, context isolation, origin `app://vterminal`         | Nothing: it may only call the IPC contract; every argument is schema-checked in main       | `src/renderer`    |
| Preload  | Sandboxed preload (CommonJS)                                                            | Exposes exactly the IPC contract as `window.vterm`, plus the path of a dropped `File`      | `src/preload`     |
| Main     | Electron main process                                                                   | All file system, git, search and SSH work; persistence; native menus and dialogs           | `src/main`        |
| vtermd   | Official Node.js build shipped in `Resources/runtime/node` (pinned version and SHA-256) | Owns every PTY; keeps a headless terminal per session; writes snapshots                    | `src/daemon`      |
| vtnative | Node-API addon (C / Objective-C)                                                        | `getpeereid`, a process's cwd and foreground group, Trash with undo, xattrs and file flags | `native/vtnative` |
| Shared   | Plain TypeScript, no Node / DOM / Electron imports (lint-enforced)                      | Schemas, IPC contract, protocol, layout tree, i18n, themes                                 | `src/shared`      |

Why a separate runtime for the daemon: the app binary's `runAsNode` fuse is off, so
`ELECTRON_RUN_AS_NODE=1 vTerminal -e …` starts the app and never runs a script under vTerminal's
identity and privacy grants. The daemon therefore needs its own Node.js; it is downloaded once at
packaging time, checked against a pinned SHA-256 and signed with the hardened runtime.

## 2. A keystroke, end to end

```mermaid
sequenceDiagram
  participant X as xterm.js (renderer)
  participant C as TerminalController
  participant M as main: SessionService
  participant D as vtermd
  participant S as shell (PTY)
  X->>C: onData("l")
  C->>M: sessions.write(id, "l") — fire-and-forget IPC
  M->>D: data frame [id, bytes]
  D->>S: write to PTY
  S-->>D: echo "l"
  D->>D: feed its headless terminal
  D-->>M: data frame [id, bytes]
  M-->>X: sessions.data event
  X->>X: parse and render
  X->>M: sessions.ack(id, bytes) after parsing
  M->>D: ack — the PTY is paused above 1 MiB unacknowledged, resumed below 256 KiB
```

- Input goes through `TerminalController.input` in every case (typing, paste, drops), so it can
  be held while a terminal is still being created or reattached (≤ 1 MiB, sent once, in order).
  Input held across a lost daemon connection is only delivered if the session is still the same
  process (same pid and start time) — never to a new shell that might show a password prompt.
- Output is acknowledged only after xterm.js has _parsed_ it. The daemon pauses the PTY above
  1 MiB unacknowledged per client (or 4 MiB unparsed in its own headless terminal) and resumes
  below 256 KiB; a vanished client never leaves a session paused. That is why `cat` of 100 MB
  keeps the window responsive and ⌃C stops the output within milliseconds.
- Terminal queries (device attributes, cursor position, OSC 10/11 colours) are answered by the
  attached window; with no window attached the daemon's headless terminal answers, so
  background sessions never stall on a query.
- Echo latency is measured inside the renderer (keydown → DOM mutation) by the performance suite.

## 3. Attach and reattach

```mermaid
sequenceDiagram
  participant R as renderer
  participant M as main
  participant D as vtermd
  R->>M: sessions.open(id, cwd, cols, rows)
  M->>D: hello(protocol) — started on demand if no daemon runs
  D-->>M: welcome(build id)
  M->>D: info(id)
  alt session runs
    D-->>M: info → origin "existing"
  else not found
    M->>D: create(id, shell, env [, restore from snapshot])
    D-->>M: created → origin "created" or "restored"
  end
  M->>D: attach(id)
  D-->>M: snapshot frames (screen, scrollback, modes, cursor), with backpressure
  D-->>M: attach result, then every later byte as data frames, in order
  M-->>R: AttachResult + origin
  R->>R: fresh xterm.js, write snapshot in chunks, then the live stream
```

- **The snapshot** is a serialisation of the daemon's headless xterm.js extended to the full
  terminal state: both buffers with cursors, saved cursor, scroll region, origin and mouse modes,
  charsets, tab stops, cursor style, hyperlinks, title stack and colours a program changed. A unit
  test round-trips 200 random screens cell by cell. Snapshots of one session are serialised one at
  a time and in slices, so a 10 000-line truecolour session never delays the echo of the others.
- **The window reattaches lazily**: a terminal is attached the first time it is shown and stays
  attached; sessions in tabs never shown cost nothing in the renderer.
- **After a quit or crash** the daemon is still running; the next start reattaches every terminal
  and labels it "still running — reattached".
- **After a reboot** the processes are gone, but the daemon wrote snapshots (shortly after
  output, on exit, on SIGTERM and on idle exit). `create` with a restore request replays the
  snapshot, adds a "session restored" divider, resets every mode a full-screen program may have
  left, and starts a new shell in the last folder.
- **Sessions no layout shows** (a crash before the layout was saved, an unreadable `state.json`)
  are never ended by the app: they appear in a "Recovered sessions" workspace, SSH ones in one
  per host.
- **Version changes**: the handshake carries a protocol version and a build id (app version +
  hash of the daemon bundle + runtime path). A daemon of another build is offered for "Restart
  Session Service" (terminals come back from snapshots) or kept for now.

## 4. Path-access model

What it protects: every file operation the main process performs for the window must be one the
user asked for. Content the app merely displays — terminal output from any program or remote
host, Markdown of an untrusted repository, remote listings, drag payloads — and plain renderer
bugs must never steer main to a path outside what the user opened. (It is not a boundary against
a renderer that runs arbitrary script: that renderer could type into a shell. It is what keeps
every _file_ operation of main exactly as narrow as the user's intent.)

The rules, all enforced in main:

- **Canonical paths only.** Every path in every IPC schema is `v.canonicalPath()`
  (`src/shared/schema.ts`): absolute, no NUL, no empty / `.` / `..` segment, no trailing slash.
  A unit test fails if an IPC service file uses the lenient `absolutePath()` (kept for persisted
  files). After that, "inside the root" is a prefix test on the workspace's own POSIX paths —
  for SSH workspaces the _remote_ paths. The renderer normalises what people and programs type
  or print (OSC 7 cwd, the SSH folder field) with `normalizePath` before sending it.
- **Roots**: only `local` and `ssh` workspaces have one (`fileRootOf`); a terminal-only
  workspace has none, so PathAccess answers `no-folder` for everything that needs a root and
  only grants make files readable there — unless it is on this Mac and has a **terminal folder**
  (`access/terminalFolder.ts`, IPC `workspaces.browseTerminalFolder`): the folder its explorer
  shows, accepted only when it is (by realpath) the kernel cwd of the named session's running
  process, over-broad only on the user's choice, held in memory and treated like a root. Over-broad roots (`state/broadRoots.ts`: `/`,
  the data volume, `~`, folders above it, top-level folders; remotely `/`) are allowed after a
  one-time native confirmation when the workspace is added — never created implicitly. They are
  recognised by identity, not spelling: locally `services/workspaceRoots.ts` (realpath(3) for the
  on-disk case, firmlinked `/System/Volumes/Data/…` shortened, device + inode against `/`, the
  data volume, `~` and its ancestors), remotely `ssh.resolveFolder` (SFTP realpath, a link to `/`
  is `/`); the canonical path is the root, so another spelling focuses the existing workspace.
- **`PathAccess`** (`src/main/services/access/pathAccess.ts`) is the one place that decides:
  - _reading_ (explorer listings, documents, `HEAD`, images, search, quick-open lists): at or
    below the workspace root, following symlinks wherever they point — or a granted file;
  - _changing the tree_ (create, rename, delete, Undo of a delete or a Replace, move sources,
    copy/import targets): also
    the **real** folder that changes (realpath through the workspace's Host) must lie inside the
    root's real path. A symlinked folder that points elsewhere can be browsed and copied from,
    never written through; a symlink entry itself is renamed/removed as the link. Real paths
    compare exactly (macOS `realpath` returns the on-disk case), so case variants can only be
    refused, never let through;
  - _import sources_ (Finder drops, Finder clipboard, drags from another local workspace):
    granted, or inside a local workspace root;
  - _downloads_ (`export`): only into the folder the user picked in main's own download sheet
    (`pickDownloadFolder`), once per pick;
  - _Reveal in Finder_ and Finder file-clipboard writes: only local workspace entries or granted
    files.
- **Grants** (`access/grants.ts`) are main-issued and are the only way a file outside every root
  becomes usable: main records one when such a path reaches it through a trusted channel —
  a Finder drop (the preload resolves the `File` and reports the path to main synchronously on
  `FILES_GRANT_CHANNEL`; page script cannot fabricate a disk-backed `File`), Finder's file
  clipboard read by main, a ⌘-clicked terminal path main confirmed to be an existing regular file
  (`documents.openLink`), and hot-exit backups (stored only for usable paths). A grant covers that
  file, never its folder; a granted _markdown_ file additionally lets its preview show images in
  its own folder and at most two folders below (`img/`, `docs/images/`). Grants persist
  in `<VTERM_HOME>/grants.json` (written only by main, newest 2000 kept) so restored tabs and
  recent files keep working. Markdown links to files outside the root are _not_ a trusted
  channel: they show "outside the workspace".
- **Opening with the default app** (`explorer.openDefault`, `documents.openWithDefaultApp`) is a
  read plus a native confirmation when the target may run code (`access/launchable.ts`: bundles,
  scripts Terminal runs, launchers, installers, any executable file, Finder aliases, folders that
  are or may be bundles) — judged on what a symlink _resolves to_, whoever wrote or renamed it.
- Temp and backup siblings of saves and Replaces (`tempSibling`: `.<name>.<hex>.vterm-tmp|old`)
  are made by main next to a target that already passed these checks, never named by the
  renderer; `isWorkInProgressName` keeps the `.vterm-tmp` ones out of explorer listings, change
  events, search results and quick-open lists. A `.vterm-old` backup holds the user's original
  and is never hidden (`isReplaceBackupName`; see Appendix G for its repair).
- `filesExist` (hover over terminal paths) answers only booleans and grants nothing; sessions may
  start in any (canonical) cwd — that is what a terminal is for.

## 5. Persistence

Everything lives in one folder, `~/Library/Application Support/vTerminal/` (`VTERM_HOME`
overrides it; `npm run dev` uses `vTerminal-dev`, tests a temp folder each).

| File                         | Written by                        | Contents                                                                                                       |
| ---------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `settings.json`              | main (and the user, by hand)      | Settings; watched and applied live; unknown keys preserved; invalid values fall back to defaults with a notice |
| `state.json`                 | main, debounced from the renderer | Workspaces, tabs, split layouts, sidebar sizes, window bounds, explorer state, recent files                    |
| `sessions/<id>.json`         | vtermd                            | Terminal snapshots (one JSON metadata line + raw UTF-8), at most 20 000 rows of scrollback                     |
| `backups/`                   | main                              | Unsaved editor text (hot exit), newest write per document wins                                                 |
| `grants.json`                | main only                         | Files outside every workspace that reached main through a trusted channel                                      |
| `session-origins.json`       | main                              | Host, remote folder and tmux of each SSH session, so a recovered one stays on its host                         |
| `replace-journal.json`       | main                              | SFTP Replace swaps in flight, repaired on the next connection                                                  |
| `logs/`, `run/`, `Chromium/` | main, vtermd                      | Size-capped logs, sockets, the browser engine's own data                                                       |

- **Atomic writes**: every file goes through a temp file and `rename` next to its target (a
  symlinked file stays a link and its target is written); a write still in flight is flushed
  synchronously at quit.
- **Versioned schemas**: `settings.json` and `state.json` carry a version with migrations. A
  corrupt file is moved aside (`*.corrupt-<time>`) and defaults are used, with a visible notice;
  a repairable one is repaired and the original kept next to it. User state is never lost
  silently.
- **Snapshots** are written asynchronously and in order per session, only for sessions whose
  content changed; a snapshot that cannot be read or replayed is moved aside, the session starts
  fresh and the app says so.

## 6. Test strategy

The aim is that every user-visible flow is driven end to end against the real app, and every
piece of logic is covered where it is cheapest to cover.

| Layer       | Tool                                                     | What it runs against                                                                                                                                         |
| ----------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit        | Vitest (`tests/unit`)                                    | Pure logic in `src/shared` (layout tree with property-based tests, schemas, parsers, themes, i18n parity) and main-process services against temp folders     |
| Integration | Vitest (`tests/integration`)                             | A real `vtermd` process; the SFTP client against the system `sftp-server`; a throw-away user-level `sshd`; shell integration on bash 3.2 and 5, zsh and fish |
| End to end  | Playwright `_electron` (`tests/e2e`)                     | The built app with its own temp app folder, own daemon and controlled zsh config; terminal contents read from xterm's DOM renderer                           |
| Packaged    | Playwright and plain process launches (`tests/packaged`) | The packaged release and inspectable builds: signature, fuses, `--inspect` refused, `ELECTRON_RUN_AS_NODE` ignored, a command through the session service    |
| Performance | Playwright (`tests/perf`)                                | The packaged build: cold start, reattach, echo latency, memory, idle CPU, floods — each asserted against a budget                                            |

- **Isolation**: each run gets a tag; temp app folders are `/tmp/vte-<tag>-*`, and the global
  teardown fails the run if a daemon of this run is still alive. A per-test fixture quits apps
  and ends daemons a failed test left behind. Tests never touch the real app data, `~/.ssh`, the
  real clipboard (an in-memory one is installed) or the user's Claude Code / Codex logs.
- **No sleeps for effects**: waits are event-driven; latencies are timed inside the renderer.
- **Hidden windows**: `VTERM_E2E_HIDDEN=1` creates every window with `show: false`, hides the
  Dock icon and turns background throttling off, so the page renders and screenshots match a
  visible window, while nothing appears on screen or takes focus.
- **Test seams in shipped code** are listed in one module (`src/main/testSeams.ts`) and are
  inert unless `VTERM_E2E=1` is set and the app is unpackaged.
- **Retries**: the end-to-end project runs four app windows in parallel with one retry per test.
  Over 13 full runs, about one test in 300 failed once (pointer- or focus-driven ones, a
  different one each time, each passing on its own); retried tests are reported as flaky.
- **CI** runs typecheck, lint, formatting and both Vitest projects on an Apple-silicon runner for
  every push. The end-to-end suite runs locally before each release: on a hosted runner its SSH
  tests (which expect a zsh login shell) and timing-bound tests failed.

Details and helpers: [Appendix F](#appendix-f-tests-and-helpers).

## Appendices

Contributor reference: where each part lives and the rules that keep it consistent.

## Appendix A. Repository map

| Path                                         | What                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/schema.ts`                       | Tiny validator with type inference; used for IPC args, protocol, persisted files                                                                                                                                                                                                                                                                                                         |
| `src/shared/ipc/`                            | IPC contract: `define.ts` (building blocks), `services/*.ts` (one file per service), `contract.ts` (the list)                                                                                                                                                                                                                                                                            |
| `src/shared/protocol/`                       | vtermd framing (`frames.ts`), messages (`messages.ts`), data-dir layout (`paths.ts`)                                                                                                                                                                                                                                                                                                     |
| `src/shared/layout/`                         | Pure split-tree operations + geometry + persisted schema (88 unit/property tests)                                                                                                                                                                                                                                                                                                        |
| `src/shared/items/`                          | Persisted props schema per pane item type (one file each)                                                                                                                                                                                                                                                                                                                                |
| `src/shared/settings/`                       | Settings definitions per group (`definitions/*.ts`), resolution, versioning                                                                                                                                                                                                                                                                                                              |
| `src/shared/state/schema.ts`                 | `state.json` schema, repair, version + migrations                                                                                                                                                                                                                                                                                                                                        |
| `src/shared/commands/`                       | Command descriptors per feature (`definitions/*.ts`), keybinding parser/matcher                                                                                                                                                                                                                                                                                                          |
| `src/shared/i18n/`                           | Translator, typed keys, dictionaries `locales/{en,cs}/<feature>.ts`                                                                                                                                                                                                                                                                                                                      |
| `src/shared/themes/`                         | Theme type (UI tokens, 16 ANSI + terminal specials, syntax), built-ins, CSS variables                                                                                                                                                                                                                                                                                                    |
| `src/shared/host/types.ts`                   | The `Host` abstraction (fs / exec / spawnTerminal / capabilities)                                                                                                                                                                                                                                                                                                                        |
| `src/shared/terminal/`                       | Terminal env sanitising, shell launch + integration, OSC 7/133 parsers                                                                                                                                                                                                                                                                                                                   |
| `src/main/services/`                         | `settings/`, `state/`, `sessions/` (daemon bridge), `hosts/` (`LocalHost`, shared copy engine `treeCopy.ts`), `fs/` (explorer service, transfers, `RootWatchers`), `git/`, `documents/` (files, backups, `vterm-file:`), `search/` (ripgrep, quick-open lists), `ssh/`, `persistence/`                                                                                                   |
| `src/main/services/updates/`                 | Automatic updates: schedule, state and notices (`controller.ts`), electron-updater + Squirrel.Mac (`electronUpdater.ts`); Appendix C                                                                                                                                                                                                                                                     |
| `src/main/testSeams.ts`                      | The only test seams in shipped code (inert unless `VTERM_E2E=1` and unpackaged)                                                                                                                                                                                                                                                                                                          |
| `src/renderer/store/`                        | Zustand stores: `workspace` (persisted UI state), `sessions`, `settings`, `ui` (transient)                                                                                                                                                                                                                                                                                               |
| `src/renderer/commands/`                     | Renderer command registry, `when` context, keyboard dispatcher, core handlers                                                                                                                                                                                                                                                                                                            |
| `src/renderer/items/`                        | Item-type registry (`registry.ts`) and registrations (`index.ts`)                                                                                                                                                                                                                                                                                                                        |
| `src/renderer/workbench/`                    | Cross-feature actions (`actions.ts`), open-item/open-file API (`open.ts`), error reporting                                                                                                                                                                                                                                                                                               |
| `src/renderer/features/*`                    | One folder per feature (workspaces, tabs, panes, terminal, explorer, editor, …)                                                                                                                                                                                                                                                                                                          |
| `resources/shell-integration/`               | zsh/bash/fish scripts (OSC 7 + OSC 133), shipped as real files. zsh: ZDOTDIR redirection, the user's `.zshenv` sourced at top level ($0 via POSIX_ARGZERO), hooks registered at the first prompt after the user's, plus a line-editor `line-init` hook (add-zle-hook-widget) that re-adds them when a `.zshrc` replaced the hook lists and emits 133;B when a theme rebuilt PS1 after us |
| `tests/{unit,integration,e2e,packaged,perf}` | Vitest unit + integration, Playwright `_electron` suites                                                                                                                                                                                                                                                                                                                                 |

## Appendix B. IPC contract

One typed map, used by main (handlers), preload (bridge) and renderer (types).

```ts
// src/shared/ipc/services/example.ts
export const exampleService = defineService(
  'example',
  {
    stat: invoke(v.canonicalPath()).returns<FileStat>(), // request/response, envelope { ok, value | error }
    ping: send(v.string({ max: 100 })), // fire-and-forget (hot paths)
  },
  {
    changed: event<[path: string]>(), // main → renderer
  },
);
```

1. Add the file under `src/shared/ipc/services/`, then **one line** in `contract.ts`.
2. In main: `registerService('example', impl, checkSender, logger)` (see `src/main/index.ts`). Arguments
   are validated against the schemas before `impl` runs; invalid calls are logged and answered with
   `{ ok: false, error: { code: 'invalid-arguments' } }`. Throw `IpcError(code, message)` for typed errors.
3. In the renderer: `await call(bridge.example.stat(path))` (`src/renderer/ipc.ts` unwraps the envelope
   and throws `IpcCallError` with `.code`); events: `bridge.example.on('changed', fn)` returns an unsubscribe.
4. Emit from main with `emitEvent(webContents, 'example', 'changed', path)` (typed).

Rules: validate everything (`v.canonicalPath()` for every path, sizes, enums); never accept a path
the renderer could use to escape (file content goes through main services / a custom protocol with
path checks, see §4); binary data as `Uint8Array` (`v.uint8Array()`).

## Appendix C. Processes and the session protocol

### Processes

- **main** — window, native menu, IPC handlers (validated, sender-checked), persistence
  (`settings.json`, `state.json`), `Host` implementations, the daemon client. `src/main/index.ts` wires it.
  Persistence writes go through `SerialFileWriter` (atomic temp + rename next to the target; a
  symlinked file stays a link and its target is written; temps of dead runs are removed);
  `flushSync` at quit also covers a write still in flight. settings.json is watched in its own
  directory and its link target's, and any external content that differs from what was last
  applied is applied (also an undo back to vTerminal's own write).
- **preload** — exposes exactly the IPC contract as `window.vterm` (+ `window.vtermFiles.pathForFile`
  for dropped files). No generic `ipcRenderer`.
- **renderer** — sandboxed, `app://vterminal` origin, strict CSP (`src/shared/security/csp.ts`).
- **vtermd** (`src/daemon`) — detached, survives the app; started on demand by `ensureDaemon`
  (`src/daemon/launch.ts`). In the package it runs on an official Node.js build shipped as
  `Resources/runtime/node` (pinned version + SHA-256, `scripts/fetch-node.mjs`; stripped,
  signed like the app, hardened runtime, `build/entitlements.node.plist`), with its bundle and
  node-pty in `Resources/daemon/` — so the app binary's RunAsNode fuse is off. In development
  and E2E the Electron binary in node mode runs it (dev Electron has no fuses flipped). Built
  separately by `scripts/build-daemon.mjs` (self-contained CJS, `out/daemon/vtermd.js`; packaging
  stages it with node-pty as `pty/`). The daemon _process_ gets an allowlisted environment
  (`daemonEnv`: PATH, HOME, USER, LOGNAME, TMPDIR, LANG, LC__, TZ) and `--openssl-config=/dev/null`
  — Node would otherwise honour NODE__, OPENSSL_CONF/OPENSSL_MODULES (an OpenSSL provider dylib,
  loadable under `disable-library-validation`), SSL_CERT__, UV__ — while every shell gets the
  user's full environment explicitly in its `create` request. `disable-library-validation`
  cannot be dropped with ad-hoc signing: library validation then demands the same Team ID, which
  ad-hoc signatures do not have (verified: vtnative.node is refused). Main refuses to start with
  Chromium's sandbox-disabling and launcher switches (`--renderer-cmd-prefix`, `--gpu-launcher`,
  `--utility-cmd-prefix`, …; `security/index.ts`).
- **native/vtnative** — tiny Node-API addon (`getpeereid`, process cwd, foreground pgid; and
  `trashItem` in `trash.m`, Foundation's `trashItemAtURL:resultingItemURL:` on a worker thread, used
  by main for undoable Move to Trash; `copyXattrs` (copyfile(3)), `fileFlags`/`setFileFlags`
  (stat/fchflags) in `metadata.c`, so a saved file's replacement keeps its extended attributes
  and BSD file flags; `addedTimes` in `addedtimes.c`, Finder's Date Added), built with the Command Line Tools by `scripts/ensure-native.mjs`: always
  on `npm install` (postinstall), and before `build`/`dev`/`test` whenever the SHA-256 of its
  sources (`*.c|m|h`, `binding.gyp`) differs from the stamp `build/Release/vtnative.node.sha256`
  written after the last build (content, not mtimes; ~1 ms when current). Shipped as
  `Resources/native/vtnative.node`. Every load goes through `loadNative` (`src/daemon/native.ts`):
  a binary that cannot be loaded or lacks a function throws `NativeAddonError`
  (`native-addon-outdated` → "rebuild with npm run build / npm ci"; packaged
  `native-addon-damaged` → "reinstall vTerminal"), which the daemon reports as `error:<code>`
  so the terminal and the session-service toast show it localised.

`src/shared` has no Node/DOM/Electron imports (lint-enforced) and is used by all of the above.

### Session protocol (vtermd)

Framing (`src/shared/protocol/frames.ts`): `u32 length | kind | body`; kind 1 = JSON control,
kind 2 = data (`u8 idLen | session id | raw bytes`, PTY output and input), kind 3 = snapshot
(`u32 request id | bytes`, a piece of an attach snapshot). Max frame 8 MiB; no reply ever comes
near it (snapshots are streamed, program-controlled strings are capped where they enter: title
4 KiB, cwd 4 KiB, notification payloads 16 KiB, error texts 4 KiB). Every request is answered with
a result or a typed error. Handshake `hello{protocol}` → `welcome{…, build?}` |
`reject{reason, protocol, pid}`. `build` = `{id, script, execPath}`: the id the app stamped the
daemon with (`--build`: app version + SHA-256 of the daemon bundle + runtime path,
`sessions/daemonBuild.ts`). A daemon of another id (an app update, a dev build) or whose files
are gone (a moved app: node-pty's spawn helper is missing) is offered for "Restart Session
Service" (sessions come back from snapshots); "Not Now" (the default and the Escape answer) keeps it for the launch. `npm run dev`
uses its own app data (`vTerminal-dev`), never the installed app's daemon.
bump `PROTOCOL_VERSION` on any incompatible change (the app then offers "Restart Session Service"
and can stop the old daemon by pid). Version 2 added the `signal` event (OSC 7501/9/777/99,
OSC 133 C/D) and the status-protocol answer; version 3 streams attach snapshots in snapshot frames
and added the `stopping` error code; version 4 pages `list` (`{after?}` → at most `LIST_PAGE` = 100
per reply, `client.listAll()` follows the pages), refuses a `create` beyond `--max-sessions` (default 1000) with the `limit` error code, and holds a `create` of an id whose create is still running
until that one is done (then `exists`, or its own try if the first failed).
`persistence.spec.ts` starts a fake version-2 service and drives the restart path;
`handshake.test.ts` covers the mismatch reply.

Requests (`requestArgSchemas` in `messages.ts`): `create, attach, detach, resize, signal, kill, clear,
info, list, subscribe, stats, shutdown`. Events to subscribers: `info, exit, activity, bell, signal, removed`.

- **attach**: a snapshot (the time-sliced port of `@xterm/addon-serialize` in
  `src/daemon/serialize.ts`, extended to the full terminal state: underline style/colour, OSC 8
  links, both buffers with cursor, saved cursor (DECSC), scroll region, origin mode, tab stops,
  charsets, cursor style/visibility and mouse encodings, the pending-wrap cursor (reached by
  printing the row's last character again; an empty last cell gets a space), a hyperlink open
  at the cursor, LNM, the title and title stack (CSI 22/23 t, enabled in vtermd), and colours
  the program set with OSC 4/10/11/12 (`programColors.ts`; a restore resets them) —
  `serialize.test.ts` round-trips 200 random screens cell by cell and compares the true cursor
  position) is sent as snapshot frames with socket backpressure,
  then the response `{info, cols, rows, snapshotBytes}`; every output byte after it follows as data
  frames, in order. The client library hands out one `AttachResult`; the renderer writes the snapshot
  into a fresh xterm and then the stream. Snapshots are replayed in 1 M-character chunks, each awaited
  (`src/shared/terminal/replay.ts`) — xterm discards writes beyond 50 MB pending. A detach that
  arrives before its attach was served cancels it (a client that gave up on an attach leaves no
  attachment behind). While a snapshot is serialised the session holds back parser
  input (flow control pauses the PTY if needed); snapshots of a session run one at a time, so a
  10 000-line truecolour session never stalls the echo of the others (`snapshots.test.ts` asserts it).
- **Input while (re)attaching**: everything typed, pasted or dropped into a terminal goes through
  `TerminalController.input`. While the terminal is being created, attached, restarted or
  re-attached it is held (≤ 1 MiB) and sent once, in order, when the session is live; a failed
  start discards it, an ended process gets nothing. Input sent in the moment the daemon
  connection was lost is held by `SessionService` (≤ 1 MiB per session) and sent first when the
  window attaches again. Held input only ever goes to the process it was typed for: after a
  lost service it is sent only if the session is still the same process (origin `existing`,
  same pid and start time); a session started anew or restored from a snapshot never gets it
  (it may be a password typed at the old `sudo`) — the terminal shows how many characters were
  not sent. Restart and a new tab knowingly type into the starting shell and keep the input. A
  restart marks the terminal running at once, so Enter (which restarts an exited terminal) is
  input again and never starts a second one. `typing-while-attaching.spec.ts` types right after
  ⌘T, ⌘D, Restart, Reload Window, a relaunch, into a tab never shown, and while the service died.
- **Flow control**: the renderer acks bytes after xterm has _parsed_ them (`sessions.ack`); main forwards
  acks; the daemon pauses the PTY above 1 MiB unacked per client (or 4 MiB unparsed in its own headless
  terminal) and resumes below 256 KiB. A vanished client never leaves a session paused.
- **Terminal queries** (DA, DSR, OSC 10/11): answered by the attached client's xterm; when no client is
  attached the daemon's headless terminal answers, so background sessions never stall.
- **Info**: cwd from OSC 7 (only reports from this machine — empty host, `localhost` or the host name;
  a report counts while the process that sent it is in front, otherwise and without integration the
  cwd comes from `proc_pidinfo` via vtnative), foreground process from node-pty,
  title from OSC 0/2, last exit from OSC 133;D. Refreshed on those events and leading-edge throttled on
  output — no timers while idle. Title changes are reported at most every 250 ms (agents animate a
  spinner there), the last one always.
- **Persistence**: snapshots `sessions/<id>.json` (atomic, async, in order per session; format 2 =
  one JSON metadata line + raw UTF-8, format 1 still read) of sessions whose content changed, on a
  one-shot timer (60 s) after output, on exit, on SIGTERM (reboot) and on idle exit. A session that
  keeps printing is not rewritten every minute but once it has been quiet for 10 s, at the latest
  5 minutes after its last snapshot (`Session.snapshotDue`). At most 20 000 rows of
  scrollback (fewer for very wide rows; 64 MiB cap). A failed write is tried again later (smaller
  when too large). `create{restore:{banner}}` replays a snapshot (paced, read asynchronously) +
  "Session restored" divider, then resets every mode a full-screen program may have left
  (`RESTORE_RESET`: DECSTR, mouse modes, cursor style, open link) before starting the new process
  (reboot path). A snapshot that cannot be read or replayed is moved aside to `<id>.json.bad`, the
  session starts fresh and the app shows a notice; the app labels a terminal "restored" only when
  the daemon actually loaded one. Snapshots of sessions no layout shows (left from a reboot) are
  offered with the running orphans below.
- **Security**: socket dir 0700, socket 0600, peer uid checked with `getpeereid` on every connection.
- **Lifetime**: exits 30 s after the last running session and client are gone. SIGTERM = snapshot + exit.
  Idle exit, `shutdown` and SIGTERM first stop accepting connections (the socket path disappears),
  so a client arriving meanwhile starts a fresh daemon; `connectDaemon` retries a reset during such a
  turnover. Ending sessions never starts a daemon. Sessions no layout shows are never ended by the
  app: `sessions.orphans` lists them and the renderer puts them into a "Recovered sessions" workspace
  (`workbench/recovery.ts`): kind `sessions`, no root (see "Path access"), terminals only, removed
  with its last tab. Each orphan says whether it is an SSH session (`/usr/bin/ssh`) and, when main
  started it, its host, remote folder and tmux (`sessions/origins.ts`, `session-origins.json`,
  recorded by `SshHost` at every start, dropped when the app ends the session). SSH orphans of a
  known host go to that host's own recovered workspace (`sshHost` set): `hostFor` gives it the
  SSH host, so links resolve remotely, Restart reconnects over ssh into the recorded folder (tmux
  as before) and closing ends the remote tmux session. An SSH orphan of unknown host is never
  started again (`sessions/startable.ts`, error `remote-session-ended`); its terminal says so and
  offers Close only. Terminal props `recovered: {program, remote, host?}` name the tab
  ("zsh — ~", "ssh — app") before it was ever shown. Snapshots fed in as orphans (after a reboot)
  take the same path.
- **Shell integration** (`resources/shell-integration/`, launched by `src/shared/terminal/shell.ts`):
  every shell is a login shell reading the user's own startup files. zsh: `ZDOTDIR` wrapper. bash:
  `bash -l` with HOME = `shell-integration/bash` for its start only: bash reads /etc/profile and
  our `.bash_profile`, which restores HOME and HISTFILE, reads the user's own login file as bash
  would (first prompt sees its `$?` and `$_`, the latter taken by a RETURN trap) and then sources
  `vterm.bash`, so an rc file that assigns PROMPT_COMMAND cannot lose the hooks; nothing of ours
  stays exported (an exported PROMPT_COMMAND is un-exported, it would carry the hooks into
  children). After `exec bash`/`exec zsh` the new shell has no integration. Hooks keep `$?`, `$_` and work
  under `set -euo pipefail`; PS0 on bash ≥ 4.4, a chained DEBUG trap (set at top level) before;
  bash-preexec's hook arrays when present. `shellMatrix.test.ts` compares every probe with and
  without integration on bash 3.2 and 5.x. fish: `--init-command`; fish 4 sends OSC 133 (feature
  `mark-prompt`) and OSC 7 itself, and then the script sends neither.

### Updates and signing

- **Signing**: releases are signed with one self-signed certificate ("vTerminal", SHA-1 pinned in
  `scripts/signing/identity.mjs`; key and `.p12` outside the repository, see docs/RELEASING.md).
  `scripts/package.mjs` puts its keychain on the search list while it signs (codesign finds
  identities only there; the certificate is not trusted, so electron-builder thinks it signs
  ad-hoc and `scripts/signing/sign.cjs` substitutes the identity, `--timestamp=none`, and gives the
  app the designated requirement `identifier "dev.vterminal.app" and certificate root = H"…"`).
  Without the keychain (contributors) builds are ad-hoc signed and carry no `app-update.yml`.
- **Updater** (`src/main/services/updates/`): `controller.ts` (pure, unit-tested) schedules
  checks, keeps the state Settings shows and decides the notices; `electronUpdater.ts` loads
  electron-updater on the first check (MacUpdater: GitHub provider from `app-update.yml` →
  `latest-mac.yml` → zip with SHA-512 → local proxy → Squirrel.Mac, which checks the signature
  against the running app's designated requirement and stages it; ShipIt installs after the app
  exits). "Ready" means Squirrel.Mac's own `update-downloaded`, not electron-updater's (that one
  fires before the signature check). Requests run in electron-updater's `electron-updater`
  session partition with a `webRequest` filter (HTTPS; HTTP only to loopback); the default
  session's filter (renderer) is unchanged. Packaged builds without `app-update.yml`, development
  and E2E runs never load it (`updateAvailability`).
- **Restart to Update** (`prepareUpdateRestart` in `src/main/index.ts`): asks when file transfers
  are running (no → nothing is installed now), stops them, marks the quit decided
  (so neither the quit question nor a prevented window close cancels Electron's
  `quitAndInstall`, which closes all windows first), disconnects from the daemon without ending
  sessions, flushes state and settings, then `quitAndInstall(false, true)`. A plain quit with a
  staged update follows the usual quit behaviour; ShipIt installs afterwards.
- **The daemon across an update**: the running vtermd keeps its loaded code (its bundle and
  runtime files are replaced underneath it; node-pty's spawn helper path then holds the new
  version's helper). The new app connects, sees another build id (`daemonBuild.ts`) and asks
  "Restart Session Service" / "Not Now" (§ Session protocol); with an unchanged
  `PROTOCOL_VERSION` "Not Now" keeps every program running. A release that bumps
  `PROTOCOL_VERSION` cannot keep them: the question is then the mismatch one, and restarting
  ends the programs (screens come back from snapshots) — say so in its CHANGELOG entry.
  `scripts/update-test.mjs` runs this whole path locally with two signed builds and a loopback
  feed.

## Appendix D. Renderer model

- `store/workspace.ts` holds `workspaces → tabs → layout` (persisted, debounced `state.save`). All layout
  changes go through `@shared/layout` pure functions. `flushState()` before main must see a change.
- Items are `{ id, type, props }`; `props` schemas live in `src/shared/items/<type>.ts`.
- `TerminalController` (`features/terminal/controller.ts`) lives outside React (keyed by session id) and
  is created lazily the first time a terminal is shown; React only lends it a host element. It and
  xterm.js are the separately loaded terminal engine (`terminalEngine` in `registry.ts`, see Appendix K).
  WebGL is loaded only while visible and its context is released (`WEBGL_lose_context`) when
  hidden — including when the view unmounts on a tab switch; DOM is the fallback. Chromium's GPU
  process keeps ≈ 25 MB per live context, so this is what keeps background terminals ≈ 6 MB.
- Character widths: every xterm.js — the window's (DOM and WebGL renderers alike)
  and the daemon's headless one — measures with the Unicode 11 tables (`@xterm/addon-unicode11`),
  one code point at a time; xterm.js 6 has no grapheme clustering. The shell gets a UTF-8 locale
  (`LANG` fallback in `@shared/terminal/env`, unless the user set `LC_ALL`/`LC_CTYPE`/`LANG` to
  UTF-8 already). What remains is not ours, and differs between programs:
  - ZWJ sequences (👩‍💻) are drawn as their members side by side (U+200D is zero width: 👩💻,
    4 cells). vim 9.1 does not cluster either and treats U+200D as unprintable, so vim itself
    writes the six characters `<200d>`; Neovim ≥ 0.10 and most shells/CLIs pass it through.
  - Regional-indicator pairs (🇨🇿) are two 1-cell letters for xterm.js but two 2-cell emoji for
    vim (`'emoji'` on, the default: `strdisplaywidth("🇨🇿")` is 4), so a line with a flag is
    misaligned in vim by 2 cells. `:set noemoji` does not help (it narrows real emoji as well).
    The fix would be grapheme clustering in xterm.js (`@xterm/addon-unicode-graphemes`, still
    experimental) in all three terminals at once, so the daemon's replay agrees with the window;
    even then vim would still print `<200d>` and count a flag as 4 cells. `tests/unit/renderer/
terminalWidths.test.ts` pins these widths so the note is revisited when xterm.js changes.
- Commands: descriptors in `@shared/commands/definitions/*` (id, titleKey, default keybindings, `when`,
  menu placement) drive the native menu (main) and the keyboard dispatcher (renderer, capture phase).
  Handlers are registered in the renderer with `registerCommandHandlers({...})`; `scope: 'main'`
  commands run in main. User overrides: `"keybindings": { "<command id>": "Cmd+E" | [..] | null }` in settings.json.

## Appendix E. How to add …

**A pane item type**: one file in `src/shared/items/` (props schema; additive changes only — older
state files must still parse, else add a state migration), one line in `src/shared/items/index.ts`, a
folder in `features/` with a lazily loaded view, one line in `src/renderer/items/index.ts`. Implement
`useTitle`, `isPreview`, `useModified`, `beforeClose` (dirty → Save / Don't save / Cancel) and
`onClosed` as needed.

**Opening things**: use `openFile({ path, line, column, preview, toSide })` and `openItem(item)` from
`workbench/open.ts` — they implement the target-pane rules of SPEC.md and preview replacement. The
terminal ⌘-click path hook calls `openFile` (resolved against the terminal cwd).

**A command**: add a descriptor to `src/shared/commands/definitions/<feature>.ts` (new file = one line in
`commands/index.ts`), its title to the i18n `commands` dictionaries, and a handler via
`registerCommandHandlers` in your feature (call it once at startup next to `registerCoreCommandHandlers`
in `main.tsx`). Shortcuts, menu entries and rebinding then work automatically.

**An i18n feature file**: `src/shared/i18n/locales/en/<feature>.ts` (`as const satisfies MessageTree`)
and `locales/cs/<feature>.ts` (`satisfies LocaleOf<typeof en>`), one line in each `index.ts`. Keys are
typed (`t('feature.key', params)`); plurals via `plural({...})` (Czech needs one/few/many/other). The
parity test fails on any missing/extra key or placeholder mismatch. Never hard-code UI strings: the
`vterm/no-ui-literals` lint rule rejects JSX text, user-visible attributes and menu/dialog labels.

**A settings key**: a definition in `src/shared/settings/definitions/<group>.ts` (new group = one line in
`settings/index.ts`). Values are validated per key; invalid values fall back to the default with a notice;
unknown keys are preserved. Read with `useSettings((s) => s.values['key'])`; write with
`bridge.settings.set(key, value)`.

**An IPC service**: see Appendix B. **A Host capability**: extend `HostCapabilities` in
`src/shared/host/types.ts` (additive) and implement it in `LocalHost`/`SshHost`; UI hides what a host
cannot do instead of branching on `kind`.

**Theme tokens**: UI colours are `--color-<ui key>` CSS variables from the active theme
(`themeCssVariables`), workspace swatches `--workspace-<colour>`, syntax `--syntax-<key>`, terminal area
`--terminal-background/foreground`. Spacing, radii, type scale and motion are in
`src/renderer/styles/tokens.css`. Use tokens only — no literal colours or sizes.

## Appendix F. Tests and helpers

- `npm test` = Vitest projects `unit` (pure logic, main services against temp dirs) and `integration`
  (real daemon process under node; `tests/integration/helpers/daemon.ts`: `startTestDaemon`,
  `Recorder` — use `recorder.attach(id)`, which records the attach snapshot, whenever output may
  appear before the attach — `Screen`, `waitFor`; SSH integration tests run against the temp sshd).
- `npm run e2e` builds and runs Playwright `_electron` against `out/`. Use `tests/e2e/helpers/app.ts`:
  `launchWithWorkspace()` (temp `VTERM_HOME` under `/tmp/vte-<run>-*`, own daemon, controlled zsh
  config, DOM renderer so `terminalText()` can read rows), `runInTerminal`, `waitForPrompt`,
  `answerDialogs` / `answerNextMenu` (test-side stubs for native dialogs/menus), `menuCommand`,
  `dispose()` (quits, ends the daemon, asserts every session process is gone, deletes the home).
  Every launched app gets, test-side, an **in-memory clipboard** (parallel tests must not share or
  touch the real one) and a **recorder for `webContents.startDrag`** (a real OS drag session would
  block the app until a mouse-up); a launch that fails ends its app and daemon itself.
  Explorer helpers (`helpers/explorer.ts`): fixture trees, `row()`, real DOM drops carrying real
  file-backed `File`s (`stageFiles` + `dragFiles`). SSH: `helpers/sshd.ts` (throw-away user-level
  sshd, optional fake tmux, optional `MaxSessions`), `helpers/ssh.ts`.
- **Terminal compatibility** (`terminal-{tui,unicode,input,flood,resize}.spec.ts`, helpers in
  `helpers/terminal.ts`): `terminalRows`/`terminalGeometry` read the rendered cell grid,
  `daemonScreen` attaches a second client and replays the snapshot into a headless xterm (what a
  reattaching window gets), `installProbe` writes a small Node program that turns modes on and
  prints the bytes it receives (mouse reports, pastes, cursor reports) or floods until a stop file
  exists. System TUIs run isolated from the user's configuration; screens are compared exactly.
  Latencies are timed inside the renderer (keydown → DOM mutation), not by the test's polling.
- **Stray processes**: `playwright.config.ts` tags each run (`VTE_RUN`); homes are
  `/tmp/vte-<tag>-*` and the global teardown ends (and fails the run for) daemons of _this_ run
  only, so parallel runs in other checkouts are never touched. Specs import `test`/`expect` from
  `tests/e2e/helpers/test.ts`: its automatic fixture quits the apps and ends the daemons a test
  left — also after a failure or a timeout, when the test's own `finally` never ran — and
  `endDaemon` always kills what is left of a home's daemon (found by `--home` on its command
  line), so the teardown's check is a last line of defence. The per-test bound (120 s) is a
  liveness bound for relaunching tests on a heavily loaded machine; waits are event-driven.
- **Test seams in shipped code** (`src/main/testSeams.ts`, listed exhaustively): `VTERM_TRASH_DIR`
  — "Move to Trash" moves into that folder; `VTERM_NATIVE_ADDON` — the vtnative binary to load;
  `VTERM_E2E_HIDDEN=1` — the window is created with `show: false` and never shown or focused
  (also not by a notification click or a second instance), the app hides its Dock icon (so it
  is not in ⌘-Tab either) and background throttling is off, so the page renders, runs its
  timers, reports itself visible and Playwright's screenshots are identical to a visible
  window's (checked once against a visible run). The E2E helper passes it through from the
  runner's environment: `VTERM_E2E_HIDDEN=1 npx playwright test …` keeps every window of a run
  invisible — use it for screenshot and iteration runs while someone works on the Mac. Inert
  unless `VTERM_E2E=1` (set by the harness) and the app is unpackaged. Everything else is stubbed test-side through `app.evaluate`. `VTERM_HOME` and
  `VTERM_SSH_CONFIG` are configuration overrides (see SPEC.md), not seams.
- **Waiting**: never sleep for an effect. FSEvents streams start asynchronously and may miss the
  first change after `watch()` — repeat an idempotent change until it is reported.
- `npm run package` builds two apps — signed with the release certificate when its keychain is
  there, else ad-hoc (Appendix C, "Updates and signing") — and verifies signature (with the
  certificate: authority and designated requirement), hardened runtime, entitlements, the fuse
  wire and `app-update.yml` (only in a signed release build, whose zip, `.blockmap` and
  `latest-mac.yml` it also makes) of each: the **release** `dist/mac-arm64/vTerminal.app`
  (inspector fuse off, hardened runtime with only `allow-jit` + `disable-library-validation` —
  `build/entitlements.mac.plist` says why) and the **inspectable test build**
  `dist/inspectable/mac-arm64/vTerminal.app` (the same with the inspector fuse on, because
  Playwright's `_electron` driver attaches through it; never shipped). `npm run smoke` runs the
  Playwright smoke test against the test build and `tests/packaged/release.spec.ts` against the
  release: it starts the real binary (with `--inspect`, which must be refused) without
  Playwright's driver, runs a command in the app's shell through the daemon socket and quits.
  `runAsNode` is off in both builds (the daemon has its own runtime): `ELECTRON_RUN_AS_NODE=1
vTerminal -e …` starts the app and never runs the script — `release.spec.ts` checks that, that
  the daemon's executable is `Resources/runtime/node`, and that it is no foreground app (no Dock
  icon). Shells the daemon starts stay attributed to vTerminal for TCC: the daemon is spawned
  by the app, and responsibility follows the spawning app, not the binary.
- `npm run perf` (budgets, `test-results/perf.json`, on the inspectable build);
  `npm run screenshots` regenerates the screenshots (`docs/images/` for the README:
  `readme-screenshots.spec.ts`).
- `npm ci` is sufficient in a fresh clone: the postinstall also fetches the Electron binary
  (Electron 45 dropped its own install script and would download lazily, racing in parallel workers).
- Never launch the app without a temp `VTERM_HOME` in tests; never `playwright install`; never pass
  `--no-sandbox` (main refuses to start with it).

## Appendix G. Hosts, files and watching

- **One `Host` contract** (`src/shared/host/types.ts`), implemented fully by `LocalHost` and
  `SshHost`: `stat/lstat/readdir/readFile/writeFile` (atomic, mode kept, symlinks written
  through), `realpath/readlink`, `mkdir{recursive,mode}`, `rename{overwrite,signal,onProgress}`
  (case-only renames allowed; locally a move to another volume falls back to copy + remove with
  progress), `remove{recursive}`, `trash` (`unavailable` remotely), `symlink`, and
  `copy`/`importLocal` (upload)/`exportLocal` (download) with `{overwrite, signal, onProgress}`
  through one engine (`hosts/treeCopy.ts`: scans first for totals, links as links, keeps modes and
  dates, removes the partial destination on failure/abort). **Replacing never destroys first**:
  a copy lands under a `.…vterm-tmp` sibling (`tempSibling`) and takes the target's place only when
  complete; `clearDestination` (the explorer's Replace: old item → Trash) runs right before that. **A
  move never puts the only copy under a hidden name**: on one volume it is a single rename, to
  another one the source stays until the copy is in place, and then only the entries that were
  copied and have not changed since are removed (type, inode, device, size, date); if anything
  was changed or added meanwhile, it stays where it was and the move says so (`source-changed`).
  Temp entries of running copies are never swept (`liveTemps`). `overwrite` swaps the new entry in
  (`replaceEntry`: rename/posix-rename for files, a `.…vterm-old` backup put back on failure for
  folders and — without `posix-rename` — files: `hosts/swapJournal.ts` `swapThroughBackup`).
  SFTP copies always go to a `.vterm-tmp` sibling first and are renamed into place when
  complete, so a lost connection never leaves a partial item under a real name. **Interrupted
  swaps**: every SFTP swap through a backup is recorded before its first rename in
  `<VTERM_HOME>/replace-journal.json` (host id, target, backup, incoming, fingerprints of the
  original and the new item: type, size, date, for folders a hash of their entry names) and
  forgotten once its backup is known to be gone; the next connection to that host (or the first
  after a restart; never one while the swap is still in progress) repairs from the journal only —
  backup gone → nothing; target missing → original restored; target = the new item and backup =
  the original → backup removed; anything else → both kept under visible names
  ("… (vTerminal backup)", "… (vTerminal new version)"). A leftover new copy is removed only when
  its fingerprint matches; each outcome is a localised notice (`explorer.recovery.*`). Other
  temp entries a connection loss left behind are removed through the next connection only while
  still of the kind the app created (else kept and reported). Local Replace goes through the
  Trash and never reaches the backup path. **Saving** (`writeFile` atomic, `hosts/localSave.ts`, `SftpFs.writeFile`) follows
  links (dangling ones create their target), refuses files the user may not write (`read-only`)
  and replaces through a temp file that keeps mode, group and (local, vtnative) extended
  attributes and the owner-settable BSD flags `hidden`/`nodump`/`opaque` (never `compressed`,
  `tracked`, `datavault` or SF_*) — or writes in place when a replacement would not be the same
  file (hard links, owner, ACL, flags that cannot be carried, no vtnative, no room for a temp
  file, an immutable/append-only folder). Files flagged `uchg`/`schg`/`uappnd`/`sappnd` are
  `read-only`. SFTP v3 cannot see xattrs/ACLs/flags: such files are `read-only` through the
  server's EPERM, `hidden`/`nodump` are lost when replacing, and in an append-only folder the
  save goes in place, leaving the refused temp file behind (the folder forbids removing it).
  SFTP request timeouts measure silence of the connection, not queueing. **Remote data is
  hostile**: SFTP listings with empty/"/"/NUL/over-long/duplicate names fail, the copy engine
  bounds depth and size, keeps every destination below its target, creates everything
  exclusively and checks that each folder it writes into is still the one it made; downloads
  lose setuid bits and are quarantined (`hosts/fileMetadata.ts`, vtnative `setXattr`); local
  copies keep xattrs, ACL, the carried flags and dates like Finder (vtnative `copyMetadata`);
  server texts in messages are sanitised. `exec` can stream stdout (`onStdout`; remote search
  uses it). `exec` never goes through a shell;
  `watch` is recursive and only for `capabilities.watch`. `FileStat.device` (local) tells volumes
  apart. Errors are `HostError` with codes (`HOST_ERROR_CODES`).
- **Capabilities** (`src/shared/host/capabilities.ts`, by workspace kind): `trash`,
  `revealInFinder`, `openWithDefaultApp`, `watch`, `localPaths`. The UI hides what a host cannot
  do and never branches on the kind otherwise.
- **`hostFor(workspaceId)`** in `src/main/index.ts` is the single resolver (sessions, explorer,
  documents, search, file protocol).
- **Watching**: `fs/rootWatchers.ts` keeps **one recursive watcher per (host, root)**, reference
  counted, closed with its last subscriber. Subscribers: the explorer's `WatchHub` (debounce,
  batches, root renamed/deleted/back detection through a non-recursive watch of the parent) while
  the workspace's explorer is visible, and the quick-open file list while quick open is in use
  (dropped after 60 s without a request). Open documents use `documents/watcher.ts` (one
  non-recursive watcher per directory of an open file, incl. symlink targets outside the root; a
  folder that cannot be watched, or whose watcher fails, is tried again every 5 s, and its
  documents are re-read once it works). Events only make a change visible sooner: every save, on
  any host, first compares the disk with what the buffer was based on and asks when they differ.
  Hosts without a watcher (SSH) are re-read on window focus, after own operations and on Refresh;
  documents are re-stat'ed on focus. No polling anywhere else.
- **Workbench file events** (`renderer/workbench/fileEvents.ts`): the explorer announces its own
  moves/renames/deletes (`notifyFileEvent`); the editor runtime re-keys documents (dirty buffers
  included) and re-points editor/preview/diff items; deletes re-check the document (deleted state).
  `revealInExplorer(...)` requests are handled by the explorer (it waits for the tree, opens the
  folders, selects the entry).

## Appendix H. File explorer

- **Shared logic** (`src/shared/explorer/`): POSIX paths, Finder copy names, symlink cycle check,
  shell escaping (zsh/bash/sh/fish), git porcelain-v2 parser + decorations, tree
  flattening/sort/filter/diff, volume rules (`deviceOf`, `dragOperation`), state schema, types.
  `dates.ts`: the date groups (`dateGrouper(now)`, local calendar days).
- **Dates**: `explorer.list` takes the dates the sort order needs (`ListingDates`: none /
  modified / added) and the listing says which it carries. `added` is `HostFs.addedTimes`
  (optional; `capabilities.addedDates`, local only): vtnative `addedTimes`, one
  `getattrlistbulk(2)` pass on a worker thread, no lstat per entry (missing dates: birth time, then
  mtime). `effectiveSort` maps `added` to `modified` on SSH; `listingSort` shows a listing only by
  dates it carries, so after switching nothing is grouped by a date not read yet. Sorted by
  modification date, a change inside a folder also re-reads the folder's parent (its own date
  changed).
- **Group headers** are `TreeRow`s of kind `group` (root level only), as tall as every row — the
  virtual list counts in rows — and without `data-path`, so pointer, drop and menu code treats
  them as blank space. The rows depend on `useExplorer.today` (local midnight), which `today.ts`
  moves on at midnight, on window focus and when the tree appears.
- **Main**: `ExplorerService` (the `explorer` IPC service) confines every path with `PathAccess`
  (§4 "Path-access model") and runs everything through the workspace's Host. `transfer` runs
  copy / move / duplicate / import (upload) / export (download) jobs with conflict sheets
  (Replace → Trash where the target has one, otherwise permanent / Keep both / Skip / Stop,
  "apply to all"), progress events and cancel; finished items stay. Replace completes the new
  item before the old one goes (cancel/errors/full disk keep the original): a copy under a temp
  name, a moved item where it was. Running jobs would be cut short by Reload Window, quitting and
  Restart to Update: each asks first (`askStopJobs`, default: keep transferring), then waits up to
  10 s until the stopped jobs have cleaned up (`stopAll`; the reload only cancels them);
  a replaced item in the Trash is remembered and `explorer.restoreReplaced` puts it back (Undo;
  not offered after a permanent replace). "Same item" / "into itself" / "contains the source"
  are decided by identity (`fs/identity.ts`: device + inode locally, canonical paths plus the
  folder listing for case/normalisation on SFTP). Delete = Trash locally;
  remotely permanent and **always confirmed**. Locally `Host.trash` resolves with where the item
  went (vtnative; `shell.trashItem` fallback = no Undo, `main/systemTrash.ts`); the service
  remembers what it trashed and `explorer.restore` puts it back (never overwriting, never moving
  anything it did not trash itself). `git/gitStatus.ts` is host-agnostic
  (`git --no-optional-locks status --porcelain=v2` via `Host.exec`; "git missing" is a flag the UI
  localises). Every automatic git call goes through `git/safeGit.ts`: no fsmonitor, no hooks, and
  no filter drivers defined by the repository's own config (includes and `.git` files counted),
  no recursion into submodules, no lazy fetch of a partial clone and no transport at all
  (`GIT_NO_LAZY_FETCH`, `protocol.allow=never`), an allowlisted environment (`isolateEnv`: no
  `GIT_*` of the app's own environment), and only the analysed subcommands (`rev-parse`,
  `status`, `cat-file`, `config`). Overrides travel in `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n` so
  no driver name can split them (an opened folder must never run a program it chose; the user's
  global filters such as git-lfs keep working; `safeGitHostile.test.ts` tries every known
  vector with a control showing plain git runs it — `Host.exec` takes `env`/`isolateEnv`,
  exported verbatim / `env -i` on SSH hosts); `GitMonitor` coalesces refreshes (fs events, focus, own operations on unwatched
  hosts, SSH connect): 300 ms after the last event, at the latest 2 s after the first, so a build
  that writes all the time does not freeze the status. `register.ts` holds the Electron parts (sheets, folder picker,
  `webContents.startDrag`, Finder clipboard formats, state.json key `explorer`).
- **Renderer**: `store.ts` (selection, cursor, inline edit and filter are per workspace — `views`;
  commands only take paths inside the visible tree), `model.ts` (lazy listings, re-reading only
  loaded folders; moved folders stay listed), `operations.ts` (actions, toasts, one undo history
  per workspace for move/rename/create/trash/replace), `Tree.tsx`
  (virtual list, keyboard, ARIA tree), `headerMenus.ts` (sort and view menus, lazy), `dnd.ts`, `paneDrop.ts`, `commands.ts`, `runtime.ts`.
  A single click previews a file and leaves the keyboard in the tree; double click / ↩ opens it
  pinned and focuses the editor (`ui.requestItemFocus`).
- **Drag and drop**: local trees start a _native_ file drag (Finder and other apps get real files;
  in-app targets recognise the `files` payload). Inside the tree: move on the same volume, copy
  across volumes (⌥ copy, ⌘ move), like Finder. From Finder: copy (⌘ move) — into a remote tree
  always an upload, a copy, whatever is held (`externalDropOperation`; drop bar "Upload to …", no
  ⌘ hint; main never moves an import onto a remote host either, and a cut pasted there is
  uploaded and stays cut). Panes: centre of a
  terminal → shell-escaped paths, other centre → open, edges → split. Remote trees drag inside the
  app only (HTML5 drag): onto the workspace's terminal they insert the escaped **remote** path.
  Local files dragged onto any pane of an SSH workspace show the SSH hint (upload via the explorer)
  before the pane's own handling.
- **Clipboard**: local trees put Finder-compatible file lists on the system clipboard; remote trees
  put only text there, so a later Finder copy pasted into a remote tree is an upload.

## Appendix I. Editor, previews, diff, search, quick open

**Main** (`src/main/services/documents/`, `search/`, wired by `documents/register.ts`):

- `DocumentService` reads/writes through `hostFor(workspaceId).fs`, decodes with
  `@shared/documents/encoding` (UTF-8 ± BOM, UTF-16 LE/BE, dominant EOL, binary, `lossy` → read-only),
  `head()` = `git cat-file blob HEAD:./x` via `Host.exec` (works remotely). Size limits in
  `@shared/documents/files` (10 MB read-only after confirm, 100 MB refused).
- Hot exit: `saveBackup`/`deleteBackup` are sends, written asynchronously (one write in flight per
  document, newer requests replace queued ones) to `VTERM_HOME/backups/<hash>.<seq>.json`; the
  newest file per document wins at listing, so a late write never resurrects older text or a
  discarded document; queued requests are flushed synchronously at quit (`documents/backupStore.ts`).
- `vterm-file://<workspaceId>/<path>`: image-only (by extension), GET-only, path-validated file protocol
  read through the workspace's Host — remote images in markdown and image items work over SFTP.
  PDFs travel as bytes over IPC (`readBytes`).
- `SearchService`: local host → bundled rg (`bundledRgPath()` rewrites `app.asar` → `app.asar.unpacked`)
  spawned with `--json`, parsed by `rgJson.ts`, batched `search.results`, `search.done`, 10 000-match
  cap, cancel by id. SSH → `rg --json` through the master when installed, otherwise `grep -rIn`
  (`ssh/remoteTools.ts`, ranges recomputed by `grepResults.ts`, `summary.notice`). Quick-open lists:
  local `rg --files` (cached per root, stale-while-revalidate, refreshed from the shared root watcher
  while in use); SSH `rg --files` or `find` (capped at 20 000, `FileList.tool`).

**Renderer**:

- `features/editor/store.ts` (always loaded): document facts per key `<hostId>:<path>`, host facts per
  workspace, editor status for the status bar, pending hot-exit backups.
- `features/editor/runtime.ts` (always loaded): close confirmation, recent files, hot-exit restore at
  boot, items following workbench file events, command handlers. Never imports CodeMirror.
- `features/editor/model/` (lazy): `TextDocument` (one per file, shared by every item showing it; disk
  sync via `@shared/documents/sync`; save; backups) and the CodeMirror setup (theme = CSS variables,
  so theme switches need no reconfiguration; lazy language packs).
- Item views: `EditorView`, `PreviewView` (markdown preview / side by side / source; DOMPurify; URL
  policy), `DiffView` (`@codemirror/merge`), `SearchView` (results outside React).
- `components/palette/` — the palette shell and fuzzy matcher shared with the command palette
  (modal: app shortcuts are off while it is open). Terminal ⌘-click: `terminal/pathLinks.ts`, existence checked on hover.

## Appendix J. SSH workspaces

- **Code**: `config.ts` (read-only ssh_config parser; `VTERM_SSH_CONFIG` overrides `~/.ssh/config`
  and is passed as `-F`), `argv.ts` (**the only place that builds `ssh` command lines**, argv
  arrays), `remoteShell.ts` (remote command encoding), `connections.ts` (one ControlMaster per
  destination + state machine), `remote.ts` (shared SFTP session + exec per destination; never
  hands out the SFTP client of a master known to be gone), `sftp/` (codec, pipelined client,
  `SftpFs`), `sshHost.ts` (`Host` per workspace), `service.ts` (registry + IPC), `remoteTools.ts`
  (grep/find fallbacks). Renderer: `features/ssh/` (dialog — a lazy chunk —, connect gate,
  indicators, reconnect overlay, drop hint). Shared: `src/shared/ssh/`.
- **Connections**: masters live in a private 0700 dir (`<home>/run/ssh`, or `/tmp/vterm-<uid>-<hash>`
  when the socket path would exceed 104 bytes). Terminals run `ssh -tt -o ControlMaster=auto
-o ControlPersist=600` (prompts appear in the pane); the dialog/explorer first try a background
  `BatchMode` master; SFTP and exec only join an existing master (`ControlMaster=no`, BatchMode) and
  fail with `unavailable` otherwise. When sshd's `MaxSessions` is exhausted OpenSSH falls back to a
  direct connection (tested). State changes are event driven; no polling. Host keys are never
  accepted by the app.
- **Remote commands**: a POSIX script with single-quote quoting, octal-encoded and decoded by
  `/bin/sh` on the remote, so it is safe whatever the login shell is. User data is passed as
  arguments, never spliced into scripts. Common tool directories (`/opt/homebrew/bin`, …) are
  appended to the remote `PATH`.
- **Terminals** run with the control dir as local cwd; main drops that cwd from session info
  (`SshService.adjustInfo`). Optional tmux per workspace.
- **Explorer**: the tree is wrapped in `<SshConnectGate>` (Connect / sign-in until the master is up;
  then a note that remote folders do not update live).

## Appendix K. Settings, themes, keybindings, palette, agents, usage

The seams this part relies on: every feature's settings keys live in
`src/shared/settings/definitions/*` and each has a labelled control; there is **one** palette
shell (`components/palette/Palette.tsx` + `PaletteRow.tsx`, `aria-modal`) and **one** fuzzy matcher
(`components/palette/fuzzy.ts`) for quick open and the command palette; themes drive the editor
through CSS variables only. Startup budget: the initial renderer chunk must stay under 484 KiB
(`extras.spec.ts` measures it; about half of it is React DOM; raised from 480 for saved commands,
whose settings schema, dynamic commands and shortcut index must be there at boot — the rest of
the feature is lazy) — so the 14 extra built-in
themes (`@shared/themes/catalog`) and the Czech dictionary (`@shared/i18n/all`) register on import
and the renderer loads them on demand (`store/lazyCatalogs.ts`; boot awaits `loadCatalogsFor`), and
the command palette, quick open, explorer tree, the Settings sheet and the SSH dialog are separate chunks.
The terminal engine — xterm.js with its fit/unicode11/web-links addons and
`features/terminal/controller.ts`, 362 KiB — is a chunk of its own as well, but it is needed at
boot, so it must never wait for the entry: `index.html` preloads it (`preloadChunks` in
`electron.vite.config.ts`, which fails the build if the chunk is missing or has imports of its
own) and boot starts `terminalEngine.load()` before its first IPC call; `TerminalView` shows
"Starting shell…" in the (normally never seen) case it is not there yet. Anywhere else, import
`controller.ts` or `@xterm/xterm` with `import type` only, or xterm.js lands in the entry again
(the test checks for it).
The explorer's actions load with the explorer through `features/explorer/actions.ts`. Failures
stay contained (`components/Region.tsx`): a window boundary (Reload Window — sessions live in the
daemon) and a region per sidebar, pane item, overlay and Suspense; lazy chunks use
`workbench/chunks.tsx` (`retryableLazy`, `reloadable`) so a failed load is retried, never cached.
Keyboard overlays use `components/deferred.tsx` instead of `React.lazy`: React 19 throttles
revealing suspended content by ≈ 300 ms, which made the first ⇧⌘P slow; their chunks preload when
the renderer is idle.

### Settings sheet (`features/settings/`)

- Settings are an **app-level modal sheet**, not a pane item (a design decision,
  DESIGN.md): `openSettings(section?, key?)` (`workbench/open.ts`) sets `useUi.settings`
  (`showSettings`/`closeSettings` in `store/ui.ts`; `request` increments so an open sheet follows
  a new deep link). `SettingsHost.tsx` (entry chunk, tiny) mounts `SettingsView.tsx`'s default
  export `SettingsSheet` through `components/deferred` while open — the same with zero
  workspaces. The sheet is `role="dialog" aria-modal="true"`, so the registry's modal gate
  (`modalOpen()`) keeps app shortcuts and menu commands off the window; Tab is trapped, focus
  returns on close; Escape is handled on the sheet after its children: the keybinding recorder
  and fields that cancel their own edit (search with text, text inputs: blurred) take the first
  one. ⌘F selects the search field. While a theme is previewed (`themePreview`) the scrim is
  cleared. `key` scrolls to `[data-setting]` / `[data-settings-panel]` and marks it
  (`data-linked`, an animation — no timer). The section shown last is remembered for the run.
- Saved layouts from before: `src/shared/state/retired.ts` drops `settings` items from the
  document before validation (no repair, no backup): an emptied pane goes, a split collapses
  (normalisation), an emptied tab goes and the workspace's active tab moves to its first tab
  (`persistence.test.ts`).

- The UI is **generated from the settings registry**. `model.ts` holds a one-line-per-key
  descriptor (`SETTING_ROWS`: section, group, control, `dependsOn`); a key without an entry still
  appears — in the section of its prefix (`editor.*`/`preview.*`/`search.*` → Editor,
  `explorer.*`/`git.*` → Explorer, `ssh.*`/`sftp.*` → SSH, unknown → Other) with a control derived
  from its schema (`Schema.meta`: boolean → switch, ≤ 3 options → segmented, more → select,
  number → stepper, string → text, string[] → list, anything else → validated JSON field).
- **Adding a setting** = the definition (Appendix E) + its label `settings.keys.<key>.label` (optional
  `.hint`, `.options.<value>`, list texts `.add/.remove/.placeholder/.invalid`) in
  `locales/{en,cs}/settings.ts`; optionally one `SETTING_ROWS` line for a nicer control/group. The
  unit test `settings-model.test.ts` lists keys without labels and options without labels.
- Writes go through `features/settings/write.ts` (`writeSetting`, `resetSetting`; reset removes
  the key from settings.json via `settings.reset`). Rows show "changed" (≠ default) and "invalid in
  settings.json" markers; external edits re-render live.
- Panels for structured settings: themes (`ThemesPanel`, `ThemeEditor`), keybindings
  (`KeybindingsPanel`), privacy (`PrivacyPanel`, live memory via `appearance.processMemory`,
  polled every 2 s only while shown in a visible window; the figures are working sets, which count shared libraries per process — `npm run perf` measures physical footprint). `openSettings(section)` deep-links (Help menu).

### Themes (`src/shared/themes/`)

- **Surface hierarchy** (docs/DESIGN.md): `ui.surface` is the work area, `ui.sidebar` the side
  panels, `ui.chrome` the chrome bars (tab bar, title strip, status bar), `ui.paneHeader`, and
  `ui.elevated`. `deriveSurfaces(surface, chrome, explicit?)` in `build.ts` derives them for
  every seed: the palette's chrome becomes the side panels when it sits 3–9 L\* below the work
  area, otherwise it (or the work area, when it is lighter) is stepped down to 4 L\* keeping its
  hue; chrome bars sit 40 % of the way to the work area, pane headers 35 % off it. `sidebar` is an
  optional key in `schema.ts` (`OPTIONAL_UI_KEYS`): custom/imported themes without it get it
  from `completeTheme`. `themes.test.ts` asserts the steps, that chrome lies between, that
  hairlines stay visible on every surface and AA text on `sidebar` too.
- `build.ts` turns a compact seed (surfaces, text levels, accent, semantic colours, 16 ANSI,
  syntax) into a full `Theme`; all translucent tokens are derived consistently and text tokens are
  nudged to WCAG AA on every surface they sit on (syntax ≥ 4.5, comments ≥ 3). Built-ins: vTerminal
  Dark/Light + Catppuccin Mocha/Latte, Tokyo Night, Dracula, Nord, Gruvbox Dark/Light, Solarized
  Dark/Light, One Dark, Rosé Pine/Dawn, GitHub Dark/Light (one file each; the default pair is in
  `index.ts`, the others in the lazily loaded `catalog.ts` and `BUILT_IN_THEME_IDS`). The theme
  sweep E2E (`themes.spec.ts`) applies all 16 and checks every token is set; `polish-screenshots.spec.ts`
  takes one screenshot per theme.
- Token lists (`tokens.ts`) are checked at compile time against the interfaces; `schema.ts`
  validates custom/imported themes. Custom themes live in `appearance.customThemes` (ids start with
  `custom-`); `appearance.accentColor` overrides the accent of any theme (`accent.ts`). Resolution:
  `themeForSettings(values, systemDark)` (`src/shared/settings/theme.ts`), used by main and renderer.
- Import (`importers.ts`): vTerminal JSON (`exportThemeJson`), Ghostty theme files, iTerm2
  `.itermcolors`; terminal-only formats get UI and syntax colours derived from the palette.
- Live preview: `previewTheme(theme)` / `endThemePreview()` (`renderer/theme/preview.ts`) show a theme
  everywhere (chrome + terminals) and survive settings writes until ended.
- **Editor syntax tokens** (for the CodeMirror highlight style), CSS `--syntax-<kebab-key>`:

  | token         | Lezer tags                                                                  |
  | ------------- | --------------------------------------------------------------------------- |
  | `keyword`     | keyword, controlKeyword, moduleKeyword, definitionKeyword, modifier         |
  | `string`      | string, special(string), character, docString                               |
  | `number`      | number, integer, float                                                      |
  | `comment`     | comment, lineComment, blockComment, docComment                              |
  | `function`    | function(variableName), function(propertyName), macroName                   |
  | `variable`    | variableName, definition(variableName), self                                |
  | `type`        | typeName, className, namespace                                              |
  | `constant`    | bool, null, atom, constant(name), standard(name)                            |
  | `operator`    | operator, arithmeticOperator, logicOperator, compareOperator, derefOperator |
  | `punctuation` | punctuation, bracket, separator                                             |
  | `tag`         | tagName                                                                     |
  | `attribute`   | attributeName                                                               |
  | `property`    | propertyName                                                                |
  | `regexp`      | regexp, escape                                                              |
  | `heading`     | heading (markdown)                                                          |
  | `link`        | link, url                                                                   |
  | `invalid`     | invalid                                                                     |

### Keyboard shortcuts and palette

- `src/shared/commands/editing.ts`: settings syntax (`keybindingText`), recording from key events
  (layout-independent via `event.code`), `findConflicts`/`conflictsFor` (bindings clash only when
  their `when` contexts can hold together), `withBindings` (minimal override record). An element
  with `data-keyboard-capture` receives every key (the global dispatcher skips it).
- Conflicts: `whenOverlap` knows that `terminalExited` implies `terminalFocus` and that
  `terminalFocus` / `explorerFocus` exclude each other, so focus-scoped bindings of the editor,
  explorer and terminal may share keys. The keybindings editor lists every command with a category;
  the native menu carries every command (focus-scoped ones without registering the accelerator,
  `FOCUS_CONTEXTS` in `main/menu/template.ts`). Unit tests check menu coverage and that the default
  set has no conflicts.
- Command palette (`features/palette/`): `CommandPalette` (lazy) feeds the shared `Palette` with
  commands (context captured before the palette took focus; disabled ones listed last), recent
  commands (`paletteRecent` in state.json), workspaces/tabs, and theme/language modes. Quick open
  (`features/quickopen/`) uses the same shell and matcher (paths: the file name counts most).

- **Dynamic commands** (`registerDynamicCommands` in `renderer/commands/registry.ts`): saved
  commands (SPEC §4.2, `features/savedCommands/`) are commands `savedCommands.run.<id>` built
  from settings — in the palette (`offeredCommands`, scope-filtered), the keybindings editor and
  the keyboard index, not in the native menu. A launch registers the run for the new session id
  (`sessionRuns.ts`); the controller's first attach sends it as `OpenSessionArgs.run`, main
  passes it to `Host.spawnTerminal` (`shellLaunch({ command })` locally, `terminalScript({ run })`
  over ssh) unless the session is restored from a snapshot.

### Agent awareness

- Pipeline: vtermd parses OSC 7501 / 9 / 777 / 99 and OSC 133 C/D → `signal` events (Appendix C), plus
  `activity` (≤ 1/s), `bell`, `info` (foreground process) → main `AgentService`
  (`src/main/services/agents/`) runs one **pure state machine** (`src/shared/agents/machine.ts`) per
  session with one-shot timers at its deadlines (none while at rest) → `agents.changed` to the
  renderer, Dock badge (waiting count), notifications. User input/resize (`sessions.write/resize`)
  marks echo so typing never counts as work. The renderer reports the focused session
  (`agents.focus`); together with window focus that decides "watched" (no notification) and "seen"
  (clears _done_).
- States: idle (agent present) · working · waiting (reason: quiet, bell, notification, permission,
  question, auth, blocked, turn-complete, error) · done. Sources in priority order: status
  protocol, explicit signals, heuristics (sustained non-echo output ≥ 0.9 s after a 3 s startup
  grace = working; then quiet ≥ `agents.waitingAfterSeconds` = waiting). Protocol states must hold
  400 ms before they show. _Done_ needs proof: session exit, OSC 133;D from the shell, or the agent
  gone from the foreground for 1.5 s (5 s while it speaks the protocol); a failed foreground lookup
  is "unknown". When the shell reports the command finished (OSC 133;D) while an agent is active,
  main looks at the agent's process below the shell (`ps`, once, `processes.ts`): stopped (^Z —
  fish reports 0 then) or still running (backgrounded) is not done — the agent is _suspended_
  (shown idle; output and the shell in front ignored) until it is in front again (`fg`); gone is
  done. Without a lookup (SSH terminals) a stop status (128 + SIGTSTP/SIGSTOP/SIGTTIN/SIGTTOU)
  still means suspended.
- **What the real CLIs emit** (captured 2026-11-29 in an empty temp dir, no input sent, killed
  after 8–10 s; fixtures in `tests/unit/agents/fixtures/`):
  - `claude` 2.1.321: foreground process name is **`claude.exe`** (native binary behind a
    symlink). It probes `OSC 7501;?` (Program Status Protocol), XTVERSION, kitty keyboard, DA1,
    enables focus reporting and `?2031`; no title, no bell at the trust dialog. When the terminal
    answers the probe (vtermd does: `OSC 7501;? ST`) it reports `OSC 7501;state=<working|blocked|
done|idle|error>:app=claude-code[:id=…][:kind=permission|question|auth][:progress=n]
[:title=b64][:msg=b64]` and `state=clear` on exit (verified: `state=clear` on SIGTERM; the
    format of the other states was read from the shipped CLI). Sub-agent reports carry `id=` and
    are ignored. Without an answer it emits no status at all.
  - `codex` 0.155.1: runs as **`node …/bin/codex`** with the native `codex` binary as a child in the
    same foreground group — main resolves interpreter foregrounds with one `ps` call. It queries
    OSC 10/11, kitty keyboard, cursor position, DA1, uses synchronized output; no title, no status,
    no OSC 9 at its (update) prompt. Heuristics drive it.
  - **Live check through the app** (2026-11-30, dev build, real `HOME`, nothing typed but the
    command name and the exit keys, no prompt sent; `codex --version` runs fine on PATH):
    - `claude`: foreground `claude.exe` at once; pane/status bar "Claude Idle" within ~0.15 s and
      unchanged for the whole 10 s on the trust dialog (no flicker); signals: only
      `command-executed` before start, **no OSC 7501 state at the trust dialog**. Note: it needs
      its own config (`~/.claude.json`); with `CLAUDE_CONFIG_DIR` pointing elsewhere it shows the
      first-run theme picker instead. Ctrl-C ×2 does not leave the trust dialog; Esc does:
      signals `status clear`, `command-finished 0`, foreground `zsh`, pane/tab "Exited" (done).
    - `codex`: foreground group at its update prompt is **only `node …/bin/codex`** (the native
      child does not exist yet), so the `comm` name `node` alone never matched. Fixed: the lookup
      reads `args` and takes an interpreter's script name. Then: "Codex Idle" from the start,
      no signals at all, unchanged for 10 s; Ctrl-C ×2: `command-finished 0`, foreground `zsh`,
      "Exited" (done). The earlier "exited with 1" was not reproduced.
- Notifications (`src/main/services/notifications/`): only on transitions into waiting / done and
  for commands longer than `notifications.commandMinSeconds` (from OSC 133 C→D), only when that
  session is not the focused pane of the focused window, coalesced within 1.2 s, click reveals the
  pane (`agents.reveal`). macOS asks for permission once on the first notification; the settings
  explain where to change it and offer a test notification. E2E asserts them by replacing
  `Notification.prototype.show` in main (`tests/e2e/agents.spec.ts`).
- E2E fake agents (`tests/e2e/helpers/agents.ts`): APFS clones of the test runner's Node binary
  named `claude` / `codex` running a script — a real foreground process with the agent's name.
- **SSH terminals**: the local foreground process is always `ssh` and the remote one is unknown,
  so `SshService.adjustInfo` reports `foreground: null` (and no cwd) for them. Agent detection
  there is **in-band only**: the Program Status Protocol (the remote agent probes `OSC 7501;?`
  through the PTY and vtermd answers it like any terminal query), OSC 9/777/99 notifications and
  the bell. Name heuristics never apply. As the foreground is unknown, a protocol `state=clear`
  (agent exited) means _done_ (`foregroundKnown` in the machine); locally `clear` waits for the
  foreground check. Covered by `tests/e2e/ssh-agents.spec.ts` (fake agent over the temp sshd,
  notification click-through to the exact pane in another workspace).

### Usage (Claude Code, Codex)

A status-bar item (`features/usage/UsageStatusItem.tsx`, popover `UsageBody.tsx` as a lazy
chunk) shows Claude Code's tokens in the current 5-hour block and Codex's 5-hour limit in
percent; the popover adds the block's input/output/cache split and models, today and the last 7
days (Claude), both Codex windows with reset times, "as of" and tokens today. Everything is
**estimated from the CLIs' local logs** — no network request, no account.

- **Pure parsing** (`src/shared/usage/`): `claude.ts` reads assistant records
  (`message.usage`, `message.model`, `timestamp`; streamed copies deduplicated by
  `message.id` + `requestId`, last wins) and limit records (`quotaLimits` /
  `apiErrorParams.rate_limit_info`, shown only while `resetsAt` is in the future); 5-hour
  blocks start at the first activity after ≥ 5 h idle, floored to the hour. `codex.ts` reads
  `token_count` events (running totals; `rate_limits.primary/secondary` with `used_percent`,
  `window_minutes`, `resets_at`; a window whose reset time has passed shows no percentage).
  Lines are prefiltered by substring before `JSON.parse`; only numbers, timestamps, model ids
  and limit types leave the parsers — never content. A candidate line of unexpected shape is
  counted, and when such lines dominate the tool shows **unavailable** instead of numbers.
- **Reader** (`main/services/usage/`): a fixed, read-only, main-only reader of
  `$CLAUDE_CONFIG_DIR/projects` (default `~/.claude/projects`) and `$CODEX_HOME/sessions`
  (default `~/.codex/sessions`) — not part of PathAccess and not reachable from the renderer
  with any path. Only `.jsonl` files modified in the last 8 days; incremental per-file offsets
  (only appended complete lines are read again; a replaced/truncated file starts over); the
  first read of a file covers at most its last 48 MB (`partial` is shown); lines over 8 MB are
  skipped; reads yield to the event loop per 1 MB chunk.
- **When it runs**: never at startup. The renderer sends `usage.watch(true)` once the item is
  mounted, the window is visible and the renderer is idle (`requestIdleCallback`), and
  `watch(false)` when hidden, unmounted or switched off (also on reload/crash). Only while
  watching: recursive FSEvents watchers on both folders, refreshes throttled to one per 3 s that
  look only at the reported files (`usage/listing.ts`; the whole tree is walked at first, when a
  folder came or went, and every 5 minutes against dropped events), and
  one timer for the next boundary (block end, limit reset, midnight). No polling.
- **Settings › Agents › Usage**: `usage.enabled`, `usage.claude`, `usage.codex`. A tool whose
  folder does not exist is hidden; no tool → no item.
- **Claude Code limits bridge (opt-in)**: Claude Code hands `rate_limits` (`five_hour`,
  `seven_day`, gateway `spend_limit`; each `{used_percentage, resets_at}` with epoch seconds,
  windows may be absent; per the statusline docs, no model-specific windows are documented, so
  any other key with a numeric `used_percentage` is shown with a label derived from its key) only
  to the `statusLine` command on stdin. `resources/claude-status-hook.sh` (copied to
  `<VTERM_HOME>/usage/`, 0700) keeps only `rate_limits` plus `captured_at` in
  `claude-limits.json` (0600, temp + `mv`; `plutil -extract rate_limits json`), then runs the
  previous command stored in the sidecar `claude-prev-command` with the same stdin. It prints
  nothing of its own and never fails. `main/services/usage/bridge.ts` installs / removes it:
  changes only `statusLine` in `<CLAUDE_CONFIG_DIR>/settings.json` after a timestamped backup,
  atomically, keeps other keys and indentation, refuses non-JSON, remembers the previous value in
  `<VTERM_HOME>/usage/claude-bridge.json` and never overwrites a `statusLine` the user changed
  since (state `replaced`). The config is written only by the two explicit actions. The usage
  service reads the one file (validated in `shared/usage/limits.ts`: 0–100, sane times; stale
  after 6 h or past a window's reset) and watches its folder while visible.
- **Tests**: unit tests with hand-made synthetic lines (`tests/unit/usage/`: parsing, garbled
  and reshaped lines, dedupe, blocks, aggregation, incremental reads, tail cap, watchers; limits
  parser, hook script via `sh`, bridge round-trips, status text en/cs); E2E
  with synthetic homes via `CLAUDE_CONFIG_DIR` / `CODEX_HOME` (`tests/e2e/usage.spec.ts`).
  Every test launch points both variables at non-existent folders, so tests never read the
  developer's real logs.

## Appendix L. Workbench interaction rules

- **Placement** (`workbench/open.ts`): a non-terminal item stacks into the most recently
  focused non-terminal pane of the tab; without one it splits the active pane to the right when
  both halves keep `workbench.minSplitWidth` px (setting, default 320, 280–1200; at 1280 px
  with both sidebars a file opens beside the terminal). Without that room it stacks into the
  active pane and a once-per-run toast offers "Open to the Side" (moves it into a right split).
  `toSide` (⌥-click, ⌘↵, Compare) always splits. ⌘D/⇧⌘D (`actions.splitActivePane`) follow
  the same rule: without room a toast offers "Split Anyway".
- **Pane scrolling** (`panes/usePaneScroll.ts`, `PaneArea.tsx`): `.pane-area__scroller` scrolls
  once the layout's minimum exceeds the window; the active pane is revealed (smallest scroll)
  on activation, layout change, focus-in and resize; hidden edges get `.pane-area__shadow--*`
  and `.pane-area__more--*` buttons.
- **Minimum pane size** (`panes/SplitView.tsx`): 280 × 140 px per pane; `minExtent()`
  (`@shared/layout`) gives every split child an inline min size, dividers stop there, and the
  pane area scrolls when the window is smaller than the layout's minimum (chosen over collapsing
  panes: nothing moves, nothing is hidden).
- **Responsive pane views**: every `.pane` is a size container named `pane`. Toolbars mark
  secondary controls `data-overflow="narrow"` (hidden below 440 px) and render
  `components/ToolbarOverflow` (the "…" menu offering exactly those); banners and exit bars put
  their actions on a row of their own below 520/480 px. The E2E sweep `narrow-panes.spec.ts`
  checks every item type at 280/400/640 px (controls inside the pane, no overlaps, no wrapped
  labels). Item tabs keep natural widths (72–220 px) and middle-truncate file names
  (`panes/titles.ts`).
- **Context menus** (`workbench/contextMenus.ts`): `popupMenu([...command ids | 'separator' |
{command, enabled} | {id, label, run}])` builds native menus from the command registry
  (labels, shortcuts, enabled state); the clicked item/tab is activated first so commands act
  on it. Terminal (`terminal/menu.ts`), item tabs/pane header, tabs, status bar.
- **Edit › Find** (`workbench/find.ts`): `edit.find/findNext/findPrevious/replace` route to a
  handler per item type (`registerFindHandler`) or to the explorer filter when the explorer has
  the keyboard.
- **Keyboard regions** (`workbench/focus.ts`): ⌃0 workspaces tree (roving tabindex, arrows,
  Enter opens and focuses the tab, F2, ⌘⌫), ⇧⌘E explorer (focus is queued until the lazy tree
  mounts), ⌘⎋ active pane; Escape in either sidebar returns to the active pane.
- **Sidebars in narrow windows** (`workbench/sidebars.ts`, `app/SidebarOverlay.tsx`): an
  explicit toggle wins over the auto-collapse by showing the sidebar as an overlay
  (`ui.sidebarOverlay`); growing the window turns it into the regular sidebar.
- **Tab titles** (`tabs/tabTitles.ts`): user title, else the first terminal ("process —
  folder", agents "Claude — folder · done"), else the first item; never the focused item.
  `programName` drops paths, the login dash and node-pty's `spawn-helper`; `TabTitle` numbers
  equal terminal titles within a workspace ("folder · 2"). The daemon refreshes session info
  once more at the end of an output burst (`Session.scheduleTrailingRefresh`).
- **Type-ahead** (`workbench/typeahead.ts`): commands that open a lazily loaded
  input (quick open, palette, ⇧⌘F search, Add SSH) call `expectTypeahead()`; a capture-phase
  keydown listener keeps printable keys, Backspace and ↵ (≤ 3 s, Escape and ⌘/⌃ shortcuts pass)
  until the input calls `claimTypeahead()`. The palette's `pending` prop (deferred ranking or a
  loading file list) holds ↵ until the results match the query. Audited: settings search, find
  bars, go-to-line and rename fields are in already-loaded code and need none.
- **Loose terminals** (`workbench/looseTerminals.ts`, `store/workspace.ts addLooseTerminal`):
  the built-in root-less `terminals` workspace (`isRootless`: no file root, no path-access root,
  no indexing), kept last in the list by the store's `set` normaliser and pruned with its last
  tab; the left sidebar lists it apart (`TerminalsSection`). The explorer's note offers
  `adoptLooseTerminal`: `openFolderAsWorkspace(cwd, { withTerminal: false })` (the normal open
  flow and its confirmations, so path access widens only through the usual workspace root) and
  `moveTab` into it.
- **Workspace rows** (`workspaces/LeftSidebar.tsx`, `sidebar.css`): blocks with avatar, a
  full-width name line and a `__meta` line (branch, SSH, agents, count); compact density puts
  the meta after the name with `flex-shrink: 100` so the name wins.
- **Interface size** (`theme/appearance-values.ts`): `appearance.uiFontSize` (default 13, in
  the roomier Comfortable metrics of the redesign) scales `--ui-scale`, the text ramp, spaces
  and metrics (`--control-sm/md`, rows, bars, `--tab-height`); no text step goes below 12 px
  (`MIN_TEXT`); icons use `calc(px * var(--ui-scale))`. View › Zoom Interface
  (`workbench/uiZoom.ts`).
- **Tab bar** (`tabs/TabBar.tsx`, `tabs.css`): separators are a `background-image` (pseudo
  elements mark drops); the attention dot and the close button share one end slot; the strip
  reports hidden edges with `useEdgeFade(strip, tabCount)`, keeps the active tab in view and
  then shows **All tabs** (a native menu of the titles as the strip shows them).
- **Action bar** (`workspaces/ActionBar.tsx`): command ids → icon buttons (title and shortcut
  from the registry), plus Saved Commands (`showSavedCommandsMenu`, the `+` chevron's menu),
  `RailActions` for the rail; no overflow menu — the sidebar's minimum width
  is `leftSidebarMinWidth` (`theme/appearance-values.ts`: the stored 180 px, or wider when the
  interface size needs it for every button); `appearance.actionBar` hides it.
  `view.toggleColorScheme` writes `appearance.colorScheme` to the kind not showing now.
- **Markdown views** (`editor/markdownMode.tsx`, `EditorView.tsx MarkdownEditor`): editor
  item prop `view`; the header switch comes from the item type's `HeaderControls`
  (`items/registry.ts`); the `DocumentEditor` stays mounted (`textHidden` in Preview) so save,
  find, undo, dirty state, banners and hot exit are shared; `RenderedMarkdown` is its own lazy
  chunk; positions map by `data-source-line`. `canonicalItem` (`shared/state/schema.ts`)
  migrates saved Markdown `preview` items.
- **Toasts** (`store/ui.ts`): at most 2, same key coalesces with a count, only the newest keeps
  its action, 5 s (paused on hover/focus), rendered inside `.app__main` above the status bar.
  The 5 s are a wall-clock deadline (`notices/toastClock.ts`): one timer for the next deadline,
  and overdue toasts leave as soon as the window is focused or shown again — Chromium throttles
  the timers of hidden or covered windows.
- **Restore marker** (`terminal/RestoreMarker.tsx`): from the session origin (`existing` →
  "still running — reattached", `restored` → "restored — previous process ended"), once per
  terminal and run.
- **Terminal contrast**: `terminal.minimumContrastRatio` (xterm option, default 4.5);
  `build.ts` keeps every ANSI colour ≥ 3:1 on the background (black on dark themes excepted).

## Appendix M. Czech UI glossary

workspace = pracovní prostor · tab = karta · pane = podokno · sidebar = postranní panel ·
session = relace · prompt = výzva · theme = motiv · accent colour = barva zvýraznění ·
keyboard shortcut = klávesová zkratka · command palette = paleta příkazů · notification
(macOS) = oznámení · in-app toast = hlášení · scrollback = historie výstupu · explorer =
průzkumník · settings = nastavení · zoom pane = maximalizovat podokno · toggle X = zobrazit/skrýt X
(an on/off setting shown as a checkbox menu item = „Zobrazovat X“).
