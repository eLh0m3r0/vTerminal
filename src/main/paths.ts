import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { app } from 'electron';
import { homeLayout, type HomeLayout } from '@shared/protocol/paths';

/**
 * App data directory: `VTERM_HOME` when set (tests, side-by-side installs), else
 * ~/Library/Application Support/vTerminal — and for a development build (`npm run dev`, an
 * unpackaged app) …/vTerminal-dev, so that it never shares the installed app's session service
 * or state. Must be called before app `ready`.
 */
export function defaultHome(packaged: boolean): string {
  return join(
    homedir(),
    'Library',
    'Application Support',
    packaged ? 'vTerminal' : 'vTerminal-dev',
  );
}

export function resolveHome(
  env: NodeJS.ProcessEnv = process.env,
  packaged: boolean = app.isPackaged,
): HomeLayout {
  const override = env.VTERM_HOME;
  const home =
    override !== undefined && override !== ''
      ? isAbsolute(override)
        ? override
        : resolve(override)
      : defaultHome(packaged);
  const layout = homeLayout(home);
  mkdirSync(layout.home, { recursive: true, mode: 0o700 });
  mkdirSync(layout.logsDir, { recursive: true, mode: 0o700 });
  return layout;
}

/** Files that ship with the app: in the repo during development, in Resources when packaged. */
export interface AppResources {
  /**
   * The daemon's runtime: the bundled official Node.js in the package, null in development
   * (the Electron binary in node mode runs it there; the release build has that fuse off).
   */
  readonly daemonRuntime: string | null;
  readonly daemonScript: string;
  readonly nativeAddon: string;
  readonly shellIntegrationDir: string;
  readonly claudeStatusHook: string;
  readonly rendererDir: string;
  readonly preloadScript: string;
}

export function appResources(): AppResources {
  const appPath = app.getAppPath();
  const resources = app.isPackaged ? process.resourcesPath : join(appPath, 'resources');
  return {
    // Self-contained bundle (scripts/build-daemon.mjs); packaged next to its node-pty in
    // Resources/daemon, run by Resources/runtime/node (see electron-builder.config.cjs).
    daemonRuntime: app.isPackaged ? join(resources, 'runtime', 'node') : null,
    daemonScript: app.isPackaged
      ? join(resources, 'daemon', 'vtermd.js')
      : join(appPath, 'out', 'daemon', 'vtermd.js'),
    nativeAddon: app.isPackaged
      ? join(resources, 'native', 'vtnative.node')
      : join(appPath, 'native', 'vtnative', 'build', 'Release', 'vtnative.node'),
    shellIntegrationDir: join(resources, 'shell-integration'),
    claudeStatusHook: join(resources, 'claude-status-hook.sh'),
    rendererDir: join(appPath, 'out', 'renderer'),
    preloadScript: join(appPath, 'out', 'preload', 'index.js'),
  };
}
