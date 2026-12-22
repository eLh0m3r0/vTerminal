/**
 * The IPC contract: every channel between renderer and main. Main registers handlers from it
 * (with argument validation + sender checks), the preload builds `window.vterm` from it, and the
 * renderer gets its types from it. Adding a service = one file in ./services + one line here.
 */
import type { ServiceApi } from './define';
import { agentsService } from './services/agents';
import { appService } from './services/app';
import { appearanceService } from './services/appearance';
import { dialogsService } from './services/dialogs';
import { documentsService } from './services/documents';
import { explorerService } from './services/explorer';
import { menusService } from './services/menus';
import { searchService } from './services/search';
import { sessionsService } from './services/sessions';
import { settingsService } from './services/settings';
import { sshService } from './services/ssh';
import { stateService } from './services/state';
import { systemService } from './services/system';
import { updatesService } from './services/updates';
import { usageService } from './services/usage';
import { workspacesService } from './services/workspaces';

export const services = {
  app: appService,
  settings: settingsService,
  state: stateService,
  sessions: sessionsService,
  workspaces: workspacesService,
  dialogs: dialogsService,
  menus: menusService,
  system: systemService,
  ssh: sshService,
  documents: documentsService,
  search: searchService,
  explorer: explorerService,
  agents: agentsService,
  appearance: appearanceService,
  usage: usageService,
  updates: updatesService,
} as const;

export type Services = typeof services;
export type ServiceName = keyof Services;

/** Shape of `window.vterm` exposed by the preload. */
export type VtermBridge = { readonly [K in ServiceName]: ServiceApi<Services[K]> };

export const BRIDGE_KEY = 'vterm';

/**
 * Second preload helper: resolves dropped File objects to paths (webUtils). Every path it
 * resolves is reported to main on {@link FILES_GRANT_CHANNEL} (synchronously, before the
 * renderer can use it), which grants it: a File backed by a real file only exists after the
 * user dropped or picked that file, so page script can never mint such a grant itself.
 */
export const FILES_BRIDGE_KEY = 'vtermFiles';
export interface FilesBridge {
  pathForFile(file: File): string;
}
/** Preload → main only (not part of `window.vterm`): a path the user dropped from Finder. */
export const FILES_GRANT_CHANNEL = 'vterm:files:granted';
