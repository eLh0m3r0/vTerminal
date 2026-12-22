/**
 * electron-builder configuration: arm64 .app (and for releases its zip + latest-mac.yml for
 * electron-updater), no installer, in two variants that differ in one fuse only:
 *
 * - release (`dist/mac-arm64/vTerminal.app`): the app as shipped. Node's `--inspect` arguments
 *   are refused (enableNodeCliInspectArguments off), hardened runtime with the minimal
 *   entitlements in build/entitlements.mac.plist.
 * - inspectable test build (`dist/inspectable/mac-arm64/vTerminal.app`, derived from this file
 *   by scripts/package.mjs): identical except that the inspector fuse is on, because
 *   Playwright's `_electron` driver attaches through it. Used only by the packaged Playwright
 *   smoke test and perf; never shipped.
 *
 * The session daemon does not run on the app binary: it runs on an official Node.js build
 * (pinned and SHA-256 checked by scripts/fetch-node.mjs) shipped as Resources/runtime/node, with
 * its bundle and node-pty in Resources/daemon (outside app.asar, which plain Node cannot read;
 * node-pty is only used there). So the RunAsNode fuse is off: `ELECTRON_RUN_AS_NODE=1 vTerminal`
 * starts the app, never a script. Other native pieces outside the archive: ripgrep, our
 * vtnative addon and the shell integration scripts.
 *
 * Signing (scripts/signing/sign.cjs): with vTerminal's self-signed release certificate when
 * scripts/package.mjs finds it (scripts/signing/identity.mjs), else ad-hoc. Only a release build
 * signed with that certificate gets `publish` (Resources/app-update.yml): electron-updater's
 * Squirrel.Mac accepts an update only when it satisfies the running app's designated requirement,
 * which an ad-hoc signature (tied to one build's hash) never does.
 * @type {import('electron-builder').Configuration}
 */
const [owner, repo] = 'eLh0m3r0/vTerminal'.split('/');

module.exports = {
  appId: 'dev.vterminal.app',
  productName: 'vTerminal',
  copyright: 'vTerminal',
  directories: { output: 'dist', buildResources: 'build' },
  // vTerminal-0.3.0-mac-arm64.zip, the name latest-mac.yml and the release notes refer to.
  artifactName: '${productName}-${version}-mac-${arch}.${ext}',
  publish: { provider: 'github', owner, repo, releaseType: 'release' },
  files: [
    'out/**',
    'package.json',
    '!**/*.map',
    // The daemon and its node-pty ship in Resources/daemon, its runtime in Resources/runtime.
    '!out/daemon/**',
    '!out/daemon-runtime/**',
    '!out/runtime/**',
    '!**/node_modules/node-pty/**',
    // Build-time headers of node-pty's addon; the prebuilt binary does not need them.
    '!**/node_modules/node-addon-api/**',
  ],
  // The UI ships English and Czech; Chromium's own locale packs for other languages are dropped.
  electronLanguages: ['en', 'cs'],
  asar: true,
  asarUnpack: ['**/node_modules/@vscode/ripgrep-darwin-arm64/**'],
  extraResources: [
    { from: 'resources/shell-integration', to: 'shell-integration' },
    { from: 'resources/claude-status-hook.sh', to: 'claude-status-hook.sh' },
    { from: 'native/vtnative/build/Release/vtnative.node', to: 'native/vtnative.node' },
    // Staged by scripts/package.mjs (fetch-node.mjs, stageDaemon).
    { from: 'out/runtime', to: 'runtime' },
    { from: 'out/daemon-runtime', to: 'daemon' },
  ],
  // node-pty ships Node-API prebuilds and vtnative is Node-API too: nothing to rebuild for Electron.
  npmRebuild: false,
  nodeGypRebuild: false,
  electronFuses: {
    // Off: the daemon has its own runtime (Resources/runtime/node), so the app binary never runs
    // as Node — no script can borrow vTerminal's identity and TCC grants that way.
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    // Off in the release; the inspectable test build turns it on for Playwright's _electron driver.
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    enableCookieEncryption: true,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    target: [{ target: 'dir', arch: ['arm64'] }],
    category: 'public.app-category.developer-tools',
    icon: 'build/icon.icns',
    // '-' (ad-hoc) as far as electron-builder knows; the custom sign function substitutes the
    // release certificate when there is one.
    identity: '-',
    sign: `${__dirname}/scripts/signing/sign.cjs`,
    // Blocks DYLD_* injection and debugger attachment; JIT and library loading as entitled.
    hardenedRuntime: true,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    gatekeeperAssess: false,
    minimumSystemVersion: '14.0',
    extendInfo: {
      // Folders dropped on the Dock icon / `open -a vTerminal <dir>` open as workspaces.
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Folder',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
          LSItemContentTypes: ['public.folder'],
        },
      ],
      NSHumanReadableCopyright: 'vTerminal',
    },
  },
};
