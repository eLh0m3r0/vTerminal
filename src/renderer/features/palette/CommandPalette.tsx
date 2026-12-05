/**
 * Command palette (⇧⌘P, SPEC §3.5): every registered command with its shortcut, recently used
 * first, plus workspaces and tabs to jump to; sub-modes switch the theme (live preview while
 * moving) and the language.
 */
import { useMemo, useState } from 'react';
import { getCommand, type ContextKey } from '@shared/commands';
import { formatKeybinding } from '@shared/commands/keybinding';
import type { Translate } from '@shared/i18n';
import '@shared/themes/catalog';
import { availableThemes } from '@shared/settings/theme';
import type { Theme } from '@shared/themes';
import {
  currentContext,
  isEnabled,
  keybindingFor,
  offeredCommands,
  runCommand,
} from '../../commands/registry';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { selectTab, selectWorkspace, useWorkspaces } from '../../store/workspace';
import { previewTheme } from '../../theme/preview';
import { closePalette, usePalette, type PaletteMode } from './state';
import { writeSetting } from '../settings/write';
import { rank } from '../../components/palette/fuzzy';
import { Palette } from '../../components/palette/Palette';
import { PaletteRow, type PaletteRowProps } from '../../components/palette/PaletteRow';
import { pushRecent, readRecent } from './recent';

interface Entry extends PaletteRowProps {
  readonly id: string;
  readonly group?: string;
  readonly disabled?: boolean;
  readonly run: () => void | Promise<void>;
  readonly keywords?: readonly string[];
  /** Theme to preview while this entry is highlighted. */
  readonly theme?: Theme;
}

function shortcut(commandId: string): string | undefined {
  const binding = keybindingFor(commandId);
  return binding ? formatKeybinding(binding) : undefined;
}

function commandEntries(
  t: Translate,
  context: Readonly<Record<ContextKey, boolean>>,
  query: string,
): Entry[] {
  // Saved commands are offered only where their scope allows (SPEC §4.2).
  const commands = offeredCommands().filter(
    (command) => command.id !== 'palette.commands' && !(command.devOnly && import.meta.env.PROD),
  );
  const make = (command: (typeof commands)[number], group: string): Entry => {
    const enabled = isEnabled(command, context);
    const hint = shortcut(command.id);
    return {
      id: `command:${command.id}`,
      label: t(command.titleKey, command.titleParams),
      group,
      ...(hint ? { hint } : {}),
      ...(enabled ? {} : { disabled: true, detail: t('palette.unavailable') }),
      keywords: [command.id],
      run: async () => {
        pushRecent(command.id);
        await closePalette();
        runCommand(command.id);
      },
    };
  };
  const all = commands.map((command) => make(command, t('palette.groups.commands')));
  const workspaces = useWorkspaces.getState().workspaces;
  const goto: Entry[] = workspaces.flatMap((workspace) => [
    {
      id: `workspace:${workspace.id}`,
      label: workspace.name,
      detail: t('palette.workspace'),
      group: t('palette.groups.goto'),
      swatch: [`var(--workspace-${workspace.color})`],
      keywords: workspace.root !== undefined ? [workspace.root] : [],
      run: async () => {
        await closePalette();
        selectWorkspace(workspace.id);
      },
    },
    ...workspace.tabs.flatMap((tab) =>
      tab.title
        ? [
            {
              id: `tab:${tab.id}`,
              label: tab.title,
              detail: t('palette.tab', { workspace: workspace.name }),
              group: t('palette.groups.goto'),
              run: async () => {
                await closePalette();
                selectWorkspace(workspace.id);
                selectTab(tab.id);
              },
            },
          ]
        : [],
    ),
  ]);
  if (query.trim() === '') {
    const recentIds = readRecent();
    // Recently used first; commands that end or discard things only appear once typed for.
    const safe = (id: string): boolean => !getCommand(id)?.destructive;
    const recent = recentIds.flatMap((id) => {
      const command = commands.find((candidate) => candidate.id === id);
      return command && safe(id) && isEnabled(command, context)
        ? [{ ...make(command, t('palette.groups.recent')), id: `recent:${id}` }]
        : [];
    });
    const shown = new Set(recent.map((entry) => `command:${entry.id.slice('recent:'.length)}`));
    const rest = all.filter(
      (entry) => safe(entry.id.slice('command:'.length)) && !shown.has(entry.id),
    );
    const enabled = rest.filter((entry) => !entry.disabled);
    const disabled = rest.filter((entry) => entry.disabled);
    return [...recent, ...enabled, ...disabled];
  }
  const ranked = rank(
    [...all, ...goto],
    query,
    (entry) => entry.label,
    (entry) => entry.keywords ?? [],
  );
  // Runnable entries first; within each, by match quality.
  // Ranked results are one flat list (no group headers).
  return [...ranked.filter((r) => !r.item.disabled), ...ranked.filter((r) => r.item.disabled)].map(
    ({ item: { group: _group, ...item }, match }) => ({ ...item, positions: match.positions }),
  );
}

