// Bundles the session daemon into one self-contained CommonJS file. It runs on the bundled
// Node.js in the package (scripts/package.mjs stages it) and in Electron's node mode during
// development, and must not share chunks with the main bundle.
// Usage: node scripts/build-daemon.mjs [outfile]   (default: out/daemon/vtermd.js)
import { build } from 'esbuild';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, process.argv[2] ?? 'out/daemon/vtermd.js');

await build({
  entryPoints: [join(root, 'src/daemon/main.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['node-pty'],
  alias: { '@shared': join(root, 'src/shared') },
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'warning',
});
