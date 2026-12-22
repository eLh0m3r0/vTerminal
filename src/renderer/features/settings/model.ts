/**
 * Declarative settings descriptor: which section, group and control each setting gets. The UI is
 * generated from the settings registry (@shared/settings) — a key without an entry here still
 * appears, in the section of its prefix and with a control derived from its schema — so a new
 * setting needs at most one line below plus its label in the `settings.keys` dictionaries (a
 * unit test lists keys without a label).
 */
import type { MessageKey } from '@shared/i18n';
import type { SchemaMeta } from '@shared/schema';
import {
  defaultSettings,
  SETTING_KEYS,
  settingDefinitions,
  type SettingKey,
} from '@shared/settings';

export const SECTIONS = [
  'general',
  'appearance',
  'terminal',
  'savedCommands',
  'editor',
  'explorer',
  'ssh',
  'keybindings',
  'agents',
  'sessions',
  'privacy',
  'other',
] as const;
export type SectionId = (typeof SECTIONS)[number];

export const GROUPS = [
  'language',
  'interface',
  'themes',
  'color',
  'typography',
  'layout',
  'panes',
  'window',
  'workspaceColors',
  'font',
  'cursor',
  'input',
  'shell',
  'rendering',
  'editing',
  'display',
  'files',
  'git',
  'connection',
  'updates',
  'detection',
  'notifications',
  'usage',
  'quit',
  'closing',
  'other',
] as const;
export type GroupId = (typeof GROUPS)[number];

/** Settings key prefix → section, for keys without an explicit entry (other tracks' keys). */
const PREFIX_SECTIONS: Readonly<Record<string, SectionId>> = {
  appearance: 'appearance',
  statusBar: 'appearance',
  terminal: 'terminal',
  editor: 'editor',
  preview: 'editor',
  markdown: 'editor',
  diff: 'editor',
  search: 'editor',
  quickOpen: 'editor',
  files: 'editor',
  explorer: 'explorer',
  git: 'explorer',
  ssh: 'ssh',
  sftp: 'ssh',
  remote: 'ssh',
  agents: 'agents',
  notifications: 'agents',
  usage: 'agents',
  sessions: 'sessions',
  keybindings: 'keybindings',
  language: 'general',
  updates: 'general',
};

export type UnitKey = 'seconds' | 'points' | 'lines' | 'pixels';

export type ControlSpec =
  | { readonly kind: 'toggle' }
  | { readonly kind: 'choice'; readonly style: 'segmented' | 'select' }
  | { readonly kind: 'number'; readonly step: number; readonly unit?: UnitKey }
  /** Small / Default / Large presets plus the exact size (Settings › Appearance › Interface). */
  | { readonly kind: 'uiSize' }
  | {
      readonly kind: 'slider';
      readonly step: number;
      readonly format: 'percent' | 'times' | 'ratio';
    }
  | { readonly kind: 'text'; readonly mono?: boolean; readonly placeholder?: string }
  | { readonly kind: 'font'; readonly mono: boolean }
  | { readonly kind: 'color' }
  | { readonly kind: 'list' }
  | { readonly kind: 'json' }
  /** Rendered by a dedicated panel (themes, keybindings); the row itself is not shown. */
  | { readonly kind: 'panel'; readonly panel: PanelId };

export type PanelId =
  | 'themes'
  | 'workspaceColors'
  | 'keybindings'
  | 'notificationsInfo'
  | 'privacy'
  | 'settingsFile'
  | 'claudeBridge'
  | 'savedCommands'
  | 'updates';

export interface RowSpec {
  readonly section?: SectionId;
  readonly group?: GroupId;
  readonly control?: ControlSpec;
  /** Disabled (shown dimmed) while this boolean setting is off. */
  readonly dependsOn?: SettingKey;
}

const toggle = { kind: 'toggle' } as const;
const segmented = { kind: 'choice', style: 'segmented' } as const;
const select = { kind: 'choice', style: 'select' } as const;
const themesPanel = { kind: 'panel', panel: 'themes' } as const;

