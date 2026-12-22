/**
 * Settings (SPEC §8): an app-level sheet over the window, independent of any workspace. Sections
 * on the left, searchable across every setting, changes apply live. Generated from the settings
 * registry through ./model. A separate chunk, mounted by ./SettingsHost while open.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Translate } from '@shared/i18n';
import '@shared/i18n/settingsTexts';
import '@shared/themes/catalog';
import { availableThemes } from '@shared/settings/theme';
import { IconButton } from '../../components/Button';
import { Icon, type IconName } from '../../components/Icon';
import { useEdgeFade } from '../../components/useEdgeFade';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { closeSettings, type SettingsRequest } from '../../store/ui';
import { fold } from '../../components/palette/fuzzy';
import { KeybindingsPanel } from './KeybindingsPanel';
import { ClaudeBridgePanel } from '../usage/BridgePanel';
import { groupLabel, optionLabel, sectionLabel, settingHint, settingLabel } from './labels';
import { NotificationsInfo, SettingsFilePanel, WorkspaceColorsPanel } from './MiscPanels';
import { buildModel, type PanelRow, type Row, type SectionId, type SectionModel } from './model';
import { PrivacyPanel } from './PrivacyPanel';
import { SavedCommandsPanel } from './SavedCommandsPanel';
import { SettingRowView } from './SettingRowView';
import { ThemesPanel } from './ThemesPanel';
import { UpdatesPanel } from './UpdatesPanel';
import './settings.css';

const SECTION_ICONS: Readonly<Record<SectionId, IconName>> = {
  general: 'sliders',
  appearance: 'palette',
  terminal: 'terminal',
  savedCommands: 'play',
  editor: 'file',
  explorer: 'folder',
  ssh: 'layers',
  keybindings: 'keyboard',
  agents: 'agent',
  sessions: 'restart',
  privacy: 'shield',
  other: 'more',
};

function rowKeywords(t: Translate, row: Row): string {
  const parts: string[] = [sectionLabel(t, row.section), groupLabel(t, row.group)];
  if (row.kind === 'setting') {
    parts.push(settingLabel(t, row.key), settingHint(t, row.key) ?? '', row.key);
    if (row.meta?.kind === 'oneOf')
      for (const value of row.meta.values) parts.push(optionLabel(t, row.key, value));
  } else {
    for (const key of row.keys) parts.push(settingLabel(t, key), key);
    if (row.panel === 'themes')
      for (const theme of availableThemes(useSettings.getState().values)) parts.push(theme.name);
    if (row.panel === 'keybindings') parts.push(t('settings.sections.keybindings'));
    if (row.panel === 'privacy')
      parts.push(t('settings.privacy.memoryTitle'), t('settings.sections.privacy'));
    if (row.panel === 'workspaceColors') parts.push(t('settings.groups.workspaceColors'));
    if (row.panel === 'notificationsInfo') parts.push(t('settings.notificationsPanel.test'));
    if (row.panel === 'claudeBridge') parts.push(t('settings.claudeBridge.toggle'), 'statusLine');
    if (row.panel === 'settingsFile') parts.push(t('settings.openFile'), 'settings.json');
    if (row.panel === 'updates')
      parts.push(t('settings.updatesPanel.check'), t('settings.updatesPanel.restart'));
    if (row.panel === 'savedCommands')
      for (const command of useSettings.getState().values.savedCommands)
        parts.push(command.name, command.command);
  }
  return fold(parts.join(' '));
}

function filterModel(t: Translate, model: readonly SectionModel[], query: string): SectionModel[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...model];
  return model.flatMap((section) => {
    const groups = section.groups.flatMap((group) => {
      const rows = group.rows.filter((row) => {
        const haystack = rowKeywords(t, row);
        return terms.every((term) => haystack.includes(term));
      });
      return rows.length > 0 ? [{ ...group, rows }] : [];
    });
    return groups.length > 0 ? [{ ...section, groups }] : [];
  });
}

function PanelView({ row }: { readonly row: PanelRow }): React.JSX.Element {
  switch (row.panel) {
    case 'themes':
      return <ThemesPanel />;
    case 'keybindings':
      return <KeybindingsPanel />;
    case 'privacy':
      return <PrivacyPanel />;
    case 'workspaceColors':
      return <WorkspaceColorsPanel />;
    case 'notificationsInfo':
      return <NotificationsInfo />;
    case 'settingsFile':
      return <SettingsFilePanel />;
    case 'claudeBridge':
      return <ClaudeBridgePanel />;
    case 'savedCommands':
      return <SavedCommandsPanel />;
    case 'updates':
      return <UpdatesPanel />;
  }
}

function SectionContent({
  section,
  showTitle,
}: {
  readonly section: SectionModel;
  readonly showTitle: boolean;
}): React.JSX.Element {
  const t = useT();
  return (
    <section className="settings-section" aria-labelledby={`settings-section-${section.id}`}>
      <h2
        className={`settings-section__title${showTitle ? '' : ' visually-hidden'}`}
        id={`settings-section-${section.id}`}
      >
        {sectionLabel(t, section.id)}
      </h2>
      {section.groups.length === 0 && (
        <p className="settings-section__empty">{t('settings.emptySection')}</p>
      )}
      {section.groups.map((group) => {
        const onlyPanels = group.rows.every((row) => row.kind === 'panel');
        const label = groupLabel(t, group.id);
        return (
          <div className="settings-group" key={group.id} role="group" aria-label={label}>
            {group.id !== 'other' && <h3 className="settings-group__title">{label}</h3>}
            <div className={onlyPanels ? 'settings-group__panels' : 'settings-card'}>
              {group.rows.map((row) =>
                row.kind === 'setting' ? (
                  <SettingRowView key={row.key} row={row} />
                ) : (
                  <div
                    className="settings-panel-slot"
                    key={row.panel}
                    data-settings-panel={row.panel}
                  >
                    <PanelView row={row} />
                  </div>
                ),
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** The section shown last: the sheet opens there again (until a deep link says otherwise). */
const remembered: { section?: SectionId } = {};

