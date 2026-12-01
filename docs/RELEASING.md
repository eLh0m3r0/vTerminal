# Releasing

vTerminal is developed in a private repository; the public repository
[eLh0m3r0/vTerminal](https://github.com/eLh0m3r0/vTerminal) receives a scrubbed export of it,
one commit per publication, and GitHub Actions builds every tagged version into a GitHub
Release. Only `scripts/export-public.mjs` ever writes to the public repository.

## Publishing a version

1. **Bump the version** in `package.json` (and the root entries of `package-lock.json`:
   `npm version --no-git-tag-version 0.1.1` does both) and add a `## [0.1.1] — <date>` entry
   to `CHANGELOG.md` — the release notes start with it.
2. **Check** on an idle Mac, then commit:

   ```sh
   VTERM_E2E_HIDDEN=1 npm run check   # typecheck, lint, unit/integration, build, E2E (windows hidden)
   git commit -am "vTerminal 0.1.1"
   ```

3. **Look at the export** (nothing is pushed):

   ```sh
   npm run export:public -- --check
   ```

   It exports the tracked files of `HEAD` into a temp folder, leaves out what `EXCLUDE` lists
   (internal notes, the screenshot sets), applies `REWRITES`, and fails on any leak-gate hit —
   names, private paths, keys and tokens, links to files that are not exported. The three lists
   are at the top of the script.

4. **Publish and tag**:

   ```sh
   npm run export:public -- --push --message "vTerminal 0.1.1" --tag v0.1.1
   ```

   This clones the public repository into a temp folder, makes its `main` exactly the export (a
   new commit on top of its own history, never a force push), pushes it, then creates and pushes
   the annotated tag. The tag must equal `v` + the `package.json` version. The script refuses to
   run with uncommitted changes. Commits use your default git identity.

5. **The release workflow** (`.github/workflows/release.yml`) starts on the tag: it checks that
   the tag matches `package.json`, runs typecheck, lint and the Vitest suites, runs
   `npm run package` (which downloads the pinned Node.js runtime, checks its SHA-256 and verifies
   the signature, entitlements and fuses of the app), zips `dist/mac-arm64/vTerminal.app` with
   `ditto` as `vTerminal-<version>-mac-arm64.zip`, writes its SHA-256 and publishes the GitHub
   Release with both files. The notes are the `CHANGELOG.md` entry, the "Installing" sections
   of both READMEs (between `<!-- install:start -->` and `<!-- install:end -->`), the checksum
   and GitHub's generated list of changes (`scripts/release-notes.mjs`).

   ```sh
   gh run watch -R eLh0m3r0/vTerminal                 # follow it
   gh release view v0.1.1 -R eLh0m3r0/vTerminal       # the result
   ```

A failed release run can be re-run from the Actions page once the cause is fixed in the
workflow's environment; a fix in the code needs a new version (tags are never moved).

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request to `main` on an Apple-silicon
runner: `npm ci`, typecheck, lint, `format:check` and `npx vitest run`. The end-to-end suite is
not part of CI — on a hosted runner its SSH tests (they expect a zsh login shell) and its
timing-bound tests fail — so step 2 above (`VTERM_E2E_HIDDEN=1 npm run check`) is what covers it.

## Signing and notarization (not set up)

Releases are ad-hoc signed and **not notarized**, so Gatekeeper asks for the one-time approval
described in the README. Notarizing needs a paid Apple Developer Program membership. To add it:

1. Create a _Developer ID Application_ certificate and export it with its key as a `.p12`.
2. Add repository secrets (none exist today):
   - `MACOS_CERTIFICATE_P12` — the `.p12`, base64-encoded
   - `MACOS_CERTIFICATE_PASSWORD` — its password
   - `APPLE_TEAM_ID` — the 10-character team id
   - for `notarytool`, either `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD`, or an App Store
     Connect API key: `APPLE_API_KEY_P8` (base64), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`
3. In `electron-builder.config.cjs` replace `identity: '-'` with the Developer ID identity, and
   in `release.yml`, at the marked place after _Package_: import the certificate into a
   temporary keychain before packaging, then `xcrun notarytool submit <zip> --wait` and
   `xcrun stapler staple dist/mac-arm64/vTerminal.app`, and zip again.
4. Re-check the entitlements: with a real Team ID,
   `com.apple.security.cs.disable-library-validation` may no longer be needed for the native
   modules, which would tighten the hardened runtime.
5. Update the "Installing" sections of both READMEs and SECURITY.md.
