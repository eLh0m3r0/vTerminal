# vTerminal — product requirements

vTerminal is a single-user macOS terminal workspace for a developer who runs many projects and
AI coding agents (Claude Code, Codex) side by side. It is a clean-room implementation: no code,
assets or strings are taken from any other product.

This document states what the app must do and the budgets it must meet; version 0.1 meets it,
and items that are deliberately left for later are marked **deferred**. How it is built is in
[ARCHITECTURE.md](ARCHITECTURE.md), how it looks in [DESIGN.md](DESIGN.md). When a requirement
changes, this file changes in the same commit as the code.

## 1. Goals, in priority order

1. **Trustworthy** — zero telemetry; no network traffic of its own except the update check
   (§9a), which can be turned off. Verifiable.
2. **Fast and light** — instant start, no idle CPU, no input lag, bounded memory.
3. **Excellent UX** — keyboard-first, predictable, polished, nothing half-working.
4. **Persistent** — terminal sessions survive UI close/crash; layout and scrollback survive reboot.
5. **Splits of anything** — terminals, files, previews and diffs share one split layout.
6. **Small scope, done precisely** — depth over breadth. No feature ships half-finished.

Non-goals: Windows/Linux, mobile, cloud sync, accounts, plugins, built-in AI/LLM calls,
multi-user, collaboration.

## 2. Technology decisions

| Topic     | Decision                                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Platform  | macOS only, arm64, macOS 14+                                                                                                               |
| Shell     | Electron (45), `electron-vite`, TypeScript `strict` everywhere                                                                             |
| UI        | React + Zustand, hand-written CSS with design tokens (CSS variables). No UI kit, no Tailwind                                               |
| Terminal  | `@xterm/xterm` + WebGL renderer for visible terminals only; `node-pty`                                                                     |
| Editor    | CodeMirror 6 (never Monaco), languages lazy-loaded                                                                                         |
| Sessions  | Own detached PTY daemon (`vtermd`), see §5                                                                                                 |
| SSH       | System OpenSSH binaries only (`ssh`), own SFTP v3 client over `ssh -s sftp` stdio. No `ssh2` library, the app never sees passwords or keys |
| Search    | Bundled ripgrep (`@vscode/ripgrep`)                                                                                                        |
| Git       | System `git` CLI, read-only usage (status, show, diff)                                                                                     |
| Languages | English + Czech, 100 % key parity, enforced by a test                                                                                      |
| Tests     | Vitest (unit/integration) + Playwright `_electron` (E2E)                                                                                   |
| Packaging | `electron-builder` dir target, ad-hoc signed with the hardened runtime, shipped as a zipped `.app`                                         |

## 3. Window layout

```
┌──────────────┬───────────────────────────────────────────┬──────────────┐
│ LEFT SIDEBAR │ TAB BAR (tabs of the active workspace)    │ RIGHT SIDEBAR│
│ workspaces   ├───────────────────────────────────────────┤ file explorer│
│  └ tabs      │ PANE AREA — split tree of panes           │ (tree)       │
│              │  terminal │ file editor                   │              │
│              │  ─────────┼──────────────                 │              │
│              │  terminal │ markdown preview              │              │
├──────────────┴───────────────────────────────────────────┴──────────────┤
│ STATUS BAR (optional): branch · cwd · agent state · cursor pos · encoding│
└─────────────────────────────────────────────────────────────────────────┘
```

- Both sidebars are resizable (drag), collapsible (shortcut + button), widths persisted.
  The left sidebar collapses to an icon rail, the right one hides completely.
- Hidden-inset macOS title bar; the tab bar is the drag region; traffic lights never overlap content.
- Minimum window size keeps the pane area usable; sidebars auto-collapse below a width threshold.

### 3.1 Data model

