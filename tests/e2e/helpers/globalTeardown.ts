import { rmSync } from 'node:fs';
import { strayTestDaemons } from './app';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Fails the run if any test daemon survived (a test that timed out never reaches its `finally`),
 * after ending it — SIGTERM lets it end its sessions, SIGKILL is the fallback — and removing its home.
 */
export default async function globalTeardown(): Promise<void> {
  // Only daemons of this run (homes tagged /tmp/vte-<run>-*): other checkouts may be testing now.
  const stray = strayTestDaemons();
  for (const { pid } of stray) process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (stray.some(({ pid }) => alive(pid)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  for (const { pid, home } of stray) {
    if (alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(home, { recursive: true, force: true });
  }
  if (stray.length > 0) {
    throw new Error(
      `stray test daemons were running: ${stray.map(({ pid, home }) => `${pid} (${home})`).join(', ')}`,
    );
  }
}
