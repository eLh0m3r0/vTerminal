import * as v from '../../schema';
import type { SettingKey, Settings } from '../../settings';
import { defineService, event, invoke } from '../define';

export interface SettingsSnapshot {
  readonly values: Settings;
  readonly invalidKeys: readonly SettingKey[];
}

export const settingsService = defineService(
  'settings',
  {
    get: invoke().returns<SettingsSnapshot>(),
    /** Writes one key to settings.json (value validated against the key's schema in main). */
    set: invoke(v.string({ max: 200 }), v.unknown()).returns<null>(),
    /** Removes a key from settings.json so its default applies again. */
    reset: invoke(v.string({ max: 200 })).returns<null>(),
  },
  {
    changed: event<[snapshot: SettingsSnapshot]>(),
  },
);