- **Workspace** — `{id, name, color, icon?, kind: 'local' | 'ssh' | 'sessions' | 'terminals', root?, sshHost?, tabs[], activeTabId}`.
  A `local` or `ssh` workspace is bound to a root folder (local path, or remote path on an SSH
  host). `sessions` and `terminals` workspaces are root-less (no root, search or quick-open
  list; their explorer shows the active terminal's folder, §3.4 "Terminal-only workspaces"),
  hold terminals only and disappear with their last tab. A `sessions` workspace ("Recovered sessions", §5) is created by the app only — one for
  this Mac and one per SSH host. The one `terminals` workspace is the built-in group of loose
  terminals (File › New Terminal, ⇧⌘T): shown as "Terminals" below the project workspaces, always
  last in the list; new terminals start in the home folder, the active workspace's folder or a
  custom folder (setting). Its explorer shows the shell's folder and offers "Open This Folder as
  a Workspace", which creates (or focuses) the workspace of the shell's folder and moves the tab
  there. With any workspace listed one of them is always active.
- Opening `/`, the data volume, the home folder, a folder that contains it or any top-level
  folder as a workspace (remotely: `/`) is allowed only after a one-time confirmation that says
  what such a root covers; the app never creates one by itself.
- **Tab** — `{id, title?, layout, activePaneId}`. One tab = one split layout.
- **Layout** — n-ary split tree: `Split{direction: 'row'|'column', children[], sizes[]}` | `Pane`.
  Same-direction nested splits are always flattened. Sizes are fractions summing to 1.
- **Pane** — `{id, items[], activeItemId}`. A pane holds a stack of items. A pane alone in its
  tab with one item has no header (the tab names it, its controls sit in the tab bar); in a
  split, with several items or when zoomed it has a slim header with its title or item tabs.
- **Item** — `terminal` | `editor` | `preview` (image/pdf) | `diff` | `search`. A Markdown file
  is an `editor` item with a `view` (`source` | `preview` | `split`) switched in place. Settings
  are not an item: they open as an app-level sheet (§3.5).

All layout mutations are pure functions on the tree (split, close, move, resize, flatten,
focus-neighbour) with exhaustive unit tests, including property-style tests for invariants
(no empty splits, no single-child splits, sizes sum to 1, ids unique).

### 3.2 Left sidebar

- Workspace list; each workspace expands to show its tabs. Active workspace's tabs are also in the top tab bar.
- Per workspace, one line: colour tile, the name at full width (tooltip: the full path) and only
  the marks that need attention — SSH connection state and the aggregated agent state. The git
  branch lives in the status bar and the explorer header; a setting adds a compact branch and
  dirty mark to the row. Idle tabs show no mark.
  Below the workspaces, the "Terminals" group (§3.1) with its own header and a New Terminal button
  (just the button while it is empty).
- Per tab: title (user-renamed, else from its first terminal: the cwd folder name while the shell
  is in front, "process — folder" while a program runs, the program's own title when it sets one,
  "Agent — folder · state" for agents; else from its first item; tabs of one workspace whose
  titles would be equal are numbered "folder · 2", "folder · 3"), status dot
  (agent working / waiting for input / done / bell / idle), unread-output indicator.
- Add workspace (pick folder, or pick SSH host + remote path), rename, recolour, reorder by drag,
  close (with confirmation when sessions are running), "Reveal in Finder".
- Drag a folder from Finder onto the sidebar to create a workspace.
- Tabs: reorder by drag, move between workspaces by drag, rename (double-click / F2), close, duplicate.

### 3.3 Pane area

- Split right `⌘D`, split down `⇧⌘D`, close item `⌘W`, close pane, zoom/unzoom pane `⇧⌘↩`.
  A split needs both halves to keep `workbench.minSplitWidth` (320 px; 140 px high for ⇧⌘D);
  without that room a notice says so and offers "Split Anyway".
- Panes never shrink below 280 × 140 px; past that the pane area scrolls, the active pane is
  always scrolled fully into view (new pane, focus moves, opening items, window resize) and
  hidden edges show a shadow and an arrow button.
- Focus neighbour `⌥⌘←↑→↓`; resize by dragging dividers (double-click divider = equalise);
  keyboard resize `⌃⌘←↑→↓`.
- Drag a pane header / item tab onto another pane: centre = move into stack; edges = split there.
  Clear drop-zone overlay while dragging. Same for files dragged from the explorer.
- Opening a file from the explorer: single click = preview item (italic title, replaced by the next
  preview), double click or edit = pinned. Target: the most recently focused non-terminal pane in the
  tab; if none exists, split the active pane to the right. `⌥`-click = open to the side.
- Closing the last item of a pane removes the pane; closing the last pane of a tab closes the tab;
  a workspace may have zero tabs (empty state with clear actions).
- Focused pane has a subtle but unmistakable focus indicator.

### 3.4 Right sidebar — file explorer

- Tree rooted at the workspace root. Lazy directory loading, virtualised rendering (10k+ entries
  in one folder must stay smooth), expansion state persisted per workspace.
- Live updates through one recursive FSEvents watcher per local workspace root (debounced; only
  expanded directories are re-read). No polling.
- **Symlinks**: shown with a link badge and target tooltip; directory symlinks expand like folders;
  cycles are detected (realpath chain) and shown as a non-expandable entry; broken links are shown
  dimmed with a "broken link" tooltip. Symlinks pointing outside the root work.
- File operations: new file, new folder, rename (`↩`/F2 inline), duplicate, move to Trash (`⌘⌫`,
  never permanent delete locally), cut/copy/paste, copy path, copy relative path, reveal in Finder,
  open with default app, "open terminal here".
- Multi-select (`⌘`-click, `⇧`-click, `⇧↑↓`), full keyboard navigation, type-ahead.
- **Drag and drop** (must be flawless — this is a key reason the app exists):
  - inside the tree: move (hold `⌥` = copy); folders auto-expand on hover; invalid targets
    (into itself/descendant) are rejected visibly;
  - from Finder / other apps into any folder or the root: copy (`⌘` moves, as in Finder);
    into a remote (SSH) tree it is always an upload that copies — `⌘` makes no difference;
  - out of the tree to Finder / other apps (native file drag);
  - from the tree into a terminal: inserts shell-escaped path(s);
  - from the tree into the pane area: opens the file with drop zones;
  - from Finder into a terminal: inserts shell-escaped path(s).
  - Name conflicts: dialog with Replace / Keep both / Skip (+ "apply to all").
  - A move never loses or hides anything: until the item is complete in its new place it stays in the
    old one, also when vTerminal ends in the middle; what was changed there meanwhile is kept.
  - Reload Window, quitting and Restart to Update ask first while transfers are running.
  - Long copies show progress and are cancellable; errors are reported per item, never silently.
- Undo (`⌘Z` when the explorer is focused) for the last move / rename / create / move to Trash
  (Trash undo needs the item's place in the Trash, reported by `NSFileManager` through vtnative).
- Toggles: hidden files, git-ignored files (dimmed vs hidden), follow active terminal's cwd
  (reveal + highlight; local workspaces only — remote shells report no cwd, see §7), filter box.
- **Sort** (button in the header, setting `explorer.sort`; owner request 2026-12-22): name, type,
  date modified, date added. By name and type folders come first. By a date it works like Finder:
  folders and files together, newest first, the top level under headers Today, Yesterday,
  Previous 7 Days, Previous 30 Days, then the months of this year, then years (local calendar
  days; future dates count as Today, unknown ones as No Date, last); opened folders are sorted
  the same way without headers. Headers are not selectable, the keyboard passes them, a drop on
  one goes to the root; they move on at midnight. Date added is when the item came into its
  folder (Finder's Date Added), so an old file just moved in is on top; a volume without it falls
  back to the creation, then the modification date. SSH hosts have no such date: they sort by
  date modified and the menu does not offer Date Added.
- Git decorations (local and, best effort, remote): modified / added / untracked / deleted /
  conflicted / ignored colours and letter badges, propagated to parent folders.
- For SSH workspaces the same tree works over SFTP (§7). Unsupported actions are hidden, not disabled-and-confusing.
- **Terminal-only workspaces** (loose terminals, recovered sessions of this Mac; owner feedback
  2026-12-05): the explorer is rooted at the folder of the active terminal (the active pane's,
  else the tab's first) while it is shown, with the usual tree, file actions and git badge. It
  stays put while the shell is at or below that folder (Follow Terminal Folder reveals the cwd)
  and re-roots only when the shell leaves it (another tab, `cd ..`), so it never jumps on every
  `cd`. Security: that folder becomes the workspace's file-access folder in main only after main
  confirmed, by identity (realpath), that it is the kernel-reported cwd of the session's running
  process (vtnative `processCwd`) — an OSC 7 report is terminal content and never enough; it is
  kept in memory only and dropped whenever a request is refused. Over-broad folders (as for
  workspace roots: the disk, home, above home, top-level) show a note and are browsed only after
  the user's "Show Its Files" (remembered for the run). Files opened from it open in the
  workspace with a folder used last (as terminal path links do), each granted by main first.
  Empty states say why there is no tree: folder not known yet, terminal ended, folder gone, not
  confirmed (Try Again). SSH sessions report no folder (no remote shell integration), so their
  explorer says so and offers Connect to SSH Host….
- "Reveal Terminal Folder in Explorer" opens the explorer and reveals the active terminal's folder;
  in a terminal-only workspace it roots the explorer there (above); in a workspace with a folder,
  a cwd outside the root gets an info toast naming it, with "Open as Workspace" for local
  workspaces — never silently nothing.

### 3.5 Items

**Terminal** — see §4.

**Editor** — CodeMirror 6: syntax highlighting (lazy language packs), search/replace (`⌘F`),
go to line (`⌃G`), multi-cursor, word-wrap toggle, indent detection, bracket matching, line numbers,
fold gutter. `⌘S` saves atomically (temp file + rename; mode, group, extended attributes and the
user file flags `hidden`/`nodump` preserved; symlinks are written through, not replaced; files
that a replacement would not keep identical — hard links, other owner — are written in place;
read-only and immutable/append-only files are refused with a clear message). Dirty dot in title. Encoding: UTF-8 with/without BOM and UTF-16 detected and
preserved; line endings preserved. External change: clean buffer reloads silently keeping
scroll/cursor; dirty buffer shows a banner (Reload / Keep mine / Compare). Deleted-on-disk is shown.
Every save first compares the disk with what the edits are based on and asks (Overwrite / Compare /
Cancel) when another program changed the file, whether or not a change event arrived.
Binary files show a placeholder with "Open with default app". Files > 10 MB open read-only after a
confirmation; > 100 MB are refused with an explanation. Closing a dirty item asks Save / Don't save /
Cancel. Unsaved buffers survive app restart (hot exit); when their workspace no longer exists, a
sticky notice says so and they come back in the first workspace whose folder has the file.

**Markdown** — views of the file's editor item, switched in place in its pane header (Source /
Preview / Side by Side; ⇧⌘V Source ⇄ Preview, ⌥⌘V Side by Side; setting "Open Markdown files
as", default Source; the view is remembered per file; explorer "Open Preview"). GFM, sanitised
HTML, local images, syntax-highlighted code, live update from the buffer; the text editor stays
mounted in every view, so saving, find, the unsaved state, banners and hot exit are identical;
switching keeps the position by source line; in side by side the preview follows the editor (two-way scroll sync is **deferred**).
**Preview** — images (png, jpg, gif, webp, avif, svg, ico;
fit / 100 % / zoom, checkerboard background, dimensions shown); PDF (lazy-loaded viewer, page
navigation, zoom). External links open in the default browser only on explicit click.

**Diff** — working tree vs `HEAD` for a file (side-by-side or unified toggle), opened from the
explorer context menu or a git badge.

**Search** — `⇧⌘F` full-text search in the workspace (ripgrep; case / word / regex / include /
exclude; results grouped by file, streaming, cancellable, click opens at line). `⌘P` quick open
(fuzzy file name match, recent files first). `⇧⌘P` command palette listing every command with its shortcut.

**Settings** — an app-level sheet over the window (not a tab), searchable, changes apply live,
Escape closes it. See §8.

## 4. Terminal

- Login shell of the user (`$SHELL`, started so that it reads the login startup files), cwd =
  workspace root (or the cwd of the pane being split).
- Environment: `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=vTerminal`,
  `TERM_PROGRAM_VERSION`, UTF-8 locale fallback. **No Electron/Node/npm variables may leak**
  (`ELECTRON_RUN_AS_NODE`, `ELECTRON_*`, `NODE_OPTIONS`, `npm_*`, `VITE_*`…) — covered by a test.
- Correctness first: truecolor, mouse reporting, bracketed paste, alternate screen, unicode/emoji
  width, wide chars, OSC 8 hyperlinks, OSC 52 clipboard write (read denied), `⌥` as Meta configurable
  (the kitty keyboard protocol is not offered: xterm.js 6 does not implement it, so programs fall
  back to legacy key encoding), IME composition works. Claude Code, Codex, vim,
  htop, tmux, less must render and behave correctly (automated checks cover vim, less, nano/pico,
  top, man and `git log`; htop and tmux are checked by hand only).
- Shell integration (zsh, bash, fish; injected without touching user dotfiles; can be disabled):
  OSC 7 cwd reporting and OSC 133 prompt/command marks. Fallback cwd lookup via the process when
  integration is unavailable. Used for: tab titles, "follow cwd" in the explorer, splitting into the
  same cwd, jump to previous/next prompt (`⌘↑/⌘↓`), command finished notifications (exit status).
- Find in terminal (`⌘F`), clear (`⌘K`), copy on select (setting), paste with multi-line
  confirmation (setting), font zoom (`⌘+ ⌘- ⌘0`), `⌘`-click on URLs and on file paths
  (`path:line:col` opens in an editor pane, relative paths resolved against the terminal cwd).
- Scrollback limit configurable (default 10 000 lines).
- Rendering: WebGL addon only while the terminal is visible; disposed when hidden; automatic
  fallback to the DOM renderer on context loss. Hidden terminals keep receiving data.
- Output flow control end-to-end (daemon ⇄ main ⇄ renderer) with acknowledgements so that
  `cat` of a huge file never freezes the UI or grows memory without bound, and `⌃C` stays responsive.
- When the process exits: pane shows exit status and "Restart (↩) / Close (⌘W)"; setting to auto-close on exit 0.

### 4.1 Agent awareness (local only, no network, no hooks into user config)

- Detect agent sessions by the status protocol they speak in-band (§13) and by foreground process
  name (`claude`, `codex`, `gemini`, `aider`, `opencode`, configurable list). In SSH terminals the
  remote foreground process is unknown, so only in-band signals count there (status protocol,
  OSC 9/777/99, bell); _done_ comes from the protocol's exit report or the session ending.
- States: **working** (recent output activity), **waiting for input** (agent in foreground and quiet
  for a threshold, or bell / OSC 9 / OSC 777 / OSC 99 notification), **done** (agent exited),
  **idle**. State is shown on the pane header, the tab, the left sidebar and the Dock badge (count of
  sessions waiting). A waiting agent's pane can also be marked (Settings › Agents › "Mark the pane
  of a waiting agent": Off / Top line / Border; `agents.paneHighlight` = `none` / `line` /
  `border`, default `none`).
- macOS notification when a non-focused session starts waiting or a long command finishes
  (thresholds and on/off in settings). Clicking the notification focuses that pane.
- The attention button shows only while an agent waits or works.
- Usage of Claude Code and Codex, from local files only (no network): a status-bar item and a
  popover. Claude Code: tokens of the current 5-hour block (starts at the first activity after
  ≥ 5 h idle, floored to the hour), today and the last 7 days, split input / output / cache read /
  cache write and per model, labelled as estimated from local logs; a logged limit is shown
  until it resets. Codex: the latest 5-hour and weekly limit windows (percent used, reset time,
  "as of"), tokens today. A fixed read-only main-process reader (not through file access grants)
  reads only numeric usage fields, model ids and timestamps; incremental and bounded; directory
  watchers only while the item is visible, no polling; unknown formats show "unavailable".
  Settings › Agents › Usage: on/off and per tool, and per tool what the bar shows
  (percentages by default / tokens / hidden). The status bar shows the 5-hour and weekly
  percentages of both tools (warning colour from 80 %, stronger from 95 %); Claude Code's come
  from an opt-in status line bridge (see ARCHITECTURE › Usage), without which tokens are shown.
- Heuristics live in one pure, unit-tested module driven by recorded/simulated output; E2E uses
  fake agent scripts. Never launch real agents with prompts in tests.

### 4.2 Saved commands

The user keeps shell commands they would otherwise paste again and again (e.g.
`ssh -t host 'tmux new -As cc "cd ~/w && claude"'`) and starts each with one action.

- **Model** — `savedCommands` in settings.json, a list of `{ id, name, command, target?, folder?,
path?, scope? }` (schema `@shared/savedCommands/model`, validated as one key: an invalid list
  falls back to none with the usual "invalid value" notice and stays in the file; Settings then
  only offers to open settings.json). `command` is shell text up to 4000 characters, never
  parsed, quoted or rewritten. `target`: `tab` (default) / `split` (right of the active pane) /
  `active` (typed into the terminal in front, line breaks as Return, then Return; a new tab when
  there is no running terminal in front). `folder`: `home` (default) / `workspace` (the active
  workspace's folder; home for terminal-only workspaces) / `path` (`path`, absolute or `~/…`; a
  missing local folder → a notice and nothing runs). `scope`: absent = every workspace, else
  `{ root, host? }` — offered only while the workspace of that folder (and SSH host) is active;
  matching by folder survives closing and re-adding the workspace. A file without the key has no
  saved commands; no migration.
- **Launch points** — the command palette ("Run: ‹name›", only in scope; plus "Save Command…",
  which opens the editor with the active terminal's selection as the command, and "Manage Saved
  Commands…", both also in the Terminal menu); the new-tab button's menu (a chevron next to `+`
  when any is offered, or a secondary click on `+`: the commands in scope, Save, Manage); the
  same menu from the Saved Commands button in the action bar (always shown; tooltip with the
  shortcut of "Manage Saved Commands…" if bound); and a shortcut. Each saved command is a command `savedCommands.run.<id>` built from settings in the
  renderer: its shortcut is stored in `keybindings` like any other, appears in Settings › Keyboard
  Shortcuts (category Saved Commands) with conflict detection, and in the palette. Not in the
  native menu bar.
- **Execution (new tab / split)** — the user's login shell runs the command instead of an
  interactive session: `$SHELL -l -i -c '<command>'` for zsh and bash (login and rc files are read,
  so aliases, functions and PATH work as when typed; shell integration is injected as usual),
  `-l -c` for fish, `-c` for other shells. The text is one argv element, so it reaches the shell
  exactly as written. The session ends with the command: the output stays with the usual exit bar
  (status, Restart, Close); `terminal.closeOnCleanExit` does not close these terminals. Restart
  runs the terminal's saved command again (by id, in its configured folder) while it exists;
  after it was deleted Restart gives a plain shell and the terminal loses the name.
- **Title** — the terminal (tab and pane header) is named after the command, whatever program
  runs or title it sets; an agent in it shows "Agent — ‹name› · state". Equal titles are numbered
  as usual. The user can rename the tab.
- **SSH workspaces** — a new tab or split belongs to the active workspace, so in an SSH workspace
  the command runs on its host, exactly like ⌘T there (a command such as `ssh other-host …` meant
  for this Mac belongs in a local workspace or a loose terminal). The remote login shell runs it
  the same way (`-l -i -c` for zsh/bash/ksh, else as above), never inside the workspace's tmux;
  `home` is the remote home, `workspace` the remote root, `path` a remote path (`~/…` resolved
  there); a missing remote folder prints a notice in the terminal and the command does not run.
  With no workspace (or "Recovered sessions" active) the terminal is a loose terminal.
- **Security** — a saved command runs only on an explicit launch by the user (palette, menu,
  shortcut, Run in Settings, Restart of its terminal). The command travels from the renderer to
  main only with the request that creates (or restarts) that session; main drops it when the
  session comes back from a snapshot after a reboot, re-attaching never runs it, automatic
  reconnect (`ssh.autoReconnect`) never repeats it — its terminal only offers the button — and
  nothing runs when settings.json changes. No confirmation (it is the user's own configuration).
- **Settings › Saved Commands** — the list (name, command, a summary, shortcut; Run, Edit, move
  up/down) and an editor (name, command, Runs in, Starts in, Available in, Shortcut recorder;
  Delete) that refuses an empty name or command and an unusable folder.

## 5. Session daemon (`vtermd`)

- A small detached process that owns all PTYs. Started on demand by the app, detached and
  unref'd (no Dock icon, no window). The packaged app runs it on a bundled official Node.js
  (`Resources/runtime/node`, version and SHA-256 pinned) so the app binary's RunAsNode fuse is
  off; in development the Electron binary in `ELECTRON_RUN_AS_NODE` mode runs it.
- Unix domain socket in the app data dir, mode 0600, directory 0700; peer must be the same uid.
  That is the whole boundary: any process of the user may use the daemon, including `create` with
  any program, exactly as it may edit `~/.zshrc`, `settings.json` or `state.json` to have the
  app's shells run it. No peer code-signature check (it would suggest a boundary that does not
  exist). Consequence, stated in the README: privacy permissions granted to vTerminal are
  effectively available to every process running as the same user, as with any terminal app.
- The daemon process gets an allowlisted environment (PATH, HOME, USER, LOGNAME, TMPDIR, LANG,
  LC_*, TZ) and no OpenSSL configuration; each shell gets the user's full login environment in
  its `create` request.
  Length-prefixed frames; explicit protocol version; handshake rejects mismatches cleanly.
- Per session it keeps a headless terminal (`@xterm/headless` + serialize addon) so a client can
  attach at any time and receive an exact snapshot (screen, scrollback, modes, cursor) followed by the
  live stream. No visual garbage on reattach, including full-screen TUIs.
- API: create, attach, detach, write, resize, signal, kill, list, info (pid, cwd, foreground process,
  title, exit status), subscribe to events; flow-control acks.
- Lifetime: survives app quit and renderer/main crashes. Exits by itself when it has no sessions and no
  clients for 30 s. Snapshots of sessions whose content changed are written to disk within about a
  minute of output (while a program prints without a pause: every five minutes), on exit, on SIGTERM and on idle exit, so that
  after a reboot the app recreates each terminal in its last cwd with the old scrollback above a
  "session restored" divider.
- Quit behaviour (setting): _keep sessions running_ (default) / _ask_ / _end all sessions_.
  Menu item "Quit and End All Sessions". Closing a tab/pane always ends its sessions (with a confirm
  when a foreground process other than the shell is running; setting to disable the confirm).
- Upgrade path: on protocol mismatch the app offers "restart the session service" (ends sessions)
  rather than failing obscurely. The daemon is deliberately small so it rarely changes. A daemon
  of another build with the same protocol (after an update, §9a) is offered for a restart
  (programs end, screens come back from snapshots) or kept with "Not Now" (programs keep
  running); never restarted silently. "Not Now" is the default button and the Escape answer
  there (also for a moved app), so neither Enter nor Escape ends running programs; on a protocol
  mismatch, where the old service cannot be used at all, "Restart" stays the default.
- The daemon must be robust: never crashes on malformed frames, on a client disappearing mid-write,
  on PTY errors, or on a full disk. It logs to a size-capped local log file.

## 6. Persistence

- App data: `~/Library/Application Support/vTerminal/` (overridable with `VTERM_HOME` — all tests
  use a temp dir and must never touch the real one or the real daemon). `VTERM_NO_UPDATE_CHECK=1`
  turns the automatic update checks off (packaged-app tests, managed Macs).
- `settings.json` (human-editable, watched and applied live, unknown keys preserved),
  `state.json` (workspaces, tabs, layouts, sidebar sizes, window bounds, explorer expansion, recent
  files), `sessions/` (daemon snapshots), `backups/` (hot-exit buffers), `grants.json` (files
  outside every workspace that reached main through a trusted channel), `session-origins.json`
  (host, folder and tmux of each SSH session, so a recovered one stays on its host),
  `replace-journal.json` (SFTP Replace swaps in flight, repaired on the next connection),
  `logs/`, `run/` (sockets), `Chromium/`.
- Paths written by older versions in a non-canonical spelling are normalised on load (a repair).
- Every file has a schema version with migrations; writes are atomic and debounced; a corrupt file is
  moved aside to `*.corrupt-<ts>` and defaults are used, with a visible notice. Never lose user state silently.
- Single-instance lock: a second launch focuses the existing window (and opens a passed folder as a workspace).
- CLI-ish: opening a folder with the app (drag onto Dock icon / `open -a vTerminal <dir>`) adds or focuses its workspace.

## 7. SSH workspaces

- Hosts come from the user's OpenSSH config (`Host` entries incl. `Include`), plus free-form
  `user@host[:port]`. Everything OpenSSH supports keeps working because we run the system `ssh`:
  agent, keys, ProxyJump, 1Password agent, known_hosts, certificates.
- One ControlMaster connection per host (`ControlPath` in a short private directory, `ControlPersist`),
  created by the first terminal. Password / passphrase / host-key prompts therefore appear inside a
  real terminal pane. The app passes no secrets and stores none.
- Terminals: `ssh -tt` through the daemon, starting in the workspace's remote root. Keep-alives
  enabled. On disconnect the pane shows the reason and "Reconnect (↩)"; optional auto-reconnect
  with backoff. Local daemon persistence applies (the ssh client keeps running while the UI is closed).
- Optional per-workspace setting "keep remote sessions alive with tmux" (only offered when tmux exists
  on the remote; off by default).
- Files: own SFTP v3 client speaking over `ssh -s sftp` on the shared master (BatchMode; if no master
  exists yet, the explorer shows a "Connect" action that opens a terminal to authenticate). No remote
  file watching (SFTP has none, and a polling watcher would break "no polling"): remote trees and
  open files refresh on window focus, after the app's own operations and on Refresh. Remote shells
  get no shell integration, so cwd following, split-into-same-cwd and prompt marks are local-only.
  Explorer,
  editor, previews, drag-and-drop inside the remote tree, upload by dropping from Finder, download via
  context menu, rename/delete/mkdir, symlinks (shown and followed; not created from the UI — locally
  neither). Atomic save where the server allows it. Remote delete is
  permanent → always confirm. A Replace swaps through a visible `<name>.….vterm-old` backup; if the
  connection drops mid-swap, the next connection restores or removes it after checking it is the
  app's own entry (or keeps both visibly) and says what it did. Uploads always copy.
- Git decorations, quick open and search on the remote are best effort through `ssh host -- …`
  (use `git` / `rg` when present, degrade gracefully and say so in the UI when absent).
- Architecture: a `Host` abstraction (`fs`, `exec`, `spawnTerminal`) with `LocalHost` and `SshHost`
  implementations; UI code never branches on workspace kind except to hide unsupported actions.
- Tests: SFTP client unit/integration tests run against `/usr/libexec/sftp-server` over stdio. E2E runs
  a throw-away user-level `sshd` on a high localhost port with temporary host/user keys and its own
  config in a temp dir (`VTERM_SSH_CONFIG`); never touches `~/.ssh` or system configuration.

## 8. Appearance and settings

- Design tokens as CSS variables; every colour, radius, spacing and font comes from a token.
- Themes: built-in set of at least 8 dark and 4 light themes (own default pair plus well-known
  palettes), each defining UI colours, the 16+ ANSI terminal colours and editor syntax colours.
  "Follow system" with separately chosen light and dark themes. Custom themes: duplicate any theme,
  edit every token with live preview, import/export JSON.
- Interface size: body text 13 px by default (range 11–20, presets Small 12 / Default 13 /
  Large 15 at the top of Settings › Appearance; View › Zoom In / Out / Actual Interface Size,
  ⌃⌘= / ⌃⌘- / ⌃⌘0, distinct from terminal text zoom ⌘= / ⌘- / ⌘0). Text, spacing, icons,
  controls (≥ 24 px hit targets at the default), status bar and rows scale together; nothing a
  user must read is under 12 px at the default; text, secondary and tertiary text reach 4.5 : 1
  on every surface of all built-in themes (tested).
- Configurable: accent colour, UI font + size, density (compact/comfortable), terminal font family
  (from installed monospaced fonts) / size / weight / line height / letter spacing, cursor style and
  blink, window translucency (vibrancy) and opacity, tab bar position/visibility, status bar on/off,
  sidebar sides swappable, pane header style, per-workspace colour, inactive pane dimming, scrollbar style.
- Keybindings: every command rebindable in settings, conflict detection, reset to default.
- Language: System / English / Čeština, switchable live without restart; native menus and
  notifications are localised too. No hard-coded user-visible strings (lint/test enforced).
- Motion is subtle and fast (≤ 150 ms), honours "Reduce motion". Full keyboard operability; visible
  focus rings; contrast AA for text in built-in themes; VoiceOver labels on interactive controls.

## 9. Privacy and security (hard requirements, each with a test)

- No network requests by the app itself except the update check (§9a): no telemetry, analytics,
  crash reporting, remote fonts, CDNs, or spell-check dictionary downloads.
- Renderer: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP
  (`default-src 'none'` + the minimum needed), no remote content, no `webview`, navigation and
  `window.open` blocked, all permission requests denied. A `webRequest` filter cancels every request
  that is not the app's own protocol. Chromium background networking/component updates disabled.
- Narrow, validated preload API (no generic `ipcRenderer` exposure). Every IPC handler validates its
  arguments and checks the sender frame. File access goes through main-process services.
- Local file content is served to previews through a custom protocol with path validation.
- Markdown/HTML previews are sanitised and cannot run scripts or load remote resources.
- Never pass `--no-sandbox` / `--disable-setuid-sandbox` anywhere (app, scripts, tests). The app
  refuses to start with them, and with Chromium's launcher switches (`--renderer-cmd-prefix`, …).
- Automatic git calls never run a program chosen by the repository or the app's environment
  (no hooks, fsmonitor, repository filters, lazy fetch, transports or inherited `GIT_*`).
- Not a requirement, and not claimed: protection against other processes of the same user. They
  can make the app's shells run anything (rc files, settings, the daemon socket), so privacy
  permissions granted to vTerminal are effectively theirs too; the README says so and advises
  against granting Full Disk Access unless needed.
- E2E test asserts that a full session produces zero outbound requests / connections (the
  updater is inactive in development and test builds).

### 9a. Updates

- Source: GitHub Releases of the public repository, through electron-updater (GitHub provider,
  named only in the signed bundle's `Resources/app-update.yml`; no runtime override) and
  Squirrel.Mac. Main process only, in electron-updater's own session: HTTPS (plain HTTP only to
  loopback, for the local update test builds). Loaded on the first check, never at startup.
- Only release builds signed with vTerminal's certificate update themselves (`app-update.yml` is
  written only into them). Development, E2E and ad-hoc builds show "cannot update itself" and
  make no request. Squirrel.Mac installs an update only when its signature satisfies the running
  app's designated requirement (`identifier "dev.vterminal.app" and certificate root = H"…"`);
  the download's SHA-512 comes from `latest-mac.yml`.
- Setting `updates.automatic` (default on; Settings › General › Updates): check 15 s after start,
  then every 4 hours and after waking when the last check is older; download in the background.
  Background failures are logged and shown in Settings, never as notices.
- Once Squirrel.Mac has staged the update: one sticky notice per version, "vTerminal X.Y.Z is
  ready. It installs when you quit." with **Restart to Update**; the app menu shows "Restart to
  Update" instead of "Check for Updates…". Ignored, it installs on the next quit (any quit, with
  the usual quit behaviour).
- **Restart to Update** keeps sessions running whatever `sessions.onQuit` says (a restart, not a
  quit; nothing is asked unless file transfers are running), saves the layout, then quits, installs and starts the new version. The
  new version meets the old session service: §5 "Upgrade path".
- vTerminal › Check for Updates… (and the palette) checks by hand whatever the setting says and
  reports every outcome (up to date, downloading, ready, failed, cannot update); Settings shows
  the installed version, the state, the last check and Check Now / Restart to Update.
- Releases 0.2.0 and older are ad-hoc signed and cannot update themselves: one manual install.

## 10. Performance budgets (asserted by `npm run perf` on the packaged app, reported in the README)

| Metric                                          | Budget                                                                                                                  |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Cold start → first terminal prompt usable       | ≤ 800 ms (packaged app, a bundle macOS has already verified; the first launch after (re)signing is reported separately) |
| Reattach to 10 existing sessions                | ≤ 500 ms after window shown                                                                                             |
| Idle CPU (app + daemon, 5 idle terminals)       | ≈ 0 % (< 0.5 % avg), no periodic timers/polling                                                                         |
| Memory, 1 workspace / 1 terminal, all processes | ≤ 350 MB (target 250)                                                                                                   |
| Extra memory per background terminal            | ≤ 8 MB (all processes incl. the GPU process)                                                                            |
| Keystroke → echo latency                        | no perceptible lag; ≤ 1 frame overhead in our code                                                                      |
| `cat` of a 100 MB text file                     | UI stays responsive, `⌃C` reacts ≤ 200 ms, memory bounded                                                               |
| Explorer: expand folder with 10 000 files       | ≤ 150 ms to first paint, smooth scroll                                                                                  |
| Initial renderer JS (before lazy chunks)        | as small as practical; editor/markdown/pdf/settings are lazy chunks                                                     |

## 11. Quality bar and definition of done

- `npm run typecheck`, `npm run lint`, `npm test`, `npm run e2e` all green; no skipped tests without
  a written reason; no `any` escapes without a comment; no TODO/FIXME left in shipped code.
- Every feature has: unit tests for logic, an E2E test for the user-visible flow, both languages,
  keyboard access, empty/error/loading states, and works in light and dark themes.
- Errors are surfaced to the user in plain language (toast or inline) and logged locally; nothing is swallowed.
- Code is small, modular (feature folders), dependency-light. Each new dependency must earn its place.
- The packaged app is launched and smoke-tested by an automated test (not just the dev build).
- E2E isolation: every test run uses its own `VTERM_HOME`, its own daemon, and cleans up all
  processes it started (no stray `vtermd`, `sshd`, shells after the run).

## 12. Repository layout

```
docs/            SPEC.md, ARCHITECTURE.md, DESIGN.md, RELEASING.md, images/
src/shared/      types, IPC contract, protocol, layout tree, i18n keys — no Node/DOM deps
src/daemon/      vtermd
src/main/        Electron main: window, ipc, services/{fs,git,search,ssh,sessions,settings,...}
src/preload/     typed bridge
src/renderer/    app shell, features/{workspaces,tabs,panes,terminal,explorer,editor,preview,
                 diff,search,quickopen,palette,settings,agents,ssh,…}, design tokens
src/shared/i18n/ dictionaries locales/{en,cs} (main localises menus and dialogs too)
native/vtnative/ tiny Node-API addon (peer uid, process cwd, Trash, xattrs, file flags)
tests/unit/      vitest; tests/integration/ (real daemon, sftp-server, sshd)
tests/e2e/       playwright (_electron), fixtures, helpers (temp home, fake agents, sshd)
tests/packaged/  packaged-app smoke tests; tests/perf/ performance budgets
scripts/         build, native-module check, package, public export, release notes
.github/         CI and release workflows
```

## 13. Attention and workflow requirements

From a study of how terminal workspaces and agent tools handle many parallel sessions.
Priorities: P0 must, P1 should, P2 nice.

- **P0 Attention model.** Agent state is shown in three places (pane header ring/badge, tab + sidebar
  row, Dock badge). Notifications fire only on a state _transition_, only for panes that are not
  focused in a focused window, and are coalesced. Clicking one focuses that exact pane. Prefer showing
  "unknown/idle" over a false "done"; debounce state changes so indicators never flicker.
- **P0 "Next waiting agent"** command (`⌥⌘A` default) cycling through sessions that need input, plus
  an attention list (popover from the status bar / sidebar header) of waiting and recently finished sessions.
- **P0 Status protocol first, heuristics second.** Use what the agent really emits in-band
  (OSC 7501 "Program Status Protocol", OSC 9/99/777); fall back to the activity heuristics of
  §4.1. The captured behaviour of `claude` and `codex` is documented in ARCHITECTURE.md
  (Appendix K, Agent awareness).
- **P0 Sidebar rows carry the signals that need attention**: aggregated agent state and SSH
  connection state (git branch and dirty marker optional). `⌘1–9` selects tabs, `⌃1–9` selects
  workspaces.
- **P0 Palette navigates too**: workspaces, tabs and open items are searchable in quick open / palette.
- **P0 Restore is explicit**: a restored terminal clearly says "still running" (reattached) or
  "restored — previous process ended"; no ghost panes.
- **P0 Never steal focus or scroll**: streaming output must not move the viewport when the user has
  scrolled up; background events never change the focused pane.
- **P0 SSH path correctness**: dragging a remote explorer entry into that workspace's terminal inserts
  the remote path; dropping a local file onto an SSH terminal does not paste a local path — it shows a
  hint (drop on the explorer to upload).
- **P1 Theme import**: Ghostty theme files and iTerm2 `.itermcolors` can be imported as custom themes.
- **P1 `vterm` CLI** — **deferred**: `vterm open <path>[:line]`,
  `vterm notify <text>`, `vterm status <working|waiting|done>` over a 0600 unix socket exported as
  `VTERM_SOCKET`. Agents already reach the app in-band (status protocol, OSC 9/777/99).
- **P1 Undo toast** after explorer move/rename/trash-capable operations.
- **P2** a Privacy panel in settings stating that the app makes no network requests, with live
  memory figures per process. A per-pane "running for 12 m" indicator for long commands is
  **deferred** (agent states show their age in the attention list; long commands
  announce their end with a notification).

Explicitly out of scope: built-in AI chat, browser pane, voice input, worktree/agent orchestration,
agents controlling the app (beyond the tiny CLI above), per-hunk staging, LSP/debugger, plugins.
