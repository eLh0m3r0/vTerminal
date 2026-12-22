import type { ErrorInfo } from '../../errors';
import type { MessageKey, MessageParams } from '../../i18n';
import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

export interface AppInfo {
  readonly version: string;
  readonly isPackaged: boolean;
  /** App data directory (VTERM_HOME). */
  readonly home: string;
  /** The user's home directory (for "~" display and path resolution). */
  readonly userHome: string;
  /** macOS preferred languages (BCP 47), most preferred first. */
  readonly systemLanguages: readonly string[];
  readonly fullscreen: boolean;
  /** macOS appearance as resolved by Electron (follows the OS when the setting is "system"). */
  readonly darkAppearance: boolean;
}

/** A user-visible message produced in main; the renderer localises it. */
export interface Notice {
  readonly id: string;
  readonly level: 'info' | 'warning' | 'error';
  readonly key: MessageKey;
  readonly params?: MessageParams;
  /**
   * The failure behind the notice: the renderer puts its localised reason into `{message}`
   * and shows the raw message as secondary detail (@shared/errors).
   */
  readonly error?: ErrorInfo;
  /** Stays until dismissed (info and warnings otherwise leave after a few seconds). */
  readonly sticky?: boolean;
  /** A button that runs a `scope: 'main'` command (e.g. "Restart to Update"). */
  readonly action?: { readonly key: MessageKey; readonly command: string };
}

export const appService = defineService(
  'app',
  {
    getInfo: invoke().returns<AppInfo>(),
    /** Runs a `scope: 'main'` command (quit, open settings file, …). */
    runCommand: invoke(v.string({ max: 100 })).returns<null>(),
    takeNotices: invoke().returns<Notice[]>(),
    /** Renderer diagnostics go to the local main log (never anywhere else). */
    log: send(v.oneOf(['info', 'warn', 'error']), v.string({ max: 8000 })),
  },
  {
    /** A menu item for a renderer command was chosen. */
    command: event<[commandId: string]>(),
    fullscreen: event<[fullscreen: boolean]>(),
    appearance: event<[dark: boolean]>(),
    notice: event<[notice: Notice]>(),
  },
);
