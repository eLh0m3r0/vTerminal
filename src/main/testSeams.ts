/**
 * The only test seams in shipped code, in one place. They are inert unless the E2E harness sets
 * `VTERM_E2E=1` **and** the app runs unpackaged (a built-but-unpackaged dev app, i.e. `out/`);
 * a packaged vTerminal.app ignores every one of them, whatever its environment says.
 *
 * - `VTERM_TRASH_DIR`: "Move to Trash" moves items into this directory (under a free name)
 *   instead of the user's real Trash, so tests can assert what was trashed and never touch it.
 * - `VTERM_NATIVE_ADDON`: the vtnative binary main and the daemon load instead of the app's, so
 *   a test can show what an outdated addon looks like.
 * - `VTERM_E2E_HIDDEN=1`: the window is never shown or focused, the app has no Dock icon and is
 *   not in ⌘-Tab, and background throttling is off so the page still renders, runs its timers
 *   and reports itself visible — screenshot and iteration runs do not disturb whoever works on
 *   the Mac. Playwright's screenshots of the hidden window are pixel-identical to visible ones.
 *
 * Everything else tests need is done test-side (Playwright `app.evaluate` stubs for native
 * dialogs, menus and `webContents.startDrag`), never through hooks compiled into the app.
 * `VTERM_HOME` and `VTERM_SSH_CONFIG` are configuration overrides, not seams (SPEC §6/§7).
 */
import { mkdir, readdir, rename } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { copyName, nameSet } from '@shared/explorer/names';

export interface TestSeams {
  /** Replacement for the real Trash (resolves with where the item went), or null. */
  readonly trashItem: ((path: string) => Promise<string | null>) | null;
  /** Absolute path of the vtnative binary to load instead of the app's, or null. */
  readonly nativeAddon: string | null;
  /** Keep the window invisible (never shown, focused, or in the Dock). */
  readonly hiddenWindow: boolean;
}

export function testSeams(env: NodeJS.ProcessEnv, isPackaged: boolean): TestSeams {
  const enabled = env.VTERM_E2E === '1' && !isPackaged;
  const trashDir = enabled ? (env.VTERM_TRASH_DIR ?? '') : '';
  const nativeAddon = enabled ? (env.VTERM_NATIVE_ADDON ?? '') : '';
  return {
    trashItem: trashDir.startsWith('/')
      ? async (path) => {
          await mkdir(trashDir, { recursive: true });
          const taken = nameSet(await readdir(trashDir));
          const name = basename(path);
          const target = join(trashDir, taken(name) ? copyName(name, false, taken) : name);
          await rename(path, target);
          return target;
        }
      : null,
    nativeAddon: nativeAddon.startsWith('/') ? nativeAddon : null,
    hiddenWindow: enabled && env.VTERM_E2E_HIDDEN === '1',
  };
}