/** One line per setting (order = display order within its group). */
export const SETTING_ROWS: Readonly<Partial<Record<SettingKey, RowSpec>>> = {
  language: { section: 'general', group: 'language', control: segmented },
  'updates.automatic': { group: 'updates', control: toggle },
  'appearance.colorScheme': { group: 'themes', control: segmented },
  'appearance.darkTheme': { group: 'themes', control: themesPanel },
  'appearance.lightTheme': { group: 'themes', control: themesPanel },
  'appearance.customThemes': { group: 'themes', control: themesPanel },
  'appearance.accentColor': { group: 'color', control: { kind: 'color' } },
  'appearance.uiFontFamily': { group: 'typography', control: { kind: 'font', mono: false } },
  'appearance.uiFontSize': { group: 'interface', control: { kind: 'uiSize' } },
  'appearance.density': { group: 'layout', control: segmented },
  'appearance.tabBarVisibility': { group: 'layout', control: segmented },
  'appearance.tabBarPosition': { group: 'layout', control: segmented },
  'appearance.workspacesSide': { group: 'layout', control: segmented },
  'statusBar.visible': { section: 'appearance', group: 'layout', control: toggle },
  'appearance.scrollbars': { group: 'layout', control: segmented },
  'appearance.actionBar': { group: 'layout', control: toggle },
  'appearance.workspaceBranch': { group: 'layout', control: toggle },
  'appearance.paneHeader': { group: 'panes', control: segmented },
  'appearance.inactivePaneDimming': { group: 'panes', control: { kind: 'slider', step: 0.05, format: 'percent' } },
  'workbench.minSplitWidth': { section: 'appearance', group: 'panes', control: { kind: 'number', step: 20, unit: 'pixels' } },
  'appearance.vibrancy': { group: 'window', control: toggle },
  'appearance.windowOpacity': { group: 'window', control: { kind: 'slider', step: 0.05, format: 'percent' } },
  'terminal.fontFamily': { group: 'font', control: { kind: 'font', mono: true } },
  'terminal.fontSize': { group: 'font', control: { kind: 'number', step: 1, unit: 'points' } },
  'terminal.fontWeight': { group: 'font', control: select },
  'terminal.fontWeightBold': { group: 'font', control: select },
  'terminal.lineHeight': { group: 'font', control: { kind: 'slider', step: 0.05, format: 'times' } },
  'terminal.letterSpacing': { group: 'font', control: { kind: 'number', step: 0.5, unit: 'pixels' } },
  'terminal.cursorStyle': { group: 'cursor', control: segmented },
  'terminal.cursorBlink': { group: 'cursor', control: toggle },
  'terminal.optionAsMeta': { group: 'input', control: toggle },
  'terminal.copyOnSelect': { group: 'input', control: toggle },
  'terminal.confirmMultilinePaste': { group: 'input', control: toggle },
  'terminal.clipboardWrite': { group: 'input', control: segmented },
  'terminal.shell': { group: 'shell', control: { kind: 'text', mono: true, placeholder: '/bin/zsh' } },
  'terminal.shellIntegration': { group: 'shell', control: toggle },
  'terminal.closeOnCleanExit': { group: 'shell', control: toggle },
  'terminal.newTerminalFolder': { group: 'shell', control: segmented },
  'terminal.newTerminalCustomFolder': { group: 'shell', control: { kind: 'text', mono: true, placeholder: '~/Projects' } },
  'terminal.scrollback': { group: 'rendering', control: { kind: 'number', step: 1000, unit: 'lines' } },
  'terminal.gpuAcceleration': { group: 'rendering', control: segmented },
  'terminal.minimumContrastRatio': { group: 'rendering', control: { kind: 'slider', step: 0.5, format: 'ratio' } },
  'editor.fontFamily': { group: 'font', control: { kind: 'font', mono: true } },
  'editor.fontSize': { group: 'font', control: { kind: 'number', step: 1, unit: 'points' } },
  'editor.lineHeight': { group: 'font', control: { kind: 'slider', step: 0.05, format: 'times' } },
  'editor.tabSize': { group: 'editing', control: { kind: 'number', step: 1 } },
  'editor.insertSpaces': { group: 'editing', control: toggle },
  'editor.detectIndentation': { group: 'editing', control: toggle },
  'editor.closeBrackets': { group: 'editing', control: toggle },
  'editor.wordWrap': { group: 'display', control: toggle },
  'editor.markdownView': { group: 'display', control: segmented },
  'editor.lineNumbers': { group: 'display', control: toggle },
  'editor.highlightActiveLine': { group: 'display', control: toggle },
  'explorer.showHidden': { group: 'files', control: toggle },
  'explorer.exclude': { group: 'files', control: { kind: 'list' } },
  'explorer.sort': { group: 'files', control: segmented },
  'explorer.followTerminalCwd': { group: 'files', control: toggle },
  'explorer.confirmTrash': { group: 'files', control: toggle },
  'explorer.gitDecorations': { group: 'git', control: toggle },
  'explorer.gitIgnored': { group: 'git', control: segmented, dependsOn: 'explorer.gitDecorations' },
  'ssh.autoReconnect': { group: 'connection', control: toggle },
  'sessions.onQuit': { group: 'quit', control: select },
  'sessions.confirmCloseRunning': { group: 'closing', control: toggle },
  keybindings: { control: { kind: 'panel', panel: 'keybindings' } },
  savedCommands: { section: 'savedCommands', control: { kind: 'panel', panel: 'savedCommands' } },
  'agents.enabled': { group: 'detection', control: toggle },
  'agents.processNames': { group: 'detection', control: { kind: 'list' }, dependsOn: 'agents.enabled' },
  'agents.waitingAfterSeconds': { group: 'detection', control: { kind: 'number', step: 1, unit: 'seconds' }, dependsOn: 'agents.enabled' },
  'notifications.enabled': { group: 'notifications', control: toggle },
  'notifications.agentWaiting': { group: 'notifications', control: toggle, dependsOn: 'notifications.enabled' },
  'notifications.agentDone': { group: 'notifications', control: toggle, dependsOn: 'notifications.enabled' },
  'notifications.commandFinished': { group: 'notifications', control: toggle, dependsOn: 'notifications.enabled' },
  'notifications.commandMinSeconds': { group: 'notifications', control: { kind: 'number', step: 5, unit: 'seconds' }, dependsOn: 'notifications.commandFinished' },
  'notifications.sound': { group: 'notifications', control: toggle, dependsOn: 'notifications.enabled' },
  'agents.dockBadge': { group: 'notifications', control: toggle, dependsOn: 'agents.enabled' },
  'agents.paneHighlight': { group: 'notifications', control: segmented, dependsOn: 'agents.enabled' },
  'usage.enabled': { group: 'usage', control: toggle },
  'usage.claude': { group: 'usage', control: toggle, dependsOn: 'usage.enabled' },
  'usage.codex': { group: 'usage', control: toggle, dependsOn: 'usage.enabled' },
  'usage.claudeDisplay': { group: 'usage', control: select, dependsOn: 'usage.enabled' },
  'usage.codexDisplay': { group: 'usage', control: select, dependsOn: 'usage.enabled' },
}; // prettier-ignore

