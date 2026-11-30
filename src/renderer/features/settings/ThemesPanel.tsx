/**
 * Theme gallery: dark and light themes as live miniature previews. Hovering or arrowing over a
 * card previews it across the whole app; choosing sets it for its appearance. Custom themes can be
 * duplicated, edited (./ThemeEditor), exported, imported and deleted.
 */
import { useEffect, useState } from 'react';
import { errorMessageKey } from '@shared/errors';
import { CUSTOM_THEME_PREFIX } from '@shared/themes/schema';
import { exportThemeJson, uniqueThemeId, uniqueThemeName } from '@shared/themes/importers';
import '@shared/themes/catalog';
import { builtInThemes, type Theme, type ThemeKind } from '@shared/themes';
import { availableThemes } from '@shared/settings/theme';
import { Button, IconButton } from '../../components/Button';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { pushToast } from '../../store/ui';
import { endThemePreview, previewTheme } from '../../theme/preview';
import { reportError } from '../../workbench/report';
import { ThemeEditor } from './ThemeEditor';
import { ThemeMiniature } from './ThemeMiniature';
import { writeSetting } from './write';
import { userMessage } from '../../workbench/errors';

const slotKey = (kind: ThemeKind) =>
  kind === 'dark' ? ('appearance.darkTheme' as const) : ('appearance.lightTheme' as const);

export function isCustomTheme(theme: Theme): boolean {
  return (
    theme.id.startsWith(CUSTOM_THEME_PREFIX) && !builtInThemes().some((t) => t.id === theme.id)
  );
}

