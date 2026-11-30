/**
 * Custom theme editor: every token of the theme with a colour picker and a text field, previewed
 * live across the whole app while editing; changes are saved to settings.json shortly after.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  composite,
  contrastRatio,
  formatColor,
  isColor,
  parseColor,
  toHex,
} from '@shared/themes/color';
import {
  SYNTAX_COLOR_KEYS,
  TERMINAL_COLOR_KEYS,
  UI_COLOR_KEYS,
  WORKSPACE_COLOR_KEYS,
  type ThemeTokenGroup,
} from '@shared/themes/tokens';
import type { Theme } from '@shared/themes';
import { Button } from '../../components/Button';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { endThemePreview, previewTheme } from '../../theme/preview';
import { fold } from '../../components/palette/fuzzy';
import { Segmented, TextField } from './controls';
import { ThemeMiniature } from './ThemeMiniature';
import { writeSetting } from './write';

const GROUP_KEYS: Readonly<Record<ThemeTokenGroup, readonly string[]>> = {
  ui: UI_COLOR_KEYS,
  terminal: TERMINAL_COLOR_KEYS,
  syntax: SYNTAX_COLOR_KEYS,
  workspace: WORKSPACE_COLOR_KEYS,
};
const GROUP_ORDER: readonly ThemeTokenGroup[] = ['ui', 'terminal', 'syntax', 'workspace'];

/** Text tokens and the background they are read on (for the contrast hint). */
function contrastOf(theme: Theme, group: ThemeTokenGroup, key: string): number | null {
  const opaque = (color: string, base: string): string => composite(color, base);
  if (group === 'ui') {
    const ui = theme.ui as unknown as Record<string, string>;
    const background =
      key === 'accentText'
        ? theme.ui.accent
        : key === 'selectedText'
          ? opaque(theme.ui.selected, theme.ui.chrome)
          : theme.ui.surface;
    if (
      [
        'text',
        'textMuted',
        'textFaint',
        'accentText',
        'selectedText',
        'danger',
        'warning',
        'success',
        'info',
      ].includes(key)
    )
      return contrastRatio(opaque(ui[key] ?? '#000000', background), background);
    return null;
  }
  if (group === 'syntax') {
    const syntax = theme.syntax as unknown as Record<string, string>;
    return contrastRatio(opaque(syntax[key] ?? '#000000', theme.ui.surface), theme.ui.surface);
  }
  if (group === 'terminal' && key === 'foreground')
    return contrastRatio(theme.terminal.foreground, theme.terminal.background);
  return null;
}