/** Panels without a settings key of their own, placed after the rows of their group. */
export const EXTRA_PANELS: readonly { section: SectionId; group: GroupId; panel: PanelId }[] = [
  { section: 'general', group: 'updates', panel: 'updates' },
  { section: 'general', group: 'other', panel: 'settingsFile' },
  { section: 'appearance', group: 'workspaceColors', panel: 'workspaceColors' },
  { section: 'agents', group: 'usage', panel: 'claudeBridge' },
  { section: 'agents', group: 'notifications', panel: 'notificationsInfo' },
  { section: 'privacy', group: 'other', panel: 'privacy' },
];

/** Sections that exist even when no setting lives in them. */
const ALWAYS_SHOWN: ReadonlySet<SectionId> = new Set(['general', 'keybindings', 'privacy']);

export function sectionOf(key: SettingKey): SectionId {
  const explicit = SETTING_ROWS[key]?.section;
  if (explicit) return explicit;
  const prefix = key.split('.')[0] ?? key;
  return PREFIX_SECTIONS[prefix] ?? 'other';
}

/** The control a schema calls for when the descriptor names none. */
export function derivedControl(meta: SchemaMeta | undefined): ControlSpec {
  switch (meta?.kind) {
    case 'boolean':
      return toggle;
    case 'oneOf':
      return meta.values.length <= 3 ? segmented : select;
    case 'number':
      return { kind: 'number', step: meta.int ? 1 : 0.1 };
    case 'string':
      return { kind: 'text' };
    case 'array':
      return meta.item.meta?.kind === 'string' ? { kind: 'list' } : { kind: 'json' };
    case 'nullable':
    case 'record':
    case undefined:
      return { kind: 'json' };
  }
}

