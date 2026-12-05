/**
 * settings.json: flat dotted keys, human-editable, only explicitly set keys are stored.
 * Unknown keys are preserved on write. Each feature group defines its keys in ./definitions
 * (one line per group below).
 */
import { migrateDocument, type JsonObject, type Migration } from '../persistence/migrate';
import type { Infer } from '../schema';
import { parse } from '../schema';
import type { SettingDefinition } from './define';
import { agentSettings } from './definitions/agents';
import { appearanceSettings } from './definitions/appearance';
import { editorSettings } from './definitions/editor';
import { explorerSettings } from './definitions/explorer';
import { generalSettings } from './definitions/general';
import { keybindingSettings } from './definitions/keybindings';
import { savedCommandSettings } from './definitions/savedCommands';
import { sessionSettings } from './definitions/sessions';
import { sshSettings } from './definitions/ssh';
import { terminalSettings } from './definitions/terminal';
import { usageSettings } from './definitions/usage';

export const settingDefinitions = {
  ...generalSettings,
  ...appearanceSettings,
  ...terminalSettings,
  ...editorSettings,
  ...sessionSettings,
  ...keybindingSettings,
  ...savedCommandSettings,
  ...sshSettings,
  ...explorerSettings,
  ...agentSettings,
  ...usageSettings,
};

export type SettingKey = keyof typeof settingDefinitions;
export type Settings = {
  readonly [K in SettingKey]: Infer<(typeof settingDefinitions)[K]['schema']>;
};

export const SETTINGS_VERSION = 1;
export const settingsMigrations: Readonly<Record<number, Migration>> = {};

export const SETTING_KEYS = Object.keys(settingDefinitions) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(settingDefinitions, key);
}

export function defaultSettings(): Settings {
  const out: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) out[key] = settingDefinitions[key].default;
  return out as Settings;
}

export interface ResolvedSettings {
  readonly values: Settings;
  /** Known keys whose stored value was invalid (the default is used instead). */
  readonly invalidKeys: readonly SettingKey[];
  /** Keys this version does not know; kept untouched in the file. */
  readonly unknownKeys: readonly string[];
}

/** Resolves a (migrated) settings document into typed values with per-key fallback. */
export function resolveSettings(doc: JsonObject): ResolvedSettings {
  const values: Record<string, unknown> = { ...defaultSettings() };
  const invalidKeys: SettingKey[] = [];
  const unknownKeys: string[] = [];
  for (const [key, raw] of Object.entries(doc)) {
    if (key === 'version') continue;
    if (!isSettingKey(key)) {
      unknownKeys.push(key);
      continue;
    }
    const definition: SettingDefinition<unknown> = settingDefinitions[key];
    const result = parse(definition.schema, raw);
    if (result.ok) values[key] = result.value;
    else invalidKeys.push(key);
  }
  return { values: values as Settings, invalidKeys, unknownKeys };
}

export type SettingsLoadResult =
  | {
      readonly kind: 'ok';
      readonly doc: JsonObject;
      readonly resolved: ResolvedSettings;
      readonly migrated: boolean;
    }
  | { readonly kind: 'newer'; readonly doc: JsonObject; readonly resolved: ResolvedSettings }
  | { readonly kind: 'invalid'; readonly reason: string };

/**
 * Interprets parsed settings JSON. A file without `version` is treated as current (hand-written).
 * A file from a newer version is used best-effort and never rewritten by this version.
 */
export function loadSettingsDocument(value: unknown): SettingsLoadResult {
  const result = migrateDocument(value, {
    currentVersion: SETTINGS_VERSION,
    migrations: settingsMigrations,
    versionWhenMissing: SETTINGS_VERSION,
  });
  if (result.kind === 'invalid') return result;
  if (result.kind === 'newer') {
    const doc = value as JsonObject;
    return { kind: 'newer', doc, resolved: resolveSettings(doc) };
  }
  return {
    kind: 'ok',
    doc: result.doc,
    resolved: resolveSettings(result.doc),
    migrated: result.fromVersion !== SETTINGS_VERSION,
  };
}
