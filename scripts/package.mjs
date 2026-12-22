// Builds two arm64 apps (electron-builder dir target) and verifies both:
//
//   dist/mac-arm64/vTerminal.app               release: inspector fuse off, hardened runtime
//   dist/inspectable/mac-arm64/vTerminal.app   test build: the same with the inspector fuse on,
//                                              for Playwright's _electron driver (smoke, perf)
//
// Signature: vTerminal's release certificate when its keychain is there (~/.vterminal-signing,
// or VTERM_SIGNING_KEYCHAIN + VTERM_SIGNING_KEYCHAIN_PASSWORD in the release workflow; see
// scripts/signing/), else ad-hoc. VTERM_REQUIRE_SIGNING=1 makes a missing certificate an error.
// Only the release build signed with the certificate carries Resources/app-update.yml (it can
// update itself); it is built with electron-builder's zip target (which is what writes that
// file), so its update files come with it: dist/vTerminal-<version>-mac-arm64.zip, its
// .blockmap and dist/latest-mac.yml — what a GitHub Release needs for electron-updater.
//
// Checks: code signature (deep, strict; with the certificate also its authority and the
// designated requirement), hardened runtime flag and entitlements, the fuse wire, unpacked
// native binaries and their executable bits, app-update.yml.
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fuses from '@electron/fuses';
import { build } from 'electron-builder';
import { stageNode } from './fetch-node.mjs';
import { CERT_NAME, designatedRequirement, withSigningIdentity } from './signing/identity.mjs';

const { FuseV1Options, getCurrentFuseWire } = fuses;
// The fuse wire stores ASCII '0' / '1' (@electron/fuses FuseState, not exported by its index).
const FuseState = { DISABLE: 48, ENABLE: 49 };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = (await import(join(root, 'electron-builder.config.cjs'))).default;
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

/**
 * The daemon as it runs on the bundled Node: its bundle plus the parts of node-pty it loads
 * (JS, the darwin-arm64 prebuild with spawn-helper, licence) in `pty/` — a folder without
 * "app.asar" in its path (node-pty rewrites that to find spawn-helper) and not named
 * node_modules (electron-builder drops those from extraResources). The bundle's one
 * `require("node-pty")` is pointed there.
 */
function stageDaemon() {
  const target = join(root, 'out', 'daemon-runtime');
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  const bundle = readFileSync(join(root, 'out', 'daemon', 'vtermd.js'), 'utf8');
  const parts = bundle.split('require("node-pty")');
  if (parts.length !== 2) throw new Error('vtermd.js: expected exactly one require("node-pty")');
  writeFileSync(join(target, 'vtermd.js'), parts.join('require("./pty")'));
  const pty = join(root, 'node_modules', 'node-pty');
  const to = join(target, 'pty');
  for (const part of ['package.json', 'LICENSE', 'lib', join('prebuilds', 'darwin-arm64')])
    cpSync(join(pty, part), join(to, part), {
      recursive: true,
      filter: (path) => !path.endsWith('.test.js') && !path.endsWith('.map'),
    });
}

await stageNode();
stageDaemon();

const expectedFuses = (inspectorOn) => ({
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: inspectorOn,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});