export interface SettingRow {
  readonly kind: 'setting';
  readonly key: SettingKey;
  readonly section: SectionId;
  readonly group: GroupId;
  readonly control: ControlSpec;
  readonly meta: SchemaMeta | undefined;
  readonly defaultValue: unknown;
  readonly dependsOn?: SettingKey;
}

export interface PanelRow {
  readonly kind: 'panel';
  readonly panel: PanelId;
  readonly section: SectionId;
  readonly group: GroupId;
  /** Settings shown inside the panel (their labels make the panel searchable). */
  readonly keys: readonly SettingKey[];
}

export type Row = SettingRow | PanelRow;

export interface SectionModel {
  readonly id: SectionId;
  readonly groups: readonly { readonly id: GroupId; readonly rows: readonly Row[] }[];
}

/** The whole settings UI structure, in display order. */
export function buildModel(keys: readonly SettingKey[] = SETTING_KEYS): SectionModel[] {
  const defaults = defaultSettings();
  const rows: Row[] = [];
  const panels = new Map<PanelId, PanelRow & { keys: SettingKey[] }>();
  const ordered = [
    ...(Object.keys(SETTING_ROWS) as SettingKey[]).filter((key) => keys.includes(key)),
    ...keys.filter((key) => !Object.hasOwn(SETTING_ROWS, key)),
  ];
  for (const key of ordered) {
    const spec = SETTING_ROWS[key] ?? {};
    const meta = settingDefinitions[key].schema.meta;
    const control = spec.control ?? derivedControl(meta);
    const section = sectionOf(key);
    const group = spec.group ?? 'other';
    if (control.kind === 'panel') {
      const existing = panels.get(control.panel);
      if (existing) existing.keys.push(key);
      else {
        const panel = { kind: 'panel' as const, panel: control.panel, section, group, keys: [key] };
        panels.set(control.panel, panel);
        rows.push(panel);
      }
      continue;
    }
    rows.push({
      kind: 'setting',
      key,
      section,
      group,
      control,
      meta,
      defaultValue: defaults[key],
      ...(spec.dependsOn ? { dependsOn: spec.dependsOn } : {}),
    });
  }
  for (const extra of EXTRA_PANELS) rows.push({ kind: 'panel', ...extra, keys: [] });
  return SECTIONS.flatMap((id) => {
    const inSection = rows.filter((row) => row.section === id);
    if (inSection.length === 0 && !ALWAYS_SHOWN.has(id)) return [];
    const groups = GROUPS.flatMap((group) => {
      const groupRows = inSection.filter((row) => row.group === group);
      return groupRows.length > 0 ? [{ id: group, rows: groupRows }] : [];
    });
    return [{ id, groups }];
  });
}

/** `settings.keys.<key>.<leaf>` as a (dynamic) message key. */
export function keyMessage(key: string, leaf: string): MessageKey {
  return `settings.keys.${key}.${leaf}` as MessageKey;
}
