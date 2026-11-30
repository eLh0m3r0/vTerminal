/**
 * Bundles the daemon once per test run with the same script the app build uses, so integration
 * tests exercise the identical artefact as a real process.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

export default function setup(): void {
  execFileSync(
    process.execPath,
    [resolve('scripts/build-daemon.mjs'), resolve('out/test-daemon/vtermd.cjs')],
    {
      stdio: 'inherit',
    },
  );
}
