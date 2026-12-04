# Changelog

User-facing changes of each release. Versions follow [semantic versioning](https://semver.org);
the GitHub Release of each version carries the same entry.

## Unreleased

- **Action bar**: Find in Workspace and the light/dark switch no longer go under "…" in a narrow
  workspaces sidebar; all five buttons are always shown. At a larger interface size the sidebar
  cannot be made narrower than they need.

## [0.1.2] — 2026-12-01

The first release published on GitHub: the app of 0.1.0 (its features are listed below), one fix,
the release automation and the documentation. (0.1.1 was tagged, but its build stopped at the
fix below and it was never released.)

- **Fix**: the opt-in Claude Code limits hook could save a session's limits under a file named
  after a `plutil` error message on macOS versions before 26 when Claude Code reported no session
  id; it now uses `unknown` as intended.

- **Releases**: every version is built by GitHub Actions on Apple silicon and published here as
  `vTerminal-<version>-mac-arm64.zip` with its SHA-256; continuous integration runs typecheck,
  lint, formatting and the unit and integration tests on every push.
- **Documentation**: a rewritten README (English and Czech) with screenshots and install steps
  for the not-notarized build, an architecture guide with diagrams, product requirements,
  contributing, security and release guides.

## 0.1.0 — 2026-11-30

The first complete version (not published as a GitHub Release).

- **Workspaces and splits**: workspaces for local folders and SSH hosts, tabs grouped under them,
  and a split layout per tab that holds terminals, editors, Markdown, image and PDF previews,
  diffs and search results side by side. Terminals outside any workspace (⇧⌘T).
- **Persistent sessions**: every terminal runs in the `vtermd` session service; quitting, a crash
  or a window reload reattaches with the exact screen and scrollback, and after a reboot every
  terminal comes back in its last folder with its old output. Sessions no layout shows are
  offered in a "Recovered sessions" workspace instead of being ended.
- **Terminal**: xterm.js with WebGL while visible, truecolor, mouse, bracketed paste, OSC 8 links,
  OSC 52 clipboard writes (asked first), ⌘-click on URLs and `path:line:col`, prompt jumps, shell
  integration for zsh, bash and fish without touching dotfiles.
- **Explorer**: virtualised file tree with live updates, git colours, symlink handling, drag and
  drop with Finder and into terminals, conflict handling, cancellable copies and undo.
- **Editor**: CodeMirror 6 with atomic saves that keep permissions, extended attributes and file
  flags; encodings and line endings preserved; hot exit; Markdown as source, preview or side by
  side; diffs against `HEAD`; workspace search with ripgrep; quick open and command palette.
- **SSH workspaces**: the system `ssh` with your own configuration, file access through
  vTerminal's own SFTP client, journaled replaces, optional remote `tmux`.
- **Agent awareness**: working / waiting / done for Claude Code, Codex, Gemini, aider and
  opencode on the pane, tab, sidebar and Dock badge; "next waiting agent" (⌥⌘A); macOS
  notifications.
- **Usage**: Claude Code and Codex 5-hour and weekly limits with an even-pace marker, from local
  files only; an opt-in, reversible status-line bridge for Claude Code's percentages.
- **Settings**: a searchable sheet that applies live; 16 built-in themes, custom themes,
  Ghostty and iTerm2 import, interface size, rebindable shortcuts; English and Czech.
- **Privacy and security**: no network connections of its own (tested end to end), sandboxed
  renderer with a strict CSP, path-access checks for every file operation, hardened runtime,
  Electron fuses (`runAsNode` and the inspector off).
- **Distribution**: an ad-hoc signed, not notarized Apple-silicon build as a zip on GitHub
  Releases, with its SHA-256.

[0.1.2]: https://github.com/eLh0m3r0/vTerminal/releases/tag/v0.1.2
