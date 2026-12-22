import '@shared/i18n/all';
import { describe, expect, it } from 'vitest';
import { commandDescriptors } from '@shared/commands';
import { createTranslator, type MessageKey } from '@shared/i18n';
import * as v from '@shared/schema';
import { defaultSettings, SETTING_KEYS, type SettingKey } from '@shared/settings';
import {
  buildModel,
  derivedControl,
  keyMessage,
  SETTING_ROWS,
  sectionOf,
} from '../../../src/renderer/features/settings/model';
import {
  humanize,
  optionLabel,
  optionalMessage,
  settingLabel,
} from '../../../src/renderer/features/settings/labels';
import { SIDEBAR_LIMITS } from '@shared/state/schema';
import {
  ACTION_BAR_BUTTONS,
  appearanceAttributes,
  appearanceVariables,
  EXPLORER_TOOLS,
  leftSidebarMinWidth,
  rightSidebarMinWidth,
} from '../../../src/renderer/theme/appearance-values';

describe('settings descriptor ↔ schema parity', () => {
  const en = createTranslator('en');
  const cs = createTranslator('cs');

  it('every setting in the registry has an English and a Czech label', () => {
    const missing = SETTING_KEYS.filter(
      (key) => optionalMessage(en.t, keyMessage(key, 'label')) === null,
    );
    expect(missing, 'add settings.keys.<key>.label to the en/cs settings dictionaries').toEqual([]);
    for (const key of SETTING_KEYS) expect(settingLabel(cs.t, key)).not.toBe('');
  });

  it('every option of a choice setting has a label in both languages', () => {
    for (const row of buildModel().flatMap((s) => s.groups.flatMap((g) => g.rows))) {
      if (row.kind !== 'setting' || row.control.kind !== 'choice' || row.meta?.kind !== 'oneOf')
        continue;
      for (const value of row.meta.values) {
        // Language names are written in their own language on purpose.
        if (row.key === 'language' && value !== 'system') continue;
        for (const t of [en.t, cs.t]) {
          const message = optionalMessage(t, keyMessage(row.key, `options.${String(value)}`));
          expect(message, `${row.key}=${String(value)}`).not.toBeNull();
        }
        expect(optionLabel(cs.t, row.key, value)).not.toBe('');
      }
    }
  });

  it('the descriptor names only registered settings', () => {
    for (const key of Object.keys(SETTING_ROWS))
      expect(SETTING_KEYS.includes(key as SettingKey), key).toBe(true);
  });

  it('every setting appears exactly once (as a row or inside a panel)', () => {
    const seen: string[] = [];
    for (const section of buildModel())
      for (const group of section.groups)
        for (const row of group.rows) seen.push(...(row.kind === 'setting' ? [row.key] : row.keys));
    expect([...seen].sort()).toEqual([...SETTING_KEYS].sort());
  });

  it('automatic updates are on by default, with the update panel in General', () => {
    expect(defaultSettings()['updates.automatic']).toBe(true);
    const general = buildModel().find((section) => section.id === 'general');
    const updates = general?.groups.find((group) => group.id === 'updates');
    expect(updates?.rows.map((row) => (row.kind === 'setting' ? row.key : row.panel))).toEqual([
      'updates.automatic',
      'updates',
    ]);
  });

  it('settings another track adds show up automatically with a derived control', () => {
    const model = buildModel([...SETTING_KEYS]);
    const sections = model.map((section) => section.id);
    expect(sections).toEqual([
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
    ]);
    expect(sectionOf('explorer.showHidden')).toBe('explorer');
    expect(sectionOf('editor.wordWrap')).toBe('editor');
    expect(sectionOf('ssh.keepAlive' as SettingKey)).toBe('ssh');
    expect(sectionOf('mystery' as SettingKey)).toBe('other');
    expect(derivedControl(v.boolean().meta)).toEqual({ kind: 'toggle' });
    expect(derivedControl(v.oneOf(['a', 'b']).meta)).toEqual({
      kind: 'choice',
      style: 'segmented',
    });
    expect(derivedControl(v.oneOf(['a', 'b', 'c', 'd']).meta)).toEqual({
      kind: 'choice',
      style: 'select',
    });
    expect(derivedControl(v.number({ int: true }).meta)).toEqual({ kind: 'number', step: 1 });
    expect(derivedControl(v.string().meta)).toEqual({ kind: 'text' });
    expect(derivedControl(v.array(v.string()).meta)).toEqual({ kind: 'list' });
    expect(derivedControl(v.record(v.string()).meta)).toEqual({ kind: 'json' });
    expect(humanize('explorer.showHiddenFiles')).toBe('Show hidden files');
  });
});