/** Text fields whose edit the first Escape cancels (the second one closes the sheet). */
function editingField(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target.classList.contains('settings__search-input'))
    return (target as HTMLInputElement).value !== '';
  return target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select');
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea, [tabindex="0"]';

/** Tab and ⇧Tab stay inside the sheet. */
function trapFocus(event: React.KeyboardEvent, root: HTMLElement | null): void {
  if (!root) return;
  const focusable = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.offsetParent !== null,
  );
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * The Settings sheet: a large centred dialog over the dimmed window (`aria-modal`, so app
 * shortcuts and menu commands do not act behind it). Escape and the close button dismiss it — a
 * shortcut being recorded or a field being edited takes the first Escape. Focus stays inside
 * and returns where it was. While a theme is previewed the scrim clears, so the app behind
 * shows the theme.
 */
export default function SettingsSheet({
  request,
}: {
  readonly request: SettingsRequest;
}): React.JSX.Element {
  const t = useT();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previewing = useSettings((state) => state.themePreview !== null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLElement>('.settings__search-input')?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  return (
    <div
      className="settings-sheet-backdrop"
      data-previewing={previewing ? 'true' : undefined}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeSettings();
      }}
    >
      <div
        ref={dialogRef}
        className="settings-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            trapFocus(event, dialogRef.current);
            return;
          }
          // ⌘F: the search field (app shortcuts are off while the sheet is open).
          if (event.key === 'f' && event.metaKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            dialogRef.current?.querySelector<HTMLInputElement>('.settings__search-input')?.select();
            return;
          }
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          if (editingField(event.target)) {
            event.target.blur();
            dialogRef.current?.focus();
            return;
          }
          closeSettings();
        }}
      >
        <IconButton
          icon="close"
          className="settings-sheet__close"
          label={t('settings.close')}
          shortcut="⎋"
          onClick={closeSettings}
        />
        <SettingsView request={request} titleId={titleId} />
      </div>
    </div>
  );
}

