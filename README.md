# vTerminal

A terminal workspace for macOS, made for one developer who keeps many projects and AI coding
agents (Claude Code, Codex, …) running side by side. Terminals, files, previews and diffs share
one split layout per tab; every terminal lives in a small background service, so sessions keep
running when the window closes or the app crashes. vTerminal makes **no network connections of
its own** — no telemetry, no updates, no fonts or icons from the internet.

![vTerminal — terminal, editor and explorer in one window (Czech UI shown)](docs/screenshots/polish/workbench-dark-cs.png)

![vTerminal — terminal, editor and explorer in one window (Czech UI shown)](docs/screenshots/polish/workbench-light-cs.png)

[Česky](README.cs.md) · macOS 14+ on Apple silicon · Electron 45 · version 0.1.0

## The window

```
┌──────────────┬───────────────────────────────────────────┬──────────────┐
│ WORKSPACES   │ TAB BAR (tabs of the active workspace)    │ EXPLORER     │
│  └ tabs      ├───────────────────────────────────────────┤ (file tree)  │
│              │ PANES — a split layout of terminals,      │              │
│ action bar   │ editors, previews, diffs, search          │              │
├──────────────┴───────────────────────────────────────────┴──────────────┤
│ STATUS BAR: branch · working folder · agents · cursor · encoding         │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Left sidebar** — workspaces (a folder on this Mac or on an SSH host) with their tabs, each
  a block of its own, compactly grouped: one line per workspace — avatar and the full-width
  name — with only the signals that need attention trailing it (SSH connection state, agent
  state). The git branch stays in the status bar and the explorer header; Settings › Appearance
  › "Show git branch in the workspace list" brings a compact branch and dirty mark back. Drag a folder from Finder
  onto it to add a workspace; drag tabs to reorder them or move them to another workspace. Below
  the workspaces, **Terminals** holds terminals without a workspace: **New Terminal** (⇧⌘T, also
  in the File menu and the empty window) opens a shell at once — in your home folder, the active
  workspace's folder or a folder of your choice (Settings › Terminal). Its explorer offers "Open
  This Folder as a Workspace", which moves the terminal into that new workspace. The sidebar
  collapses to an icon rail (⌘B).
- **Panes** — every tab is a split layout: split right ⌘D, down ⇧⌘D, drag a pane or item onto
  another pane's centre (stack) or edge (split). A pane holds a stack of items with tabs of its
  own. Files open next to the terminal when there is room, otherwise in the active pane; ⌘D
  without room for two panes of 320 px says so and offers "Split Anyway". When panes no longer
  fit, the pane area scrolls: the active pane is always kept in view, and shadows with arrow
  buttons mark the edges that hide panes. Split Right, Split Down and (with two or more panes)
  Zoom sit at the end of the tab bar. A pane alone in its tab has no header — the tab names it,
  and its own controls (a Markdown file's view switch, an agent's badge, the "…" menu) sit in
  the tab bar too; in a split each pane gets a slim header to identify, drag and close it
  (Settings › Appearance › Pane headers: Automatic, Always, Always compact).
- **Right sidebar** — the file explorer of the workspace (⌥⌘B to show or hide, ⇧⌘E to focus).
- **Look** — the two side panels are a quiet step darker (in light themes greyer) than the work
  area in the middle, in every theme; every pane sits in a quiet frame (the focused one in the
  accent colour) with a small gap around it; tabs are separated, the active one opens into its content;
  rows are roomy at a 13 px body size. The design rules are in [docs/DESIGN.md](docs/DESIGN.md).
- **Action bar** — at the foot of the workspaces sidebar: Settings, Command Palette, Go to File,
  Find in Workspace and a light/dark switch, each with its shortcut in the tooltip (in a narrow
  sidebar the last ones move under "…"; Settings › Appearance › Layout hides the bar). The tab
  bar has `+` for a new tab and, when the tabs no longer fit, **All tabs** lists them.

## Features

- **Terminals** — xterm.js with WebGL while visible, truecolor, mouse, bracketed paste, OSC 8
  links, OSC 52 clipboard writes (asked first by default; reading is never allowed), find (⌘F),
  ⌘-click on URLs and on `path:line:col`, jump between prompts (⌘↑ / ⌘↓), restart on exit (↩).
  Shell integration for zsh, bash and fish is injected without touching your dotfiles (OSC 7
  working folder, OSC 133 prompt marks); it can be switched off.
- **Explorer** — lazy, virtualised tree (10 000 entries in a folder stay smooth), live updates
  from one FSEvents watcher per workspace, symlinks (badges, cycles, broken links), git colours,
  multi-select, type-ahead, filter, new / rename / duplicate / Move to Trash, cut / copy / paste
  (also with Finder), drag and drop inside the tree, from and to Finder, into terminals (inserts
  shell-escaped paths) and into panes; conflicts ask Replace / Keep Both / Skip; long copies show
  progress and can be cancelled; ⌘Z undoes the last move, rename, creation, Trash or Replace.
- **Editor** — CodeMirror 6 with lazily loaded languages, search and replace, go to line,
  multi-cursor, folding, word wrap. Saving is atomic and keeps mode, group, extended attributes
  and file flags (`hidden`, `nodump`); symlinks are written through, hard-linked files in place;
  read-only and immutable (`chflags uchg`) files are refused with a clear message. UTF-8 (with or
  without BOM) and UTF-16 and line endings are preserved. Unsaved text survives quitting (hot
  exit). External changes reload clean buffers silently and offer Reload / Keep / Compare for
  dirty ones.
- **Markdown** — a Markdown file is one item with three views, switched in place in its pane
  header (or, alone in its tab, at the end of the tab bar): Source, Preview, Side by Side (⇧⌘V toggles Source ⇄ Preview, ⌥⌘V Side by Side). GitHub
  flavour, sanitised, local images, highlighted code, rendered live while you type; saving,
  find, the unsaved dot and hot exit work the same in every view. Settings › Editor › Open
  Markdown files as (default Source); each file keeps the view it was last shown in; the
  explorer offers "Open Preview". **Previews** of images (fit, 100 %, zoom) and PDFs
  (virtualised).
- **Diff** against `HEAD`, side by side or unified. **Search** in the workspace (⇧⌘F, ripgrep,
  streaming, case / word / regex / include / exclude), **quick open** (⌘P: files, recent files,
  tabs, workspaces, `:line`), **command palette** (⇧⌘P: every command with its shortcut).
- **Settings** (⌘, or the gear) open as a sheet over the window — not a tab — and apply live;
  Esc closes them. `settings.json` can also be edited by hand (command "Open settings.json");
  invalid values fall back to defaults with a notice.
- **Interface size** — body text 13 px by default in roomy rows (status bar 13 px, nothing under
  12 px at any size), secondary text at least 4.5 : 1 contrast in all 16 themes. Settings › Appearance › Interface
  size (Small / Default / Large or exact px) or View › Zoom In / Zoom Out / Actual Interface Size
  (⌃⌘= / ⌃⌘- / ⌃⌘0) scale text, icons and controls together; ⌘= / ⌘- / ⌘0 change only the
  terminal text.
- **Usage (Claude Code, Codex)** — the status bar shows, per tool, the 5-hour and weekly limit
  percentages (`Claude 5h 42% · week 18%`, warning colour from 80 %, stronger from 95 %); click
  for details (every limit window with a bar, reset time and "as of", including model-specific
  windows when Claude Code reports them, then tokens: input / output / cache, per model, today,
  last 7 days). Codex's percentages come from its session files (`~/.codex/sessions`), Claude
  Code's tokens are estimated from `~/.claude/projects` (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are
  honoured). Only numbers and timestamps are read, never conversations, and nothing is sent
  anywhere; files are read only while the item is visible. Settings › Agents › Usage switches it
  off, per tool, or chooses percentages / tokens / hidden per tool.
- **Claude Code limits (%), opt-in** — Claude Code reports its limits only to its `statusLine`
  command, so they need a bridge. Settings › Agents › Usage › *Show Claude Code limits (%)*
  (off by default) changes exactly one thing in `<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json`:
  the `statusLine` key becomes `{ "type": "command", "command": "'…/vTerminal/usage/claude-status-hook.sh'" }`
  (other fields of an existing object such as `padding` are kept; a backup
  `settings.json.vterminal-<time>.bak` is written next to it first, the write is atomic, other keys
  and the indentation stay, and a file that is not valid JSON is never touched). The small `sh`
  hook saves only the `rate_limits` object (percentages and reset times) and a capture time to
  `~/Library/Application Support/vTerminal/usage/claude-limits.json` (mode 0600) and then runs
  your previous status line command unchanged with the same input, so an existing status line or
  another app's hook keeps working. Turning it off puts the previous `statusLine` back exactly
  (or removes the key if there was none); if you changed `statusLine` yourself in the meantime
  vTerminal leaves it alone and says so. Without it the status bar shows Claude Code's token
  estimate and the popover offers *Show limits in %…*. Still zero network; no conversation
  content, folders, paths or costs are stored.

## Keyboard shortcuts

Every command can be rebound in Settings › Keyboard Shortcuts (conflicts are shown) and run from
the command palette. Default shortcuts:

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

## Settings and themes

16 built-in themes (vTerminal Dark/Light, Catppuccin Mocha/Latte, Tokyo Night, Dracula, Nord,
Gruvbox Dark/Light, Solarized Dark/Light, One Dark, Rosé Pine/Dawn, GitHub Dark/Light), "follow
system" with a light and a dark choice, custom themes (duplicate and edit every token with live
preview, import/export JSON, import Ghostty themes and iTerm2 `.itermcolors`), accent colour, UI
and terminal fonts, density, vibrancy and opacity, tab bar position, sidebar sides, pane header
style, inactive pane dimming, scrollbars, minimum terminal contrast. Language: System, English or
Čeština, switched live (menus and notifications too).

## SSH workspaces

A workspace can be a folder on an SSH host (⇧⌘O). vTerminal runs the **system `ssh`** with your
`~/.ssh/config` (including `Include`, ProxyJump, agents such as 1Password, certificates,
known_hosts), so everything OpenSSH supports keeps working. Authentication: the first terminal
starts a ControlMaster connection; password, passphrase and host-key questions appear in that
terminal, where you answer them. vTerminal never sees or stores passwords or keys and never
accepts a host key itself. Files (explorer, editor, previews, search, quick open, git badges) go
over the same connection with vTerminal's own SFTP client (`ssh -s sftp`); git and ripgrep run on
the host when they are installed there, otherwise `grep`/`find` are used and the UI says so.

Limitations: remote folders do not update live (SFTP has no change notifications; they refresh on
window focus, after vTerminal's own operations and on Refresh); remote shells get no shell
integration, so following the working folder and prompt marks are local only; delete is
permanent (always confirmed); uploads always copy, they never move; SFTP cannot carry extended
attributes, ACLs or file flags. Optional: keep remote shells alive in remote `tmux`.

## Sessions: what survives what

Every terminal runs in **vtermd**, a small background service (on the official Node.js runtime the
app ships for it, socket `0600` in a `0700` folder, peer uid checked). It keeps a headless copy of each terminal, so
reattaching shows the exact screen and scrollback.

| Event | What happens |
|---|---|
| Quit (default "keep sessions running") | Processes keep running; the next start reattaches every terminal ("still running — reattached"). "Ask" and "End all sessions" are settings; ⌥⌘Q quits and ends them. |
| App or window crash | The service is unaffected; the app reattaches when it starts again. |
| Layout lost (crash before saving, unreadable `state.json`) | Sessions are never ended behind your back: they appear in a **Recovered sessions** workspace (terminals only, no folder; SSH ones in one per host, still on that host). |
| Reboot / logout | Processes end. Snapshots (written after output, on shutdown and on idle exit) bring every terminal back in its last folder with its scrollback above a "session restored" divider. |
| Closing a tab or pane | Always ends its sessions (asks first while a program other than the shell runs). |

Unsaved editor text is kept the same way (hot exit). The service quits by itself 30 s after its
last session and client are gone.

## Agent awareness

vTerminal recognises agent sessions (Claude Code, Codex, Gemini, aider, opencode — the list is a
setting) and shows **working / waiting for input / done** on the pane, the tab, the sidebar and
the Dock badge (number waiting). ⌥⌘A jumps to the next session that waits; the attention list in
the status bar shows waiting and recently finished ones. A macOS notification is sent when a
session you are not looking at starts waiting or finishes, or a long command ends; clicking it
focuses that pane.

How: first what the program says in-band — Claude Code's Program Status Protocol (OSC 7501, which
vTerminal answers so Claude Code reports its state), OSC 9 / 777 / 99 notifications and the bell —
then heuristics from the foreground process name and output activity ("waiting" after a quiet
period). On SSH only the in-band signals count (the remote foreground program is unknown).
Limits: Codex speaks no status protocol (heuristics only); the real CLIs were observed only at
their first-run dialogs, so other states of theirs rely on the documented protocol and on
heuristics.

## Privacy

- **Zero network.** vTerminal makes no requests and opens no connections of its own: no
  telemetry, crash reports, update checks, remote fonts, CDNs or spell-check downloads. How it is
  enforced: Chromium's background networking, component updates and similar services are switched
  off; every renderer request that is not the app's own protocol is cancelled; a strict CSP; no
  remote content, `webview`, navigation or `window.open`; all permission requests are denied. How
  it is tested: an end-to-end test drives a full session (terminals, splits, settings, palette,
  find) with Chromium's network log on and with `lsof` on every app process and the daemon, and
  requires the log to contain nothing but a control probe and the sockets to be nothing but the
  test driver's loopback port.
- Your shells, `ssh`, `git` and the programs you run in terminals of course use the network as
  they always do — that is your doing, not the app's.
- **What is stored where** — everything in `~/Library/Application Support/vTerminal/`:
  `settings.json` (your settings, human-editable), `state.json` (workspaces, tabs, layouts, window
  and sidebar sizes, explorer folders, recent files), `sessions/` (terminal snapshots: screen and
  scrollback of each terminal, so they contain whatever your terminals showed), `backups/` (unsaved
  editor text), `grants.json` (files outside workspaces you opened deliberately), `session-origins.json`
  (host and folder of each SSH session), `replace-journal.json` (SFTP replaces in progress),
  `logs/` (size-capped local logs), `run/` (sockets), `Chromium/` (browser engine data). Nothing
  leaves the Mac.

## Security model (brief)

- **Renderer**: sandboxed, context isolation, no Node, strict CSP, narrow validated IPC (every
  argument schema-checked, sender checked). Markdown and HTML previews are sanitised and cannot run
  scripts or load remote resources.
- **Path access**: every file operation main performs for the window must be one you asked for —
  inside the workspace's folder (changes also only through its real path, never through a symlink
  pointing out of it), or a file that reached main through a trusted channel (a Finder drop, the
  Finder clipboard, a ⌘-clicked terminal path main confirmed). Text that programs print, markdown
  of a repository or remote listings can never steer it elsewhere. Opening your home folder or a
  whole disk as a workspace is allowed but asks once, saying what it means.
- **Clipboard**: programs may write to it (OSC 52) only from the focused terminal, after asking by
  default; reading is never possible. Pastes are stripped of control characters and multi-line
  pastes are confirmed.
- **Electron fuses**: the release build has the Node inspector fuse off and runs with the hardened
  runtime and two entitlements (JIT, unsigned libraries for the ad-hoc-signed native modules);
  `NODE_OPTIONS` is off. `runAsNode` is off too: the session service runs on its own bundled
  Node.js (official build, version and SHA-256 pinned, signed with the hardened runtime), so
  `ELECTRON_RUN_AS_NODE=1 vTerminal -e …` starts the app and never runs a script. The session
  service itself starts with a minimal environment (no `NODE_*`, `OPENSSL_*`, `SSL_CERT_*`, …)
  and without an OpenSSL configuration; your shells still get your full environment. The app
  refuses to start with switches that disable Chromium's sandbox or start its helper processes
  through another program.
- **Git calls** made by the app (branch, status, the HEAD version of a file) never run programs
  chosen by a repository: no fsmonitor, hooks, repository filter drivers, submodule recursion, no
  fetching of missing objects and no network transport, and none of the `GIT_*` variables the
  app was started with.
- **What this does not protect against: other programs running as you.** Like any terminal,
  vTerminal runs whatever its shells are told to run, and every program running under your user
  account can tell it to: by editing `~/.zshrc`, vTerminal's `settings.json` or `state.json`, or
  by asking the session service (its socket only accepts processes of your user, but all of
  them) to start a program. macOS attributes such a program to vTerminal. **Privacy permissions
  you grant vTerminal (Files and Folders, Full Disk Access, …) are therefore effectively
  available to every process running as your user** — exactly as with Terminal, iTerm2 and other
  terminal apps. Do not grant vTerminal Full Disk Access unless you need it; grant individual
  folders instead when macOS asks.

## Build, test, package, install

Requirements: macOS 14+ on Apple silicon, Node.js 24, Xcode Command Line Tools (for the two native
modules), git. Installing dependencies needs the network once (npm, the Electron binary), and so
does the first `npm run package` (the pinned Node.js for the session service, checked against its
SHA-256 and cached); the app never does.

```sh
git clone <this repository> vterminal && cd vterminal
npm ci                 # dependencies, Electron binary, native module (vtnative)
npm run dev            # run from source (own app data: ~/Library/Application Support/vTerminal-dev)
npm run check          # typecheck + lint + unit/integration tests + build + end-to-end tests
npm run package        # dist/mac-arm64/vTerminal.app (release) and an inspectable test build
npm run smoke          # tests both packaged builds
npm run perf           # performance budgets on the packaged builds (see below)
ditto dist/mac-arm64/vTerminal.app /Applications/vTerminal.app   # install
```

`npm run build`, `dev` and `test` rebuild the native module by themselves when its sources
changed. `npm run dev` keeps its own app data folder and its own session service, so running from
source never touches (or adopts the session service of) the installed app; `VTERM_HOME=<folder>`
chooses the app data folder explicitly. Tests never touch your real data: every run uses a
temporary app folder, its own session service and its own SSH server on localhost, and checks that
no process is left behind.

## Uninstall

1. End the session service and its terminals: in vTerminal choose **vTerminal › Quit and End All
   Sessions**. (With sessions kept running, the service `vtermd` stays in the background after
   you quit — that is how terminals survive; it ends by itself 30 s after its last session and
   client are gone. To end it without the app: `pkill -f vtermd`, which also ends its shells.)
2. Delete the app: `/Applications/vTerminal.app`.
3. Delete its data, if you do not want to keep it: `~/Library/Application Support/vTerminal/`
   (settings, workspaces, terminal snapshots, unsaved editor text, logs, sockets, browser-engine
   data — see Privacy above) and `~/Library/Preferences/dev.vterminal.app.plist` (window
   preferences macOS keeps for every app). vTerminal installs nothing else: no login items,
   launch agents, helpers, shell configuration or files elsewhere.
4. If you turned on *Show Claude Code limits (%)*, turn it off first (Settings › Agents › Usage):
   that restores your previous Claude Code `statusLine` exactly. Otherwise
   `~/.claude/settings.json` keeps pointing at the hook file in step 3 (which then no longer
   exists; Claude Code merely shows an empty status line) and you can put your previous command
   back by hand from the `settings.json.vterminal-*.bak` backup.
5. Optionally revoke what you granted it in **System Settings › Privacy & Security** (Files and
   Folders, Full Disk Access, Notifications), or `tccutil reset All dev.vterminal.app`.

## Performance

Measured with `npm run perf` on the packaged app (Apple M1 Max, 64 GB, macOS 26.2); budgets from the
specification are asserted by the test.

<!-- perf:start -->
Measured 2026-11-29 (load average ≈ 11–20 from other work on the machine; quiet-machine numbers
are typically lower):

| Measurement | Result | Budget |
|---|---|---|
| Cold start → first prompt usable, release build (median of 5, new app data and session service each time) | 563 ms | ≤ 800 ms |
| The same, inspectable test build | 552 ms | ≤ 800 ms |
| First launch of a freshly built or re-signed copy (once: macOS verifies the new signature) | ≈ 2.3 s | reported |
| Window shown → visible terminal reattached | 37 ms | — |
| Reattach to 10 running sessions | 400–430 ms | ≤ 500 ms |
| Keystroke → echo on screen (median) | 6.3 ms | ≤ 1 frame in our code |
| First ⇧⌘P (keydown → palette on screen) | 15 ms | < 100 ms |
| Memory (physical footprint, as Activity Monitor's Memory column), 1 workspace with 1 terminal, all processes | ≈ 230 MB | ≤ 350 MB |
| Extra memory per background terminal (steady) | 1.8 MB | ≤ 8 MB |
| Idle CPU, app / session service | 0.1 % / 0 % | < 0.5 % |
| `cat` of 100 MB: ⌃C → output stops / prompt back | 8–19 ms / 10–25 ms | ≤ 200 ms |
| Initial renderer JavaScript (before lazy chunks) | 436 KiB | test budget 480 KiB |
<!-- perf:end -->

## Known limitations

- Not automated (cannot be driven by the test harness): real drags from and to Finder (simulated
  with real files and real DOM drop events), drops on the Dock icon, native traffic lights,
  notification permission (macOS asks once; vTerminal cannot tell whether you declined), IME
  composition, VoiceOver, WebGL glyph rendering (the DOM renderer is what the tests read).
- Agent states of the real `claude` and `codex` CLIs were captured only at their first-run
  dialogs; other states rely on the documented protocol and on heuristics. Codex: heuristics only.
- Shell integration: on macOS's bash 3.2 a command line that is only a subshell (`( … )`) gets no
  prompt marks (bash runs no DEBUG trap for it), and a `bind -x` key binding counts as the start
  of a command (bash 3.2 does not say that a binding runs); a `PROMPT_COMMAND` exported by your
  bash login files stays in that shell (it is not passed on to programs started in it, as it
  would carry vTerminal's hooks); after `exec zsh` or `exec bash` in a terminal the new shell has
  no integration (no prompt marks, the folder is found without it) — open a new tab instead;
  remote shells get no integration.
- Prompt marks (⌘↑ / ⌘↓) are not part of session snapshots: after a reattach — and when a new
  terminal's first prompt was printed before the window attached to it — only later prompts are
  marked. Scrollback depth in the window can be shorter than the service's after many resizes
  during heavy output (the screen itself matches).
- Automated terminal compatibility checks cover vim, less, nano (macOS ships UW PICO), top, man and
  `git log`; htop and tmux are not covered. The kitty keyboard protocol is not offered (xterm.js 6
  lacks it).
- macOS privacy permissions (Files and Folders, …) are tied to the signature: an ad-hoc signed
  build gets a new identity with every build, so macOS asks again after reinstalling.
- The first launch of a freshly built or installed copy is slower (macOS verifies the new
  signature once); see Performance.
- Chromium's GPU process returns the memory of released WebGL contexts only slowly.
- SSH: see the limitations above; with password-only hosts and sshd's `MaxSessions` exhausted,
  file access over the shared connection is unavailable until sessions are freed. SSH sessions
  started by vTerminal 0.1 builds before this release cannot be restarted from "Recovered
  sessions" (their host was not recorded).
- A local Replace interrupted by a crash or power loss leaves the original in the Trash.
- Not in this version (deliberately deferred): the `vterm` command-line helper, a per-pane "running
  for N min" indicator, two-way scroll sync between editor and Markdown preview (it is one way,
  editor → preview).

## License

MIT — see [LICENSE](LICENSE).
