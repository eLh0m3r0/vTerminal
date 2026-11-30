// Builds two ad-hoc signed arm64 apps (electron-builder dir target) and verifies both:
//
//   dist/mac-arm64/vTerminal.app               release: inspector fuse off, hardened runtime
//   dist/inspectable/mac-arm64/vTerminal.app   test build: the same with the inspector fuse on,
//                                              for Playwright's _electron driver (smoke, perf)
//
// Checks: code signature (deep, strict), hardened runtime flag and entitlements, the fuse wire,
// unpacked native binaries and their executable bits.
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fuses from '@electron/fuses';
import { build } from 'electron-builder';
import { stageNode } from './fetch-node.mjs';

const { FuseV1Options, getCurrentFuseWire } = fuses;
// The fuse wire stores ASCII '0' / '1' (@electron/fuses FuseState, not exported by its index).
const FuseState = { DISABLE: 48, ENABLE: 49 };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = (await import(join(root, 'electron-builder.config.cjs'))).default;
// electron-builder normalises (mutates) the config it gets: each build gets its own copy.
const release = structuredClone(base);
const inspectable = {
  ...structuredClone(base),
  directories: { ...base.directories, output: 'dist/inspectable' },
  electronFuses: { ...base.electronFuses, enableNodeCliInspectArguments: true },
};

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

async function verify(app, inspectorOn) {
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
  console.log(`packaged: ${app} (inspector ${inspectorOn ? 'on — test build' : 'off'})`);
}

for (const [config, inspectorOn] of [
  [release, false],
  [inspectable, true],
]) {
  await build({ config, mac: ['dir'], arm64: true, publish: 'never', projectDir: root });
  const app = join(root, config.directories.output, 'mac-arm64', 'vTerminal.app');
  await verify(app, inspectorOn);
}