describe('appearance settings as CSS', () => {
  it('scales the type ramp and picks the UI font', () => {
    const values = { ...defaultSettings(), 'appearance.uiFontSize': 15 };
    const vars = appearanceVariables(values);
    expect(vars['--text-md']).toBe('15px');
    expect(vars['--text-2xs']).toBe('14px');
    // Rows, controls and spacing grow with the text; icons follow --ui-scale.
    expect(vars['--status-bar-height']).toBe('32px');
    expect(vars['--sidebar-row-height']).toBe('35px');
    expect(vars['--control-sm']).toBe('28px');
    expect(vars['--ui-scale']).toBe('1.154');
    // The default (13 px body, comfortable): roomy rows, nothing a user must read below 12 px.
    const base = appearanceVariables(defaultSettings());
    expect(base['--text-md']).toBe('13px');
    expect(base['--text-2xs']).toBe('12px');
    expect(base['--text-xs']).toBe('12px');
    expect(base['--sidebar-row-height']).toBe('30px');
    expect(base['--pane-header-height']).toBe('28px');
    expect(base['--control-sm']).toBe('24px');
    // Small (12 px) and below keep every text step at 12 px.
    const small = appearanceVariables({ ...defaultSettings(), 'appearance.uiFontSize': 11 });
    for (const step of ['2xs', 'xs', 'sm', 'md']) expect(small[`--text-${step}`]).toBe('12px');
    const compact = appearanceVariables({ ...defaultSettings(), 'appearance.density': 'compact' });
    expect(compact['--sidebar-row-height']).toBe('25px');
    expect(vars['--font-ui']).toContain('-apple-system');
    const custom = appearanceVariables({ ...values, 'appearance.uiFontFamily': 'Inter' });
    expect(custom['--font-ui']?.startsWith('Inter, ')).toBe(true);
  });

  it('widens the workspaces sidebar minimum so every action bar button fits', () => {
    const storedMin = SIDEBAR_LIMITS.left.min;
    // At the smallest size the stored minimum fits all six; at the default size they need 201 px.
    expect(
      leftSidebarMinWidth({ ...defaultSettings(), 'appearance.uiFontSize': 11 }, storedMin),
    ).toBe(storedMin);
    expect(leftSidebarMinWidth(defaultSettings(), storedMin)).toBe(201);
    expect(ACTION_BAR_BUTTONS).toBe(6);
    for (const density of ['comfortable', 'compact'] as const) {
      for (let size = 11; size <= 20; size++) {
        const values = {
          ...defaultSettings(),
          'appearance.uiFontSize': size,
          'appearance.density': density,
        };
        const vars = appearanceVariables(values);
        const px = (name: string): number => Number.parseFloat(vars[name] ?? 'NaN');
        // The same sizes the bar is drawn with (sidebar.css › .action-bar), plus the border.
        const needed =
          ACTION_BAR_BUTTONS * px('--control-md') +
          (ACTION_BAR_BUTTONS - 1) * px('--space-1') +
          2 * px('--space-2') +
          1;
        const min = leftSidebarMinWidth(values, storedMin);
        expect(min).toBeGreaterThanOrEqual(needed);
        expect(min).toBeLessThanOrEqual(Math.max(storedMin, Math.ceil(needed)));
        expect(min).toBeLessThanOrEqual(SIDEBAR_LIMITS.left.max);
      }
    }
    // The largest interface size needs more than the stored minimum.
    expect(
      leftSidebarMinWidth({ ...defaultSettings(), 'appearance.uiFontSize': 20 }, storedMin),
    ).toBeGreaterThan(storedMin);
  });

  it('widens the explorer minimum so every button of its header fits', () => {
    const storedMin = SIDEBAR_LIMITS.right.min;
    expect(rightSidebarMinWidth(defaultSettings(), storedMin)).toBe(205);
    for (const side of ['left', 'right'] as const) {
      for (let size = 11; size <= 20; size++) {
        const values = {
          ...defaultSettings(),
          'appearance.uiFontSize': size,
          'appearance.workspacesSide': side,
        };
        const vars = appearanceVariables(values);
        const px = (name: string): number => Number.parseFloat(vars[name] ?? 'NaN');
        // The same sizes the header is drawn with (explorer.css); traffic lights on the left.
        const needed =
          (side === 'right' ? 78 : px('--space-5')) +
          EXPLORER_TOOLS * px('--control-sm') +
          (EXPLORER_TOOLS - 1) * px('--space-0') +
          2 * px('--space-2') +
          1;
        const min = rightSidebarMinWidth(values, storedMin);
        expect(min).toBeGreaterThanOrEqual(needed);
        expect(min).toBeLessThanOrEqual(SIDEBAR_LIMITS.right.max);
      }
    }
  });

  it('exposes layout options as attributes', () => {
    expect(appearanceAttributes(defaultSettings())).toEqual({
      density: 'comfortable',
      scrollbars: 'thin',
      paneHeader: 'auto',
      vibrancy: 'off',
      dimPanes: 'off',
    });
    expect(
      appearanceAttributes({ ...defaultSettings(), 'appearance.inactivePaneDimming': 0.3 })
        .dimPanes,
    ).toBe('on');
  });
});

describe('keybindings editor', () => {
  it('every command belongs to a labelled category in both languages', () => {
    const prefixes = new Set(commandDescriptors.map((command) => command.id.split('.')[0] ?? ''));
    for (const locale of ['en', 'cs'] as const) {
      const { t } = createTranslator(locale);
      for (const prefix of prefixes)
        expect(
          optionalMessage(t, `settings.keybindingsPanel.categories.${prefix}` as MessageKey),
          `${locale}: ${prefix}`,
        ).not.toBeNull();
    }
  });
});
