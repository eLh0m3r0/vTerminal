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

5. **The release workflow** (`.github/workflows/release.yml`) starts on the tag, in four jobs that
   each get only what they need:
   - `preflight` fails at once when the signing secrets are missing (it sees only whether they
     exist) or the tag does not match `package.json`.
   - `test` runs typecheck, lint and the Vitest suites, without any secret.
   - `package` installs the dependencies and builds the app, and only then imports the signing
     certificate into a temporary keychain, for the one step that signs: `scripts/package.mjs`
     with `VTERM_REQUIRE_SIGNING=1` (downloads the pinned Node.js runtime and checks its SHA-256;
     signs with the certificate and verifies the signer, the designated requirement, entitlements,
     fuses and `app-update.yml`; makes `vTerminal-<version>-mac-arm64.zip`, its `.blockmap` and
     `latest-mac.yml`). It then deletes the keychain and writes the zip's SHA-256 and the notes.
   - `publish` is the only job that may write to the repository; it runs nothing from the
     repository or npm, checks the checksum and creates the GitHub Release with all four files.
     The zip, `.blockmap` and `latest-mac.yml` are what installed copies update from, so never
     edit or re-upload them by hand.

   The notes are the `CHANGELOG.md` entry, the "Installing" sections of both READMEs (between
   `<!-- install:start -->` and `<!-- install:end -->`), the checksum and GitHub's generated list
   of changes (`scripts/release-notes.mjs`). Actions are pinned by commit SHA with the version in a
   comment; `tests/unit/scripts/workflows.test.ts` checks the pins and who gets the key and the
   write permission. To update an action: `gh api repos/actions/checkout/git/ref/tags/<version>`.

   ```sh
   gh run watch -R eLh0m3r0/vTerminal                 # follow it
   gh release view v0.1.1 -R eLh0m3r0/vTerminal       # the result
   ```

A failed release run can be re-run from the Actions page once the cause is fixed in the
workflow's environment; a fix in the code needs a new version (tags are never moved).

Optionally, before a release that touches updating, signing or the session service, run the
local update test on the Mac (nothing is published): `npm run package && node
scripts/update-test.mjs`. It builds two signed test versions whose feed is a loopback server,
lets the older one download, verify and install the newer one, and checks that the session
service and a program in a terminal survive (see the script's header).

## Signing certificate

Releases are signed with vTerminal's own **self-signed** code-signing certificate ("vTerminal",
RSA 3072, valid until 2046, SHA-1 pinned in `scripts/signing/identity.mjs`). It is not an Apple
Developer ID — Gatekeeper still asks on the first open — but it gives every release the same
designated requirement, `identifier "dev.vterminal.app" and certificate root = H"<SHA-1>"`, and
Squirrel.Mac (electron-updater) installs an update only when it satisfies the running app's
requirement. An ad-hoc signature (0.2.0 and older) is tied to one build, so those versions cannot
update themselves: one manual install.

- **Where it lives**: `~/.vterminal-signing/` on the owner's Mac (folder 0700, files 0600):
  `vterminal-codesign.p12` and `p12-password` (the identity), `vterminal-signing.keychain-db` and
  `keychain-password` (a keychain of its own that `npm run package` unlocks and puts on the search
  list only while it signs — no prompts, the login keychain is untouched),
  `vterminal-codesign.cer.pem` (public). Never in the repository: `.gitignore` and the export's
  leak gate refuse `.p12`, `.pem`, `.key`, keychain and similar files. Without that folder
  `npm run package` signs ad-hoc and the app cannot update itself (contributors).
- **Created once** by `scripts/signing/create-certificate.sh` (refuses to overwrite);
  `scripts/signing/import-certificate.sh` builds a keychain from a `.p12` (locally and in CI).
  Only `codesign` may use the key in it: another program that asks for it is refused or macOS
  asks the user. (`security import -x`, "non-extractable", adds nothing: tried on macOS 26 with a
  throwaway certificate, a key imported with it could still be exported.)
- **Repository secrets** of the public repository, read only by the `package` job of `release.yml`:
  - `VTERM_SIGNING_P12_BASE64` — the `.p12`, base64-encoded
  - `VTERM_SIGNING_P12_PASSWORD` — its password

  ```sh
  base64 -i ~/.vterminal-signing/vterminal-codesign.p12 | gh secret set VTERM_SIGNING_P12_BASE64 -R eLh0m3r0/vTerminal
  gh secret set VTERM_SIGNING_P12_PASSWORD -R eLh0m3r0/vTerminal < ~/.vterminal-signing/p12-password
  ```

- **Back it up** (the `.p12` and its password, e.g. in a password manager). **Never rotate it
  casually**: a release signed with another certificate — or a lost certificate replaced by a
  new one — is refused by every installed copy (Squirrel.Mac's signature check fails, the app
  keeps running the old version and says the update failed); every user would have to install
  the new version by hand once, as from 0.2.0. Rotating means: create a new certificate, pin its
  SHA-1 in `scripts/signing/identity.mjs`, replace both secrets, and say in the CHANGELOG and
  READMEs that a manual install is needed. Before it expires (2046), do the same.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request to `main` on an Apple-silicon
runner: `npm ci`, typecheck, lint, `format:check` and `npx vitest run`. The end-to-end suite is
not part of CI — on a hosted runner its SSH tests (they expect a zsh login shell) and its
timing-bound tests fail — so step 2 above (`VTERM_E2E_HIDDEN=1 npm run check`) is what covers it.

## Notarization (not set up)

Releases are signed with the self-signed certificate above and **not notarized**, so Gatekeeper
asks for the one-time approval described in the README. Notarizing needs a paid Apple Developer
Program membership. To add it (note: a Developer ID is another certificate root, so installed
copies would refuse that update — a manual install once, unless the app's designated requirement
is first widened in a release signed with the current certificate):

1. Create a _Developer ID Application_ certificate and export it with its key as a `.p12`.
2. Add repository secrets (none exist today):
   - `MACOS_CERTIFICATE_P12` — the `.p12`, base64-encoded
   - `MACOS_CERTIFICATE_PASSWORD` — its password
   - `APPLE_TEAM_ID` — the 10-character team id
   - for `notarytool`, either `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD`, or an App Store
     Connect API key: `APPLE_API_KEY_P8` (base64), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER_ID`
3. Sign with the Developer ID identity instead (`scripts/signing/`), then
   `xcrun notarytool submit <zip> --wait` and `xcrun stapler staple dist/mac-arm64/vTerminal.app`,
   and build the zip and `latest-mac.yml` from the stapled app.
4. Re-check the entitlements: with a real Team ID,
   `com.apple.security.cs.disable-library-validation` may no longer be needed for the native
   modules, which would tighten the hardened runtime.
5. Update the "Installing" sections of both READMEs and SECURITY.md.
