# vTerminal

**A macOS terminal workspace for running many projects and AI coding agents side by side —
with sessions that survive the window, and no network connections of its own beyond an update
check you can turn off.**

[![CI](https://github.com/eLh0m3r0/vTerminal/actions/workflows/ci.yml/badge.svg)](https://github.com/eLh0m3r0/vTerminal/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/eLh0m3r0/vTerminal)](https://github.com/eLh0m3r0/vTerminal/releases/latest)
[![License: MIT](https://img.shields.io/github/license/eLh0m3r0/vTerminal)](LICENSE)
![Platform: macOS 14+ on Apple silicon](https://img.shields.io/badge/platform-macOS%2014%2B%20%C2%B7%20Apple%20silicon-lightgrey)

[Česky](README.cs.md)

![vTerminal: workspaces on the left, a split of three terminals and an editor, the file explorer on the right, Claude Code and Codex usage in the status bar](docs/images/workbench-dark-en.png)

vTerminal puts terminals, files, Markdown previews and diffs into one split layout per tab,
grouped into workspaces (a folder on this Mac or on an SSH host). Every terminal lives in a small
background service, so closing the window, quitting or a crash never ends a running agent or
build. It is built with Electron, xterm.js and CodeMirror, in strict TypeScript, and tested
end to end.

## Why

- **Private by construction.** The only requests vTerminal makes itself are its update checks,
  which ask GitHub Releases for a newer version (Settings › General › Updates; they can be turned
  off): no telemetry, crash reports, remote fonts or CDNs. Chromium's background
  networking and component updates are switched off, every renderer request that is not the
  app's own protocol is cancelled, the CSP starts from `default-src 'none'` and every permission
  request is denied. An end-to-end test runs a full session with Chromium's network log on and
  `lsof` on every app process, and fails on anything but loopback test traffic.
  ([Security model](#security-model))
- **Sessions that outlive the window.** Shells run in `vtermd`, a session service that keeps a
  headless copy of each terminal. Quitting, a crash or a reload reattaches every terminal with
  its exact screen and scrollback; after a reboot each one comes back in its last folder with
  its old output above a "session restored" divider.
- **Agents side by side.** vTerminal recognises Claude Code, Codex, Gemini, aider and opencode
  sessions and shows _working / waiting for input / done_ on the pane, tab, sidebar and Dock;
  ⌥⌘A jumps to the next agent that waits. The status bar shows Claude Code and Codex usage
  limits, read from their local files only.

## A tour

<!-- prettier-ignore -->
| | |
|---|---|
| ![Markdown source and rendered preview side by side, with the explorer showing git status](docs/images/markdown-en.png) | ![The usage popover: 5-hour and weekly limits with an even-pace marker for Claude Code and Codex](docs/images/usage-en.png) |
| **Explorer, editor, Markdown.** A lazy, virtualised file tree with git colours, drag and drop to and from Finder, undo; CodeMirror 6 with atomic saves that keep permissions, extended attributes and file flags; Markdown as source, preview or both. | **Usage at a glance.** 5-hour and weekly limits of Claude Code and Codex with an even-pace marker and a projection, from the tools' local files. No account, no request. |
| ![Settings as a sheet over the window: interface size and the built-in themes](docs/images/settings-en.png) | ![An SSH workspace: a remote shell next to a remote file opened over SFTP, with the remote explorer](docs/images/ssh-en.png) |
| **Settings and themes.** Settings open as a sheet and apply live; 16 built-in themes, custom themes with live preview, Ghostty and iTerm2 theme import, every shortcut rebindable. | **SSH workspaces.** The system `ssh` with your own config; files go over the same connection through vTerminal's own SFTP client. vTerminal never sees a password or key. |

The same window in a light theme:

![The workbench in the vTerminal Light theme](docs/images/workbench-light-en.png)

### Features

- **Terminals** — xterm.js with WebGL while visible, truecolor, mouse, bracketed paste, OSC 8
  links, OSC 52 clipboard writes (asked first; reading is never allowed), find, ⌘-click on URLs
  and `path:line:col`, jump between prompts (⌘↑ / ⌘↓). Shell integration for zsh, bash and fish
  is injected without touching your dotfiles.
- **Saved commands** — keep a command you type again and again (`ssh -t host 'tmux new -As …'`)
  under a name and run it with one action: from the command palette, the menu next to the tab
  bar's +, or its own shortcut. It runs exactly as written in your login shell, in a new tab, a
  split or the terminal in front, in the folder you choose; Settings › Saved Commands.
- **Splits of anything** — every tab is a split layout of terminals, editors, previews, diffs and
  search results; drag panes and files onto a pane's centre (stack) or edge (split).
- **Explorer** — one FSEvents watcher per workspace, symlink handling (badges, cycles, broken
  links), multi-select, cut / copy / paste with Finder, conflicts with Replace / Keep Both / Skip,
  cancellable copies with progress, ⌘Z for the last move, rename, creation, Trash or Replace.
- **Editor and previews** — CodeMirror 6 with lazily loaded languages; UTF-8 / UTF-16 and line
  endings preserved; unsaved text survives quitting; external changes reload clean buffers and
  offer Reload / Keep / Compare for dirty ones. Images, PDFs, diffs against `HEAD`.
- **Search** — workspace search with ripgrep (streaming, regex, include / exclude), quick open
  (⌘P), a command palette listing every command with its shortcut (⇧⌘P).
- **Agent awareness** — in-band signals first (Claude Code's Program Status Protocol, OSC 9 /
  777 / 99 notifications, the bell), then heuristics from the foreground process and output
  activity; macOS notifications for sessions you are not looking at.
- **English and Czech**, switched live, menus and notifications included.

<!-- install:start -->

### Download

Get `vTerminal-<version>-mac-arm64.zip` from the
[latest release](https://github.com/eLh0m3r0/vTerminal/releases/latest) (Apple silicon,
macOS 14 or later). Each release also lists the archive's SHA-256; to check it:
`shasum -a 256 vTerminal-*-mac-arm64.zip`.

1. Unzip the archive and move `vTerminal.app` to `/Applications`.
2. Open it. The build is signed with vTerminal's own certificate but **not notarized** (there
   is no Apple Developer ID behind it), so macOS refuses the first launch. Close the warning
   without moving the app to the Trash.
3. Open **System Settings › Privacy & Security**, scroll down to the message about vTerminal
   and click **Open Anyway**, then choose **Open** in the warning that follows (macOS may ask
   for your password). From then on vTerminal opens like any other app.

Alternatively, remove the quarantine attribute that the download added, then open the app
normally:

```sh
xattr -dr com.apple.quarantine /Applications/vTerminal.app
```

Only do either for a download you trust — for example one whose checksum matches the release.

### Updating

vTerminal updates itself: it checks GitHub Releases at start and every four hours, downloads a
new version in the background and installs it when you quit — or at once with **Restart to
Update** in the notice, in the vTerminal menu or in Settings › General › Updates (also **Check
for Updates…** and the switch that turns automatic updates off). Terminals keep running through
the restart; when the new version finds the old version's session service still running, it
offers to restart it — **Not Now** keeps the programs in your terminals running. An update is
installed only when it is signed with the same certificate as the app.

**Coming from 0.2.0 or older:** those versions were signed ad hoc and cannot update themselves.
Install the new version by hand once, as above (quit vTerminal and replace the app); from then on
updates are automatic.

<!-- install:end -->

## Keyboard shortcuts

Everything is a command: in the command palette (⇧⌘P), in the native menus, and rebindable in
Settings › Keyboard Shortcuts (conflicts are shown). The ones to know first:

| Shortcut     | Command                                               |
| ------------ | ----------------------------------------------------- |
| `⌘D` / `⇧⌘D` | Split right / down                                    |
| `⌘T` / `⇧⌘T` | New terminal tab / new terminal outside a workspace   |
| `⌘O` / `⇧⌘O` | Open a folder / connect to an SSH host as a workspace |
| `⌘P` / `⇧⌘F` | Go to file / find in workspace                        |
| `⇧⌘P`        | Command palette                                       |
| `⌥⌘A`        | Go to the next waiting agent                          |
| `⌘B` / `⌥⌘B` | Toggle the workspaces sidebar / the explorer          |
| `⌘,`         | Settings                                              |

<details>
<summary>All default shortcuts (generated from the command registry)</summary>

<!-- prettier-ignore-start -->
<!-- shortcuts:start (generated by tests/unit/docs/readme.test.ts) -->

#### App

| Shortcut | Command | Where |
|---|---|---|
| `⌘,` | Settings… |  |
| `⌥⌘Q` | Quit and End All Sessions |  |
| `⌘Q` | Quit vTerminal |  |

#### Workspaces

| Shortcut | Command | Where |
|---|---|---|
| `⌘O` | Open Folder as Workspace… |  |
| `⌃⌘]` | Next Workspace |  |
| `⌃⌘[` | Previous Workspace |  |
| `⌃1` | Go to Workspace 1 |  |
| `⌃2` | Go to Workspace 2 |  |
| `⌃3` | Go to Workspace 3 |  |
| `⌃4` | Go to Workspace 4 |  |
| `⌃5` | Go to Workspace 5 |  |
| `⌃6` | Go to Workspace 6 |  |
| `⌃7` | Go to Workspace 7 |  |
| `⌃8` | Go to Workspace 8 |  |
| `⌃9` | Go to Workspace 9 |  |
| `⇧⌘O` | Connect to SSH Host… |  |

#### Tabs

| Shortcut | Command | Where |
|---|---|---|
| `⌘T` | New Terminal Tab |  |
| `⇧⌘W` | Close Tab |  |
| `⇧⌘]` | Next Tab |  |
| `⇧⌘[` | Previous Tab |  |
| `⌘1` | Go to Tab 1 |  |
| `⌘2` | Go to Tab 2 |  |
| `⌘3` | Go to Tab 3 |  |
| `⌘4` | Go to Tab 4 |  |
| `⌘5` | Go to Tab 5 |  |
| `⌘6` | Go to Tab 6 |  |
| `⌘7` | Go to Tab 7 |  |
| `⌘8` | Go to Tab 8 |  |
| `⌘9` | Go to Tab 9 |  |

#### Panes

| Shortcut | Command | Where |
|---|---|---|
| `⌘D` | Split Right |  |
| `⇧⌘D` | Split Down |  |
| `⌘W` | Close |  |
| `⌥⌘W` | Close Pane |  |
| `⇧⌘↩` | Zoom Pane |  |
| `⌃⇥` | Next Item in Pane |  |
| `⌃⇧⇥` | Previous Item in Pane |  |
| `⌥⌘←` | Focus Pane Left | several panes |
| `⌥⌘→` | Focus Pane Right | several panes |
| `⌥⌘↑` | Focus Pane Above | several panes |
| `⌥⌘↓` | Focus Pane Below | several panes |
| `⌃⌘←` | Move Divider Left | several panes |
| `⌃⌘→` | Move Divider Right | several panes |
| `⌃⌘↑` | Move Divider Up | several panes |
| `⌃⌘↓` | Move Divider Down | several panes |

#### Explorer

| Shortcut | Command | Where |
|---|---|---|
| `⇧⌘E` | Focus Explorer |  |
| `⌥⌘N` | New File |  |
| `⇧⌘N` | New Folder |  |
| `⌘↓` | Open Selected File | explorer |
| `⌘↩` | Open Selected File to the Side | explorer |
| `⌘↑` | Select Parent Folder | explorer |
| `↩` · `F2` | Rename | explorer |
| `⌘⌫` | Move to Trash | explorer |
| `⌘X` | Cut Files | explorer |
| `⌘C` | Copy Files | explorer |
| `⌘V` | Paste Files | explorer |
| `⌘A` | Select All Files | explorer |
| `⌥⌘C` | Copy Path | explorer |
| `⌥⇧⌘C` | Copy Relative Path | explorer |
| `⌘Z` | Undo File Operation | explorer |
| `⌥⌘R` | Reveal in Finder | explorer |
| `⌥⌘F` | Filter Files |  |
| `⇧⌘.` | Show Hidden Files |  |

#### Terminal

| Shortcut | Command | Where |
|---|---|---|
| `⇧⌘T` | New Terminal |  |
| `⌘C` | Copy | terminal |
| `⌘V` | Paste | terminal |
| `⌘A` | Select All | terminal |
| `⌘K` | Clear | terminal |
| `⌘↑` | Previous Prompt | terminal |
| `⌘↓` | Next Prompt | terminal |
| `↩` | Restart Session | ended terminal |

#### Search

| Shortcut | Command | Where |
|---|---|---|
| `⌘P` | Go to File… |  |
| `⇧⌘F` | Find in Workspace… |  |

#### Editor

| Shortcut | Command | Where |
|---|---|---|
| `⌘S` | Save | editor |
| `⌥⌘S` | Save All |  |
| `⌃G` | Go to Line… | editor |
| `⌥Z` | Word Wrap | editor |
| `⇧⌘V` | Toggle Markdown Preview | editor |
| `⌥⌘V` | Markdown Side by Side | editor |

#### View

| Shortcut | Command | Where |
|---|---|---|
| `⌘B` | Toggle Workspaces Sidebar |  |
| `⌥⌘B` | Toggle Explorer |  |
| `⌃0` | Focus Workspaces Sidebar |  |
| `⌘⎋` | Focus Active Pane |  |
| `⌃⌘=` · `⌃⌘+` | Zoom In Interface |  |
| `⌃⌘-` | Zoom Out Interface |  |
| `⌃⌘0` | Actual Interface Size |  |
| `⌘=` · `⌘+` | Bigger Terminal Text |  |
| `⌘-` | Smaller Terminal Text |  |
| `⌘0` | Actual Terminal Text Size |  |

#### Command palette

| Shortcut | Command | Where |
|---|---|---|
| `⇧⌘P` | Command Palette… |  |

#### Agents

| Shortcut | Command | Where |
|---|---|---|
| `⌥⌘A` | Go to Next Waiting Agent |  |
| `⌥⇧⌘A` | Show Agents |  |

#### Edit

| Shortcut | Command | Where |
|---|---|---|
| `⌘F` | Find… |  |
| `⌘G` | Find Next |  |
| `⇧⌘G` | Find Previous |  |
| `⌥⌘F` | Replace… | editor |

<!-- shortcuts:end -->
<!-- prettier-ignore-end -->

</details>

## How it works

```mermaid
flowchart LR
  subgraph app["vTerminal.app (Electron)"]
    R["Renderer<br/>React · xterm.js · CodeMirror<br/>sandboxed, no Node"]
    P["Preload<br/>typed bridge"]
    M["Main process<br/>IPC · files · git · search<br/>settings · SSH / SFTP"]
    R <--> P <--> M
  end
  D["vtermd session service<br/>bundled Node.js runtime<br/>headless terminal per session"]
  S["shells and agents<br/>(PTYs)"]
  H["SSH hosts<br/>system ssh · SFTP"]
  M <-->|"unix socket 0600<br/>framed protocol"| D
  D --- S
  M --- H
```

The renderer is a sandboxed web page that can only call a narrow, schema-checked IPC contract.
The main process owns every file operation and checks each path against what the user opened.
Terminals do not live in the app at all: `vtermd`, a detached service on its own bundled
Node.js runtime, owns the PTYs and keeps a headless xterm.js per session, so any window can
attach later and receive an exact snapshot followed by the live stream. Output is flow-controlled
end to end, so `cat` of a 100 MB file never freezes the window and ⌃C stays responsive.

The full picture — processes, the keystroke and reattach data flows, the path-access model,
persistence and the test strategy — is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the
visual system is in [docs/DESIGN.md](docs/DESIGN.md) and the product requirements in
[docs/SPEC.md](docs/SPEC.md).

### Sessions: what survives what

| Event                                                      | What happens                                                                                                                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quit (default "keep sessions running")                     | Processes keep running; the next start reattaches every terminal ("still running — reattached"). "Ask" and "End all sessions" are settings; ⌥⌘Q quits and ends them. |
| App or window crash                                        | The service is unaffected; the app reattaches when it starts again.                                                                                                  |
| Layout lost (crash before saving, unreadable `state.json`) | Sessions are never ended behind your back: they appear in a **Recovered sessions** workspace.                                                                        |
| Reboot / logout                                            | Processes end. Snapshots bring every terminal back in its last folder with its scrollback above a "session restored" divider.                                        |
| Closing a tab or pane                                      | Ends its sessions (asks first while a program other than the shell runs).                                                                                            |

The service quits by itself 30 s after its last session and client are gone.

## Security model

- **Renderer**: `sandbox`, context isolation, no Node, a strict CSP, no remote content,
  `webview`, navigation or `window.open`; every IPC argument is schema-checked and the sender is
  verified. Markdown and HTML previews are sanitised and cannot run scripts or load remote
  resources.
- **Path access**: every file operation the main process performs for the window must be one
  you asked for — inside the workspace folder (changes only through its real path, never through
  a symlink pointing out of it), or a file that reached the main process through a trusted
  channel (a Finder drop, the Finder clipboard, a ⌘-clicked terminal path it confirmed). Text
  that programs print, Markdown from a repository or remote listings cannot steer it elsewhere.
- **Clipboard**: programs may write to it (OSC 52) only from the focused terminal and after
  asking; reading is never possible. Pastes are stripped of control characters; multi-line
  pastes are confirmed.
- **Session service**: socket `0600` in a `0700` folder, peer user id checked with
  `getpeereid`; it starts with a minimal environment and no OpenSSL configuration, while your
  shells still get your full environment.
- **Electron fuses and signing**: `runAsNode`, `NODE_OPTIONS` and the Node inspector are off in
  the release build; ASAR integrity validation is on; hardened runtime with two entitlements
  (JIT, and loading native modules signed without an Apple Team ID). The app refuses to start
  with switches
  that disable Chromium's sandbox.
- **Git calls made by the app** (branch, status, the `HEAD` version of a file) never run programs
  chosen by a repository: no hooks, fsmonitor, filter drivers, submodule recursion, lazy fetches
  or network transports.
- **Not protected against: other programs running as you.** Like every terminal, vTerminal runs
  what its shells are told to run, and any process of your user can tell it to (by editing
  `~/.zshrc`, the app's settings, or through the session socket). Privacy permissions you grant
  vTerminal (Files and Folders, Full Disk Access) are therefore effectively available to every
  process running as you — as with Terminal or iTerm2. Grant individual folders rather than Full
  Disk Access.

Reporting a vulnerability: see [SECURITY.md](SECURITY.md).

### What is stored where

Everything lives in `~/Library/Application Support/vTerminal/`: `settings.json` (human-editable,
applied live), `state.json` (workspaces, tabs, layouts), `sessions/` (terminal snapshots — they
contain whatever your terminals showed), `backups/` (unsaved editor text), `grants.json`,
`session-origins.json`, `replace-journal.json`, `logs/` (size-capped), `run/` (sockets) and
`Chromium/`. Nothing leaves the Mac. The usage display reads `~/.claude/projects` and
`~/.codex/sessions` (or `CLAUDE_CONFIG_DIR` / `CODEX_HOME`) — numbers and timestamps only, never
conversation content, and only while the item is visible. Claude Code reports its limits in
percent only to its status line command; Settings › Agents & Notifications › Usage › _Show Claude Code limits
(%)_ (off by default) installs a small hook there that saves just those numbers and then runs
your previous status line command unchanged; turning it off restores your setting exactly.

## Build from source

Requirements: macOS 14+ on Apple silicon, Node.js 24 (`.nvmrc`), Xcode Command Line Tools (for
the native addon), git. Installing dependencies needs the network once, and so does the first
`npm run package` (it downloads the pinned Node.js runtime for the session service and checks
its SHA-256); the app never does.

```sh
git clone https://github.com/eLh0m3r0/vTerminal.git && cd vTerminal
npm ci                 # dependencies, the Electron binary, the native addon
npm run dev            # run from source (own app data: ~/Library/Application Support/vTerminal-dev)
npm run check          # typecheck + lint + unit/integration tests + build + end-to-end tests
npm run package        # dist/mac-arm64/vTerminal.app (release) and an inspectable test build
```

`npm run dev` keeps its own app data and its own session service, so it never touches an
installed copy. How releases are made: [docs/RELEASING.md](docs/RELEASING.md). How to
contribute: [CONTRIBUTING.md](CONTRIBUTING.md).

## Testing and quality

- **Unit and integration tests (Vitest)** — 1,755 tests in 130 files: the split-layout tree
  (including property-based tests with fast-check), the IPC schemas and path-access rules, the
  daemon protocol and snapshot serialisation (random screens round-tripped cell by cell), the
  SFTP client against the system `sftp-server`, git isolation against hostile repositories,
  shell integration on bash 3.2 and 5, theme contrast in all 16 themes, English / Czech key
  parity, and the README's shortcut tables.
- **End-to-end tests (Playwright driving the real Electron app)** — 192 tests in 45 files:
  terminals and TUIs (vim, less, nano, top, man, `git log`), unicode widths, mouse, paste,
  100 MB floods, resize under output, session persistence and recovery, explorer drag and drop
  with real files, SSH and SFTP against a throw-away `sshd` on localhost, agents (fake agent
  processes, never real ones), settings, themes, the zero-network check, and layout sweeps at
  narrow pane sizes.
- **The packaged app** is checked as shipped: `npm run package` verifies the signature, hardened
  runtime, entitlements and Electron fuse wire of each build, and the packaged tests start the
  real binary, run a command through the session service and check that
  `ELECTRON_RUN_AS_NODE=1` and `--inspect` cannot turn the app into a script runner.
- **Isolation**: every test run uses its own temporary app folder, its own session service and
  SSH server, and fails if a process is left behind. `VTERM_E2E_HIDDEN=1` keeps every window
  of a run invisible (no Dock icon, no focus changes), so the suite can run while you work.
- **Honest note on flakiness**: the end-to-end suite runs four app windows in parallel and allows
  **one retry** per test. Over 13 full runs, about one test in 300 failed once — always a pointer-
  or focus-driven one, a different one each time, each passing on its own; retried tests are
  reported as flaky rather than hidden.
- **CI** (GitHub Actions, Apple silicon): typecheck, lint, formatting and the Vitest suites on
  every push. The end-to-end suite is **not** run in CI: tried once on GitHub's macOS runner, 181
  of 192 tests passed, 1 only on retry and 10 failed — the SSH tests (the runner account's login
  shell is bash, the tests expect zsh) and timing-bound ones on its three cores (a 10 000-entry
  folder, a 100 MB flood). It runs locally, in hidden-window mode, before every release.

### Performance

Measured with `npm run perf` on the packaged app on 2026-11-29 (Apple M1 Max, 64 GB, macOS 26.2,
with other work running: load average ≈ 11–20). The budgets are asserted by the test.

<!-- perf:start -->

| Measurement                                                             | Result             | Budget                |
| ----------------------------------------------------------------------- | ------------------ | --------------------- |
| Cold start → first prompt usable, release build (median of 5)           | 563 ms             | ≤ 800 ms              |
| Reattach to 10 running sessions                                         | 400–430 ms         | ≤ 500 ms              |
| Keystroke → echo on screen (median)                                     | 6.3 ms             | ≤ 1 frame in our code |
| First ⇧⌘P (keydown → palette on screen)                                 | 15 ms              | < 100 ms              |
| Memory, 1 workspace with 1 terminal, all processes (physical footprint) | ≈ 230 MB           | ≤ 350 MB              |
| Extra memory per background terminal (steady)                           | 1.8 MB             | ≤ 8 MB                |
| Idle CPU, app / session service                                         | 0.1 % / 0 %        | < 0.5 %               |
| `cat` of 100 MB: ⌃C → output stops / prompt back                        | 8–19 ms / 10–25 ms | ≤ 200 ms              |

<!-- perf:end -->

The first launch of a freshly built or downloaded copy takes longer (≈ 2.3 s measured) while
macOS verifies the new signature once.

## Known limitations

- **Not notarized.** Releases are signed with vTerminal's own (self-signed) certificate, not an
  Apple Developer ID, so Gatekeeper needs the one-time approval described under
  [Download](#download). macOS privacy permissions are tied to the signature, so they may be asked
  for again after an update.
- macOS on Apple silicon only; no Windows, Linux or Intel builds.
- SSH: remote folders do not update live (SFTP has no change notifications; they refresh on
  window focus, after vTerminal's own operations and on Refresh); remote shells get no shell
  integration; remote delete is permanent (always confirmed); SFTP cannot carry extended
  attributes, ACLs or file flags.
- Agent states of the real `claude` and `codex` CLIs were checked live only at their first-run
  dialogs; other states rely on the documented protocol and on heuristics. Codex speaks no
  status protocol, so it is heuristics only.
- Not covered by automated tests: real drags from and to Finder (simulated with real files and
  real DOM drop events), drops on the Dock icon, IME composition, VoiceOver, WebGL glyph
  rendering. htop and tmux are checked by hand only.
- Prompt marks (⌘↑ / ⌘↓) are not part of session snapshots, so after a reattach only later prompts
  are marked. The kitty keyboard protocol is not offered (xterm.js 6 lacks it).
- Not in this version: a `vterm` command-line helper, a per-pane "running for N min" indicator,
  two-way scroll sync between the editor and the Markdown preview.

## Uninstall

1. In vTerminal choose **vTerminal › Quit and End All Sessions** (or `pkill -f vtermd`, which
   also ends its shells).
2. If you turned on _Show Claude Code limits (%)_, turn it off first: that restores your
   previous Claude Code `statusLine`.
3. Delete `/Applications/vTerminal.app`, and if you do not want to keep your data,
   `~/Library/Application Support/vTerminal/` and `~/Library/Preferences/dev.vterminal.app.plist`.
   vTerminal installs nothing else: no login items, launch agents or shell configuration.
4. Optionally revoke its permissions in System Settings › Privacy & Security, or
   `tccutil reset All dev.vterminal.app`.

## How it was built

vTerminal was designed and directed by its author — product decisions, specification, design
review and acceptance — and implemented with Claude Code acting as an AI pair programmer and as a
team of agents working on parallel feature tracks. Independent review rounds (code, UX and a
final QA pass) preceded the release, and their findings were fixed with tests.

## Licence

MIT — Copyright (c) 2026 Václav Mudra. See [LICENSE](LICENSE).