function themeEntries(t: Translate, query: string): Entry[] {
  const { values, theme: current, systemDark } = useSettings.getState();
  const themes = availableThemes(values);
  const activeKind =
    values['appearance.colorScheme'] === 'system'
      ? systemDark
        ? 'dark'
        : 'light'
      : values['appearance.colorScheme'];
  const entries = (['dark', 'light'] as const).flatMap((kind) =>
    themes
      .filter((theme) => theme.kind === kind)
      .map<Entry>((theme) => {
        const selected =
          values[kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme'] === theme.id;
        return {
          id: `theme:${theme.id}`,
          label: theme.name,
          group: t(kind === 'dark' ? 'palette.groups.dark' : 'palette.groups.light'),
          swatch: [
            theme.ui.chrome,
            theme.terminal.background,
            theme.ui.accent,
            theme.terminal.green,
          ],
          checked: selected,
          ...(selected && current.id === theme.id ? { detail: t('palette.current') } : {}),
          ...(kind !== activeKind
            ? {
                detail: t('palette.switchesAppearance', {
                  appearance: t(`palette.appearance.${kind}`),
                }),
              }
            : {}),
          theme,
          run: async () => {
            await writeSetting(
              kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme',
              theme.id,
            );
            if (kind !== activeKind) await writeSetting('appearance.colorScheme', kind);
            await closePalette();
          },
        };
      }),
  );
  if (query.trim() === '') return entries;
  return rank(entries, query, (entry) => entry.label).map(({ item, match }) => ({
    ...item,
    positions: match.positions,
  }));
}

function languageEntries(t: Translate): Entry[] {
  const current = useSettings.getState().values.language;
  const options: readonly { value: 'system' | 'en' | 'cs'; label: string }[] = [
    { value: 'system', label: t('palette.languageSystem') },
    // Language names are written in their own language on purpose.
    { value: 'en', label: 'English' },
    { value: 'cs', label: 'Čeština' },
  ];
  return options.map((option) => ({
    id: `language:${option.value}`,
    label: option.label,
    checked: current === option.value,
    run: async () => {
      await writeSetting('language', option.value);
      await closePalette();
    },
  }));
}

function PaletteBody({ mode }: { readonly mode: PaletteMode }): React.JSX.Element {
  const t = useT();
  const context = usePalette((state) => state.context);
  const [query, setQuery] = useState('');
  // -1 until the user moves: start on the checked entry (current theme / language).
  const [activeIndex, setActiveIndex] = useState(-1);
  const entries = useMemo(() => {
    if (mode === 'themes') return themeEntries(t, query);
    if (mode === 'languages') {
      const languages = languageEntries(t);
      return query.trim() === ''
        ? languages
        : rank(languages, query, (entry) => entry.label).map(({ item, match }) => ({
            ...item,
            positions: match.positions,
          }));
    }
    return commandEntries(t, context ?? currentContext(), query);
  }, [mode, t, query, context]);
  const initial = useMemo(() => {
    const index = entries.findIndex((entry) => entry.checked);
    return index >= 0 ? index : 0;
  }, [entries]);
  const index = Math.min(
    activeIndex === -1 ? initial : activeIndex,
    Math.max(0, entries.length - 1),
  );

  const highlight = (next: number): void => {
    setActiveIndex(next);
    const theme = entries[next]?.theme;
    if (theme) previewTheme(theme);
  };

  return (
    <Palette<Entry>
      label={t('palette.label')}
      placeholder={t(
        mode === 'themes'
          ? 'palette.themePlaceholder'
          : mode === 'languages'
            ? 'palette.languagePlaceholder'
            : 'palette.placeholder',
      )}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        setActiveIndex(0);
      }}
      items={entries}
      getKey={(entry) => entry.id}
      groupOf={(entry) => entry.group}
      isDisabled={(entry) => entry.disabled === true}
      activeIndex={index}
      onActiveChange={highlight}
      renderItem={(entry) => <PaletteRow {...entry} />}
      onAccept={(entry) => {
        void Promise.resolve(entry.run());
      }}
      onClose={() => {
        void closePalette();
      }}
      empty={t('palette.noResults', { query })}
      footer={t('palette.hint')}
    />
  );
}

/** Lazily loaded by `CommandPaletteHost`. */
export default function CommandPalette(): React.JSX.Element | null {
  const mode = usePalette((state) => state.mode);
  // Remount per mode so query and selection start fresh.
  return mode ? <PaletteBody key={mode} mode={mode} /> : null;
}
