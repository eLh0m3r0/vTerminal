# Security policy

## Reporting a vulnerability

Please report security problems privately through GitHub:
**[Report a vulnerability](https://github.com/eLh0m3r0/vTerminal/security/advisories/new)**
(the repository's _Security_ tab). Do not open a public issue for them.

Include what you did, what happened and what you expected, the vTerminal version (vTerminal ›
About vTerminal) and your macOS version. This is a personal project: reports are read and
answered, and confirmed problems are fixed in the next release. Only the latest release is supported.

## In scope

- The sandboxed renderer escaping its limits: running code outside the page, reading or writing
  files, reaching the network, or calling anything but the validated IPC contract.
- The path-access model: making the main process read, change or reveal a file outside what the
  user opened, driven by content the app displays — terminal output, a repository's files or
  Markdown, remote listings, drag payloads.
- The session service (`vtermd`) accepting a connection from another user, or crashing on input.
- Git calls made by the app running a program chosen by a repository.
- The app making a network request or connection of its own (beyond the update check: HTTPS to
  GitHub Releases, `docs/SPEC.md` §9a), or installing an update not signed with vTerminal's
  certificate.
- The packaged app: fuses, entitlements or signature not matching what the README states.

## Out of scope, by design

These are documented trade-offs, not vulnerabilities:

- **Other programs running as your user.** Like every terminal, vTerminal runs what its shells
  are told to run, and any process of your user can tell it to (by editing shell startup files,
  vTerminal's `settings.json` or `state.json`, or through the session service's socket, which
  accepts every process of your user and no other). Privacy permissions granted to vTerminal are
  therefore effectively available to every process running as you.
- **Programs you run in a terminal** use the network, the clipboard (OSC 52 writes, after
  asking) and your files as they always would.
- **Self-signed, not notarized.** Releases are signed with vTerminal's own certificate (not an
  Apple Developer ID; not notarized). Updates are accepted only when signed with that same
  certificate (Squirrel.Mac checks the app's designated requirement), with a SHA-512 from the
  release's `latest-mac.yml`; the certificate's key is not in the repository. The hardened
  runtime needs two entitlements: `com.apple.security.cs.allow-jit` (V8) and
  `com.apple.security.cs.disable-library-validation`, without which macOS refuses the native
  modules (library validation demands a Team ID). Verify downloads with the SHA-256 published
  with each release.
- **Snapshots and backups** in `~/Library/Application Support/vTerminal/` contain what your
  terminals showed and your unsaved editor text, protected by your user account's file
  permissions like any other file in your home folder.
