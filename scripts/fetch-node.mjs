// The session daemon's runtime in the packaged app: an official Node.js build, pinned by
// version *and* SHA-256 (the hash below was taken from nodejs.org's SHASUMS256.txt; the
// download is checked against it, and against the live SHASUMS256.txt when that is reachable).
// Downloaded once into node_modules/.cache, then `bin/node` (stripped of local symbols) and the
// licence are staged into out/runtime/ for electron-builder, which signs the binary (ad-hoc, or
// with the release certificate: scripts/signing) with the hardened runtime like every other
// executable of the app.
//
// Usage: node scripts/fetch-node.mjs   (called by scripts/package.mjs)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NODE_VERSION = '24.14.1';
const ARCHIVE = `node-v${NODE_VERSION}-darwin-arm64.tar.gz`;
const PINNED_SHA256 = '25495ff85bd89e2d8a24d88566d7e2f827c6b0d3d872b2cebf75371f93fcb1fe';
const BASE = `https://nodejs.org/dist/v${NODE_VERSION}`;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(root, 'node_modules', '.cache', 'vterminal-node');
const out = join(root, 'out', 'runtime');

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function stageNode() {
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, ARCHIVE);
  if (!existsSync(archive) || sha256(readFileSync(archive)) !== PINNED_SHA256) {
    const data = await download(`${BASE}/${ARCHIVE}`);
    if (sha256(data) !== PINNED_SHA256)
      throw new Error(`${ARCHIVE}: SHA-256 does not match the pinned value`);
    writeFileSync(`${archive}.part`, data);
    renameSync(`${archive}.part`, archive);
  }
  // Cross-check with the published list when online (the pinned hash is authoritative offline).
  try {
    const sums = (await download(`${BASE}/SHASUMS256.txt`)).toString('utf8');
    const line = sums.split('\n').find((entry) => entry.endsWith(`  ${ARCHIVE}`));
    if (!line?.startsWith(`${PINNED_SHA256}  `))
      throw new Error(`${ARCHIVE}: SHASUMS256.txt disagrees with the pinned SHA-256`);
  } catch (error) {
    if (error instanceof Error && error.message.includes('disagrees')) throw error;
    console.warn(`fetch-node: SHASUMS256.txt not reachable (${String(error)}); pinned hash used`);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const folder = `node-v${NODE_VERSION}-darwin-arm64`;
  execFileSync('tar', [
    '-xzf',
    archive,
    '-C',
    out,
    '--strip-components',
    '1',
    `${folder}/bin/node`,
    `${folder}/LICENSE`,
  ]);
  renameSync(join(out, 'bin', 'node'), join(out, 'node'));
  rmSync(join(out, 'bin'), { recursive: true });
  // Local symbols only. Stripping invalidates the official signature (arm64 refuses to run
  // unsigned code), so it is re-signed ad-hoc here; electron-builder signs it again in the app.
  execFileSync('strip', ['-x', join(out, 'node')]);
  execFileSync('codesign', [
    '--force',
    '--sign',
    '-',
    '--options',
    'runtime',
    '--entitlements',
    join(root, 'build', 'entitlements.node.plist'),
    join(out, 'node'),
  ]);
  const version = execFileSync(join(out, 'node'), ['--version'], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
  }).trim();
  if (version !== `v${NODE_VERSION}`) throw new Error(`staged node reports ${version}`);
  return join(out, 'node');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(`staged ${await stageNode()}`);
}