function SettingsView({
  request,
  titleId,
}: {
  readonly request: SettingsRequest;
  readonly titleId: string;
}): React.JSX.Element {
  const t = useT();
  const model = useMemo(() => buildModel(), []);
  const [query, setQuery] = useState('');
  const [ownSection, setOwnSection] = useState<SectionId | undefined>(
    request.section === undefined ? remembered.section : undefined,
  );
  // A deep link (Help › Keyboard Shortcuts, the usage popover) wins over the section clicked last.
  const [linked, setLinked] = useState(request.request);
  if (linked !== request.request) {
    setLinked(request.request);
    setOwnSection(request.section === undefined ? ownSection : undefined);
    setQuery('');
  }
  const contentRef = useRef<HTMLDivElement>(null);
  const [strip, setStrip] = useState<HTMLUListElement | null>(null);
  const fade = useEdgeFade(strip);
  const wanted = ownSection ?? request.section ?? remembered.section;
  const current: SectionId =
    model.find((section) => section.id === wanted)?.id ?? model[0]?.id ?? 'general';
  const results = useMemo(() => filterModel(t, model, query), [t, model, query]);
  const searching = query.trim() !== '';
  const count = results.reduce(
    (sum, section) => sum + section.groups.reduce((n, group) => n + group.rows.length, 0),
    0,
  );

  useEffect(() => {
    remembered.section = current;
  }, [current]);

  const select = (section: SectionId): void => {
    setQuery('');
    setOwnSection(section);
    contentRef.current?.scrollTo({ top: 0 });
  };

  // A deep link to one setting (or panel): scrolled into view and marked for a moment.
  useLayoutEffect(() => {
    const key = request.key;
    const content = contentRef.current;
    if (!key || !content) return;
    const target = content.querySelector<HTMLElement>(
      `[data-setting="${CSS.escape(key)}"], [data-settings-panel="${CSS.escape(key)}"]`,
    );
    if (!target) return;
    target.scrollIntoView({ block: 'center' });
    target.dataset['linked'] = 'true';
    return () => {
      delete target.dataset['linked'];
    };
  }, [request.request, request.key]);

  const visible = searching ? results : model.filter((section) => section.id === current);

  return (
    <div className="settings-host">
      <div className="settings" data-settings-section={searching ? 'search' : current}>
        <nav className="settings__nav" aria-label={t('settings.navLabel')}>
          <h2 className="settings__title" id={titleId}>
            {t('items.settings.title')}
          </h2>
          <div className="settings__search">
            <Icon name="search" size={14} className="settings__search-icon" />
            <input
              type="search"
              className="settings__search-input"
              placeholder={t('settings.searchPlaceholder')}
              aria-label={t('settings.searchLabel')}
              value={query}
              spellCheck={false}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
                }
              }}
            />
            {query && (
              <IconButton
                size="sm"
                icon="close"
                className="settings__search-clear"
                label={t('settings.clearSearch')}
                onClick={() => {
                  setQuery('');
                }}
              />
            )}
          </div>
          <ul
            ref={setStrip}
            className="settings__sections"
            data-fade-start={fade.start ? 'true' : undefined}
            data-fade-end={fade.end ? 'true' : undefined}
            onKeyDown={(event) => {
              // ↑↓ in the vertical list, ←→ in the horizontal strip of narrow panes.
              const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
              const backward = event.key === 'ArrowUp' || event.key === 'ArrowLeft';
              if (!forward && !backward) return;
              event.preventDefault();
              const buttons = [...event.currentTarget.querySelectorAll('button')];
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = buttons[(index + (forward ? 1 : -1) + buttons.length) % buttons.length];
              next?.focus();
              next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }}
          >
            {model.map((section) => {
              const matches = results.find((result) => result.id === section.id);
              const active = !searching && section.id === current;
              return (
                <li key={section.id}>
                  <button
                    type="button"
                    className={`settings__section${active ? ' settings__section--active' : ''}${searching && !matches ? ' settings__section--dim' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    data-section={section.id}
                    onClick={() => {
                      select(section.id);
                    }}
                  >
                    <span className="settings__section-icon" aria-hidden="true">
                      <Icon name={SECTION_ICONS[section.id]} size={14} />
                    </span>
                    {sectionLabel(t, section.id)}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="settings__content" ref={contentRef}>
          <div className="settings__page">
            {searching && (
              <p className="settings__result-count" role="status">
                {count > 0 ? t('settings.results', { count }) : ''}
              </p>
            )}
            {searching && results.length === 0 ? (
              <div className="settings__no-results" role="status">
                <Icon name="search" size={22} />
                <p className="settings__no-results-title">
                  {t('settings.noResults', { query: query.trim() })}
                </p>
                <p>{t('settings.noResultsHint')}</p>
              </div>
            ) : (
              visible.map((section) => (
                <SectionContent key={section.id} section={section} showTitle />
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
