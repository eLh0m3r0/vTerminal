/**
 * The updater behind ./controller.ts: electron-updater's MacUpdater reads the feed named in
 * Resources/app-update.yml (written by electron-builder, sealed by the app's signature: GitHub
 * Releases of the public repository — no runtime override exists), downloads the zip, checks its
 * SHA-512 from latest-mac.yml and hands it to Squirrel.Mac, which accepts it only when its code
 * signature satisfies this app's designated requirement (vTerminal's certificate), then installs
 * it after the app quits.
 *
 * Loaded on the first check, never at startup. Main-process requests only, in electron-updater's
 * own session: HTTPS to GitHub (github.com and its download hosts); plain HTTP is refused except
 * to the loopback feed of a local update test build.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { autoUpdater as nativeUpdater, session } from 'electron';
import type * as ElectronUpdater from 'electron-updater';
import type { AppUpdater, UpdateDownloadedEvent } from 'electron-updater';
import type { Logger } from '../../log';
import type { BackendEvents, UpdateBackend } from './controller';

/** Why this packaged build cannot update itself, or null when it can. */
export function updateAvailability(
  isPackaged: boolean,
  resourcesPath: string,
): 'development' | 'unsigned' | null {
  if (!isPackaged) return 'development';
  // scripts/package.mjs writes it only into release builds signed with the certificate.
  return existsSync(join(resourcesPath, 'app-update.yml')) ? null : 'unsigned';
}

/** Requests electron-updater may make: HTTPS anywhere GitHub redirects, HTTP to loopback only. */
export function isAllowedUpdateRequest(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  return (
    parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
  );
}

async function loadAutoUpdater(): Promise<AppUpdater> {
  // CommonJS with a lazily defined `autoUpdater`: a dynamic import may only expose it on default.
  const module = (await import('electron-updater')) as typeof ElectronUpdater & {
    readonly default?: typeof ElectronUpdater;
  };
  const updater = module.default?.autoUpdater ?? module.autoUpdater;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above
  if (!updater) throw new Error('electron-updater did not load');
  return updater;
}

export async function loadElectronUpdater(
  logger: Logger,
  events: BackendEvents,
): Promise<UpdateBackend> {
  // The partition electron-updater uses for its requests (its NET_SESSION_NAME).
  session
    .fromPartition('electron-updater', { cache: false })
    .webRequest.onBeforeRequest((details, callback) => {
      const allowed = isAllowedUpdateRequest(details.url);
      if (!allowed) logger.warn('updater: blocked request', { url: details.url.slice(0, 200) });
      callback({ cancel: !allowed });
    });
  const updater = await loadAutoUpdater();
  updater.logger = {
    info: (message?: unknown) => {
      logger.info(`updater: ${String(message)}`);
    },
    warn: (message?: unknown) => {
      logger.warn(`updater: ${String(message)}`);
    },
    error: (message?: unknown) => {
      logger.error(`updater: ${String(message)}`);
    },
    debug: () => {
      // Its debug lines (proxy server details) are noise in the app log.
    },
  };
  updater.autoDownload = true;
  // Ignored "Restart to Update": Squirrel.Mac installs the staged update when vTerminal quits.
  updater.autoInstallOnAppQuit = true;
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.fullChangelog = false;

  let downloaded: string | null = null;
  updater.on('update-available', (info) => {
    events.downloading(info.version);
  });
  updater.on('download-progress', (progress) => {
    events.progress(progress.percent);
  });
  updater.on('update-downloaded', (event: UpdateDownloadedEvent) => {
    downloaded = event.version;
  });
  // Ready only once Squirrel.Mac has the update: it verified the signature and staged it.
  nativeUpdater.on('update-downloaded', () => {
    if (downloaded !== null) events.ready(downloaded);
  });
  updater.on('error', (error: Error) => {
    events.error(error);
  });

  return {
    async check() {
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) return null;
      // Download failures arrive as `error` events too; the promise must not go unhandled.
      result.downloadPromise?.catch(() => undefined);
      return result.updateInfo.version;
    },
    quitAndInstall() {
      // Not silent (irrelevant on macOS); start the new version afterwards.
      updater.quitAndInstall(false, true);
    },
  };
}