function ThemeGrid({
  kind,
  themes,
  selectedId,
  activeId,
  onEdit,
}: {
  readonly kind: ThemeKind;
  readonly themes: readonly Theme[];
  readonly selectedId: string;
  readonly activeId: string;
  readonly onEdit: (theme: Theme) => void;
}): React.JSX.Element {
  const t = useT();
  // This grid's previews; ended when the pointer/focus leaves and when the grid unmounts.
  const [owner] = useState<object>(() => ({}));
  useEffect(
    () => () => {
      endThemePreview(owner);
    },
    [owner],
  );
  const [focusIndex, setFocusIndex] = useState(() =>
    Math.max(
      0,
      themes.findIndex((theme) => theme.id === selectedId),
    ),
  );
  const choose = (theme: Theme): void => {
    void writeSetting(slotKey(kind), theme.id);
  };
  const menu = async (theme: Theme): Promise<void> => {
    const custom = isCustomTheme(theme);
    const choice = await call(
      bridge.menus.popup([
        { id: 'use', label: t('settings.themes.choose', { theme: theme.name }) },
        { type: 'separator' },
        { id: 'duplicate', label: t('settings.themes.duplicate') },
        ...(custom ? [{ id: 'edit', label: t('settings.themes.edit') }] : []),
        { id: 'export', label: t('settings.themes.export') },
        ...(custom
          ? [{ type: 'separator' as const }, { id: 'delete', label: t('settings.themes.delete') }]
          : []),
      ]),
    );
    if (choice === 'use') choose(theme);
    else if (choice === 'duplicate')
      onEdit(await duplicateTheme(theme, t('settings.themes.duplicateOf', { name: theme.name })));
    else if (choice === 'edit') onEdit(theme);
    else if (choice === 'export') await exportTheme(theme, t);
    else if (choice === 'delete') await deleteTheme(theme);
  };
  return (
    <div
      className="theme-grid"
      role="radiogroup"
      aria-label={t(
        kind === 'dark'
          ? 'settings.keys.appearance.darkTheme.label'
          : 'settings.keys.appearance.lightTheme.label',
      )}
      onMouseLeave={() => {
        endThemePreview(owner);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) endThemePreview(owner);
      }}
      onKeyDown={(event) => {
        const columns = Math.max(1, Math.round(event.currentTarget.clientWidth / 168));
        const delta =
          event.key === 'ArrowRight'
            ? 1
            : event.key === 'ArrowLeft'
              ? -1
              : event.key === 'ArrowDown'
                ? columns
                : event.key === 'ArrowUp'
                  ? -columns
                  : 0;
        if (delta === 0) return;
        event.preventDefault();
        const next = Math.min(themes.length - 1, Math.max(0, focusIndex + delta));
        setFocusIndex(next);
        const buttons = event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
        buttons[next]?.focus();
      }}
    >
      {themes.map((theme, index) => {
        const selected = theme.id === selectedId;
        const custom = isCustomTheme(theme);
        return (
          <div
            key={theme.id}
            className={`theme-card${selected ? ' theme-card--selected' : ''}`}
            data-theme-id={theme.id}
          >
            <button
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={index === focusIndex ? 0 : -1}
              className="theme-card__button"
              aria-label={theme.name}
              onMouseEnter={() => {
                previewTheme(theme, owner);
              }}
              onFocus={() => {
                setFocusIndex(index);
                previewTheme(theme, owner);
              }}
              onClick={() => {
                choose(theme);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                void menu(theme);
              }}
            >
              <ThemeMiniature theme={theme} />
              <span className="theme-card__label">
                <span className="theme-card__name">{theme.name}</span>
                {custom && <span className="theme-card__tag">{t('settings.themes.custom')}</span>}
                {theme.id === activeId && (
                  <span className="theme-card__active">{t('settings.themes.activeNow')}</span>
                )}
              </span>
            </button>
            <IconButton
              size="sm"
              icon="more"
              className="theme-card__more"
              label={t('common.more')}
              tabIndex={-1}
              onClick={() => {
                void menu(theme);
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

async function saveCustomThemes(next: readonly Theme[]): Promise<boolean> {
  return writeSetting('appearance.customThemes', [...next]);
}

async function duplicateTheme(theme: Theme, name: string): Promise<Theme> {
  const { values } = useSettings.getState();
  const all = availableThemes(values);
  const uniqueName = uniqueThemeName(
    name,
    all.map((existing) => existing.name),
  );
  const copy: Theme = {
    ...structuredClone(theme),
    name: uniqueName,
    id: uniqueThemeId(
      uniqueName,
      all.map((existing) => existing.id),
    ),
  };
  await saveCustomThemes([...values['appearance.customThemes'], copy]);
  return copy;
}

async function exportTheme(theme: Theme, t: ReturnType<typeof useT>): Promise<void> {
  try {
    const saved = await call(bridge.appearance.exportTheme(exportThemeJson(theme), theme.name));
    if (saved)
      pushToast({ level: 'info', text: t('settings.themes.exported', { name: theme.name }) });
  } catch (error) {
    reportError('notices.saveFailed', { file: theme.name, message: userMessage(error) }, error);
  }
}

async function deleteTheme(theme: Theme): Promise<void> {
  const confirmed = await call(bridge.dialogs.confirm({ kind: 'deleteTheme', name: theme.name }));
  if (!confirmed) return;
  const { values } = useSettings.getState();
  await saveCustomThemes(
    values['appearance.customThemes'].filter((existing) => existing.id !== theme.id),
  );
  // A slot that pointed at the deleted theme falls back to the default automatically.
}

export function ThemesPanel(): React.JSX.Element {
  const t = useT();
  const values = useSettings((state) => state.values);
  const activeId = useSettings((state) => (state.themePreview ? null : state.theme.id));
  const [editingId, setEditingId] = useState<string | null>(null);
  const themes = availableThemes(values);
  const editing = editingId
    ? values['appearance.customThemes'].find((theme) => theme.id === editingId)
    : undefined;

  if (editing) {
    return (
      <ThemeEditor
        theme={editing}
        onDone={() => {
          setEditingId(null);
        }}
      />
    );
  }

  const importTheme = async (): Promise<void> => {
    try {
      const result = await call(bridge.appearance.importTheme());
      if (result.kind === 'cancelled') return;
      if (result.kind === 'failed') {
        pushToast({
          level: 'error',
          // The importer's reason is technical (and English): secondary detail only.
          text: t('settings.themes.importFailed', {
            file: result.file,
            message: t(errorMessageKey('invalid-theme')),
          }),
          detail: result.message,
        });
        return;
      }
      await saveCustomThemes([
        ...useSettings.getState().values['appearance.customThemes'],
        result.theme,
      ]);
      pushToast({
        level: 'info',
        text: t('settings.themes.imported', { name: result.theme.name }),
      });
    } catch (error) {
      reportError('notices.openFailed', { target: 'theme', message: userMessage(error) }, error);
    }
  };

  return (
    <div className="themes-panel">
      {(['dark', 'light'] as const).map((kind) => (
        <div className="themes-panel__slot" key={kind}>
          <div className="themes-panel__slot-header">
            <span
              className={`themes-panel__slot-icon themes-panel__slot-icon--${kind}`}
              aria-hidden="true"
            />
            <span className="themes-panel__slot-title">
              {t(
                kind === 'dark'
                  ? 'settings.keys.appearance.darkTheme.label'
                  : 'settings.keys.appearance.lightTheme.label',
              )}
            </span>
          </div>
          <ThemeGrid
            kind={kind}
            themes={themes.filter((theme) => theme.kind === kind)}
            selectedId={values[slotKey(kind)]}
            activeId={activeId ?? ''}
            onEdit={(theme) => {
              endThemePreview();
              setEditingId(theme.id);
            }}
          />
        </div>
      ))}
      <div className="themes-panel__footer">
        <Button
          icon="download"
          onClick={() => {
            void importTheme();
          }}
        >
          {t('settings.themes.import')}
        </Button>
        <span className="themes-panel__hint">{t('settings.themes.importHint')}</span>
      </div>
      {values['appearance.customThemes'].length === 0 && (
        <p className="themes-panel__empty">{t('settings.themes.noCustom')}</p>
      )}
    </div>
  );
}