function TokenRow({
  group,
  name,
  value,
  contrast,
  onChange,
}: {
  readonly group: ThemeTokenGroup;
  readonly name: string;
  readonly value: string;
  readonly contrast: number | null;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  const t = useT();
  const id = `token-${group}-${name}`;
  const parsed = parseColor(value);
  const alpha = parsed?.a ?? 1;
  const low =
    contrast !== null && contrast < (name === 'textFaint' || name === 'comment' ? 3 : 4.5);
  return (
    <div className="token-row" data-token={`${group}.${name}`}>
      <label className="token-row__swatch" style={{ '--swatch': value } as React.CSSProperties}>
        <span className="visually-hidden">{t('settings.color.pick')}</span>
        <input
          type="color"
          aria-labelledby={id}
          value={parsed ? toHex(parsed) : '#000000'}
          onChange={(event) => {
            const next = parseColor(event.target.value);
            if (next) onChange(formatColor({ ...next, a: alpha }));
          }}
        />
      </label>
      {/* Token names are the theme file's keys (identifiers), the same in every language. */}
      <span className="token-row__label">
        <code className="token-row__name" id={id}>
          {name}
        </code>
        {contrast !== null && (
          <span className={`token-row__contrast${low ? ' token-row__contrast--low' : ''}`}>
            {t(low ? 'settings.editor.lowContrast' : 'settings.editor.contrast', {
              ratio: contrast.toFixed(1),
            })}
          </span>
        )}
      </span>
      <TextField
        value={value}
        onChange={onChange}
        labelledBy={id}
        mono
        validate={(text) => (isColor(text) ? null : t('settings.editor.invalid'))}
      />
    </div>
  );
}

export function ThemeEditor({
  theme: initial,
  onDone,
}: {
  readonly theme: Theme;
  readonly onDone: () => void;
}): React.JSX.Element {
  const t = useT();
  const [theme, setTheme] = useState(initial);
  const [filter, setFilter] = useState('');
  const saveTimer = useRef<number | null>(null);
  const latest = useRef(theme);

  useEffect(() => {
    latest.current = theme;
    previewTheme(theme);
  }, [theme]);

  const save = (): void => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const current = latest.current;
    const themes = useSettings.getState().values['appearance.customThemes'];
    const next = themes.map((existing) => (existing.id === current.id ? current : existing));
    if (JSON.stringify(next) !== JSON.stringify(themes))
      void writeSetting('appearance.customThemes', next);
  };

  useEffect(
    () => () => {
      // Leaving the editor (Done, another section, closing the item): save and end the preview.
      save();
      endThemePreview();
    },
    [],
  );

  const update = (next: Theme): void => {
    setTheme(next);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(save, 400);
  };

  const setToken = (group: ThemeTokenGroup, key: string, value: string): void => {
    update({ ...theme, [group]: { ...theme[group], [key]: value } });
  };

  const terms = fold(filter).trim();
  const groups = useMemo(
    () =>
      GROUP_ORDER.map((group) => ({
        group,
        keys: GROUP_KEYS[group].filter((key) => !terms || fold(key).includes(terms)),
      })).filter((entry) => entry.keys.length > 0),
    [terms],
  );

  return (
    <div className="theme-editor" data-theme-id={theme.id}>
      <div className="theme-editor__header">
        <ThemeMiniature theme={theme} />
        <div className="theme-editor__meta">
          <h4 className="theme-editor__title">
            {t('settings.editor.title', { name: theme.name })}
          </h4>
          <div className="theme-editor__fields">
            <span className="theme-editor__field">
              <span id="theme-editor-name">{t('settings.editor.name')}</span>
              <TextField
                value={theme.name}
                labelledBy="theme-editor-name"
                onChange={(name) => {
                  update({ ...theme, name });
                }}
                validate={(text) => (text.trim() ? null : t('settings.editor.invalid'))}
              />
            </span>
            <span className="theme-editor__field">
              <span id="theme-editor-kind">{t('settings.editor.kind')}</span>
              <Segmented
                value={theme.kind}
                labelledBy="theme-editor-kind"
                options={[
                  { value: 'dark', label: t('settings.editor.kinds.dark') },
                  { value: 'light', label: t('settings.editor.kinds.light') },
                ]}
                onChange={(kind) => {
                  update({ ...theme, kind });
                }}
              />
            </span>
          </div>
        </div>
        <Button
          variant="primary"
          icon="check"
          className="theme-editor__done"
          onClick={() => {
            save();
            onDone();
          }}
        >
          {t('settings.editor.done')}
        </Button>
      </div>
      <input
        type="search"
        className="text-field theme-editor__filter"
        placeholder={t('settings.editor.filter')}
        aria-label={t('settings.editor.filter')}
        value={filter}
        onChange={(event) => {
          setFilter(event.target.value);
        }}
      />
      {groups.map(({ group, keys }) => (
        <div
          className="settings-group"
          key={group}
          role="group"
          aria-label={t(`settings.editor.groups.${group}`)}
        >
          <h3 className="settings-group__title">{t(`settings.editor.groups.${group}`)}</h3>
          <div className="settings-card token-grid">
            {keys.map((key) => (
              <TokenRow
                key={key}
                group={group}
                name={key}
                value={(theme[group] as Readonly<Record<string, string>>)[key] ?? ''}
                contrast={contrastOf(theme, group, key)}
                onChange={(value) => {
                  setToken(group, key, value);
                }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
