// Keeps native/vtnative/build/Release/vtnative.node in step with its sources, so pulling a change
// that adds an addon function never leaves a checkout with a stale binary ("does not export the
// expected functions"). Used by postinstall (always rebuilds: `npm ci` stays the full reset) and
// before `npm run build`, `dev` and `test` (rebuilds only when needed; e2e, check, package and
// screenshots go through build).
//
// Staleness is decided by content, not by mtimes: a SHA-256 of the sources (every *.c, *.m, *.h
// and binding.gyp, names included) is stored next to the binary after a successful build, and the
// binary counts as current only while that stamp matches. Mtimes would miss sources restored with
// older times (git stash/checkout of an older state, cp -p, tar, rsync) and rebuild for a mere
// touch; hashing the few kilobytes takes about a millisecond. No network is involved.
//
// Usage: node scripts/ensure-native.mjs [--force]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the addon lives in this checkout. */
export const defaultLayout = {
  sourceDir: join(root, 'native', 'vtnative'),
  binary: join(root, 'native', 'vtnative', 'build', 'Release', 'vtnative.node'),
  stamp: join(root, 'native', 'vtnative', 'build', 'Release', 'vtnative.node.sha256'),
};

const SOURCE = /\.(c|m|h)$|^binding\.gyp$/;

/** SHA-256 over the addon's sources: sorted names and contents. */
export function sourceHash(sourceDir) {
  const hash = createHash('sha256');
  const names = readdirSync(sourceDir)
    .filter((name) => SOURCE.test(name))
    .sort();
  for (const name of names) {
    const content = readFileSync(join(sourceDir, name));
    hash.update(`${name}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest('hex');
}

/** Why the binary must be (re)built, or null when it matches its sources. */
export function staleReason(layout, hash = sourceHash(layout.sourceDir)) {
  if (!existsSync(layout.binary)) return 'not built yet';
  let stamp;
  try {
    stamp = readFileSync(layout.stamp, 'utf8').trim();
  } catch {
    return 'no build stamp';
  }
  return stamp === hash ? null : 'sources changed';
}

/** Builds with node-gyp from node_modules (Command Line Tools, no network); true on success. */
export function nodeGypBuild(sourceDir) {
  const nodeGyp = join(root, 'node_modules', '.bin', 'node-gyp');
  const result = spawnSync(nodeGyp, ['rebuild', '--release'], { cwd: sourceDir, stdio: 'inherit' });
  return result.status === 0;
}

/**
 * Rebuilds the addon when it is missing or stale (always with `force`) and records the stamp.
 * Returns whether it built; throws when the build fails (no stamp is written then).
 */
export function ensureNative({
  layout = defaultLayout,
  force = false,
  build = nodeGypBuild,
  log = (line) => console.log(line),
} = {}) {
  const hash = sourceHash(layout.sourceDir);
  const reason = force ? 'requested' : staleReason(layout, hash);
  if (reason === null) return false;
  log(`native/vtnative: building (${reason})`);
  if (!build(layout.sourceDir)) throw new Error('building native/vtnative failed');
  const temp = `${layout.stamp}.tmp`;
  writeFileSync(temp, `${hash}\n`);
  renameSync(temp, layout.stamp);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    ensureNative({ force: process.argv.includes('--force') });
  } catch (error) {
    console.error(`ensure-native: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
