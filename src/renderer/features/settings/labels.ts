/** Labels of settings, options, sections and groups (with fallbacks for keys without labels). */
import type { MessageKey, Translate } from '@shared/i18n';
import type { SettingKey } from '@shared/settings';
import { keyMessage, type GroupId, type SectionId } from './model';

/** A translation, or null when the dictionary has no such key (the translator echoes the key). */
export function optionalMessage(
  t: Translate,
  key: MessageKey,
  params?: Record<string, string | number>,
): string | null {
  const text = t(key, params);
  return text === key ? null : text;
}

/** "explorer.showHidden" → "Show hidden" (only for keys a track has not labelled yet). */
export function humanize(identifier: string): string {
  const last = identifier.split('.').pop() ?? identifier;
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function settingLabel(t: Translate, key: SettingKey): string {
  return optionalMessage(t, keyMessage(key, 'label')) ?? humanize(key);
}

export function settingHint(t: Translate, key: SettingKey): string | null {
  return optionalMessage(t, keyMessage(key, 'hint'));
}

/** Language names are always written in their own language. */
const NATIVE_NAMES: Readonly<Record<string, string>> = { en: 'English', cs: 'Čeština' };

export function optionLabel(t: Translate, key: SettingKey, value: string | number): string {
  const text = optionalMessage(t, keyMessage(key, `options.${String(value)}`));
  if (text) return text;
  if (key === 'language' && typeof value === 'string' && NATIVE_NAMES[value])
    return NATIVE_NAMES[value];
  return typeof value === 'number' ? String(value) : humanize(value);
}

export function sectionLabel(t: Translate, section: SectionId): string {
  return t(`settings.sections.${section}`);
}

export function groupLabel(t: Translate, group: GroupId): string {
  return t(`settings.groups.${group}`);
}