async function verify(app, inspectorOn, signed, updatable) {
  const resources = join(app, 'Contents', 'Resources');
  const unpacked = join(resources, 'app.asar.unpacked');
  const executable = join(app, 'Contents', 'MacOS', 'vTerminal');
  const executables = [
    executable,
    join(resources, 'daemon', 'pty', 'prebuilds', 'darwin-arm64', 'spawn-helper'),
    join(resources, 'runtime', 'node'),
    join(unpacked, 'node_modules', '@vscode', 'ripgrep-darwin-arm64', 'bin', 'rg'),
  ];
  const files = [
    join(resources, 'daemon', 'pty', 'prebuilds', 'darwin-arm64', 'pty.node'),
    join(resources, 'daemon', 'vtermd.js'),
    join(resources, 'native', 'vtnative.node'),
    join(resources, 'shell-integration', 'zsh', '.zshenv'),
    join(resources, 'shell-integration', 'zsh', 'vterm-integration.zsh'),
  ];
  for (const file of [...files, ...executables]) {
    if (!existsSync(file)) throw new Error(`missing in package: ${file}`);
  }
  for (const file of executables) accessSync(file, constants.X_OK);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  // codesign prints its details on stderr.
  const info = execFileSync('/bin/sh', ['-c', 'codesign -dv --verbose=4 "$1" 2>&1', 'sh', app], {
    encoding: 'utf8',
  });
  if (!/flags=0x[0-9a-f]*\([^)]*runtime[^)]*\)/.test(info))
    throw new Error(`hardened runtime missing: ${app}\n${info}`);
  const entitlements = execFileSync(
    '/bin/sh',
    ['-c', 'codesign -d --entitlements - --xml "$1" 2>/dev/null', 'sh', app],
    { encoding: 'utf8' },
  );
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.disable-library-validation',
  ]) {
    if (!entitlements.includes(key)) throw new Error(`entitlement ${key} missing: ${app}`);
  }
  for (const forbidden of [
    'com.apple.security.get-task-allow',
    'com.apple.security.cs.allow-dyld-environment-variables',
    'com.apple.security.cs.allow-unsigned-executable-memory',
  ]) {
    if (entitlements.includes(forbidden)) throw new Error(`unexpected entitlement ${forbidden}`);
  }
  if (signed) {
    // Every piece is signed with the certificate; the app's requirement names its root.
    for (const code of [app, ...executables]) {
      const details = execFileSync(
        '/bin/sh',
        ['-c', 'codesign -dv --verbose=2 "$1" 2>&1', 'sh', code],
        {
          encoding: 'utf8',
        },
      );
      if (!details.split('\n').includes(`Authority=${CERT_NAME}`))
        throw new Error(`not signed by "${CERT_NAME}": ${code}\n${details}`);
    }
    const requirement = execFileSync(
      '/bin/sh',
      ['-c', 'codesign -d -r- "$1" 2>/dev/null', 'sh', app],
      { encoding: 'utf8' },
    ).trim();
    if (requirement !== `designated => ${designatedRequirement()}`)
      throw new Error(`unexpected designated requirement: ${requirement}`);
    // What Squirrel.Mac checks an update against: the requirement holds for the whole bundle.
    execFileSync(
      'codesign',
      ['--verify', '--deep', '--strict', `-R=${designatedRequirement()}`, app],
      {
        stdio: 'inherit',
      },
    );
  } else if (!info.includes('Signature=adhoc')) {
    throw new Error(`expected an ad-hoc signature: ${app}\n${info}`);
  }
  const updateConfig = join(resources, 'app-update.yml');
  if (updatable) {
    const text = existsSync(updateConfig) ? readFileSync(updateConfig, 'utf8') : '';
    for (const line of [
      'provider: github',
      `owner: ${base.publish.owner}`,
      `repo: ${base.publish.repo}`,
    ])
      if (!text.split('\n').includes(line))
        throw new Error(`app-update.yml: "${line}" missing\n${text}`);
  } else if (existsSync(updateConfig)) {
    throw new Error(`app-update.yml in a build that cannot update itself: ${app}`);
  }
  const wire = await getCurrentFuseWire(executable);
  for (const [fuse, on] of Object.entries(expectedFuses(inspectorOn))) {
    const state = wire[fuse];
    if (state !== (on ? FuseState.ENABLE : FuseState.DISABLE))
      throw new Error(`fuse ${FuseV1Options[fuse]} is ${state}, expected ${on ? 'on' : 'off'}`);
  }
  console.log(
    info
      .split('\n')
      .filter((line) => /^(Identifier|Signature|CodeDirectory)/.test(line))
      .join('\n'),
  );
  console.log(
    `packaged: ${app} (inspector ${inspectorOn ? 'on — test build' : 'off'}, ` +
      `${signed ? `signed by "${CERT_NAME}"` : 'ad-hoc signed'}, ` +
      `${updatable ? 'updates itself' : 'no self-update'})`,
  );
}

/** The update files electron-updater reads from a GitHub Release. */
function verifyUpdateFiles() {
  const name = `vTerminal-${version}-mac-arm64.zip`;
  for (const file of [name, `${name}.blockmap`, 'latest-mac.yml'])
    if (!existsSync(join(root, 'dist', file))) throw new Error(`missing: dist/${file}`);
  const latest = readFileSync(join(root, 'dist', 'latest-mac.yml'), 'utf8');
  if (!latest.includes(`version: ${version}`) || !latest.includes(`url: ${name}`))
    throw new Error(`dist/latest-mac.yml does not describe ${name}:\n${latest}`);
  console.log(`update files: dist/${name}, its .blockmap, dist/latest-mac.yml`);
}

await withSigningIdentity(async (identity) => {
  if (identity === null && process.env.VTERM_REQUIRE_SIGNING === '1')
    throw new Error(
      'VTERM_REQUIRE_SIGNING=1 but no signing keychain: a release must be signed with the ' +
        '"vTerminal" certificate or installed copies cannot update to it (docs/RELEASING.md)',
    );
  if (identity === null) {
    console.log('no signing certificate (~/.vterminal-signing): ad-hoc signature, no self-update');
  } else {
    process.env.VTERM_SIGNING_IDENTITY = identity;
    process.env.VTERM_SIGNING_REQUIREMENT = designatedRequirement();
  }
  const signed = identity !== null;
  // electron-builder normalises (mutates) the config it gets: each build gets its own copy. The
  // test build never updates itself (smoke and perf stay offline).
  const release = { ...structuredClone(base), ...(signed ? {} : { publish: null }) };
  const inspectable = {
    ...structuredClone(base),
    publish: null,
    directories: { ...base.directories, output: 'dist/inspectable' },
    electronFuses: { ...base.electronFuses, enableNodeCliInspectArguments: true },
  };
  const zip = signed;
  if (zip && existsSync(join(root, 'dist'))) {
    for (const file of readdirSync(join(root, 'dist'), { withFileTypes: true }))
      if (
        file.isFile() &&
        /^(vTerminal-.*-mac-arm64\.zip(\.blockmap)?|latest-mac\.yml)$/.test(file.name)
      )
        rmSync(join(root, 'dist', file.name));
  }
  for (const [config, inspectorOn] of [
    [release, false],
    [inspectable, true],
  ]) {
    // The zip target writes Resources/app-update.yml (the dir target does not).
    const targets = zip && !inspectorOn ? ['zip'] : ['dir'];
    await build({ config, mac: targets, arm64: true, publish: 'never', projectDir: root });
    const app = join(root, config.directories.output, 'mac-arm64', 'vTerminal.app');
    await verify(app, inspectorOn, signed, signed && !inspectorOn);
  }
  if (zip) verifyUpdateFiles();
});
