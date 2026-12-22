/**
 * The menus of the explorer's header: sort order and view options (part of the explorer's lazy
 * chunk, reached through `actions.ts`).
 */
import { effectiveSort, type SortMode } from '@shared/explorer/tree';
import { capabilitiesFor } from '@shared/host/capabilities';
import type { MessageKey } from '@shared/i18n';
import type { ContextMenuItem } from '@shared/ipc/services/menus';
import type { SettingKey } from '@shared/settings';
import type { Workspace } from '@shared/state/schema';
import { t } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { userMessage } from '../../workbench/errors';
import { reportError } from '../../workbench/report';

function setSetting(key: SettingKey, value: unknown): void {
  call(bridge.settings.set(key, value)).catch((error: unknown) => {
    reportError(
      'notices.saveFailed',
      { file: 'settings.json', message: userMessage(error) },
      error,
    );
  });
}

/** The sort order, like Finder's Sort By; without Date Added where the host has no such date. */
export async function showSortMenu(kind: Workspace['kind']): Promise<void> {
  const capabilities = capabilitiesFor(kind);
  const current = effectiveSort(useSettings.getState().values['explorer.sort'], capabilities);
  const modes: readonly SortMode[] = capabilities.addedDates
    ? ['name', 'type', 'modified', 'added']
    : ['name', 'type', 'modified'];
  const choice = await call(
    bridge.menus.popup([
      { label: t('explorer.toolbar.sort'), enabled: false },
      ...modes.map((mode): ContextMenuItem => ({
        id: `sort:${mode}`,
        label: t(`explorer.sort.${mode}`),
        type: 'radio',
        checked: mode === current,
      })),
    ]),
  ).catch(() => null);
  if (choice !== null) setSetting('explorer.sort', choice.slice('sort:'.length));
}

/** What the tree shows: hidden and git-ignored files, git status, following the terminal. */
export async function showViewMenu(): Promise<void> {
  const values = useSettings.getState().values;
  const radio = (id: string, key: MessageKey, checked: boolean): ContextMenuItem => ({
    id,
    label: t(key),
    type: 'radio',
    checked,
  });
  const check = (id: string, key: MessageKey, checked: boolean): ContextMenuItem => ({
    id,
    label: t(key),
    type: 'checkbox',
    checked,
  });
  const items: ContextMenuItem[] = [
    check('hidden', 'explorer.view.showHidden', values['explorer.showHidden']),
    check('git', 'explorer.view.gitDecorations', values['explorer.gitDecorations']),
    radio('ignored:dim', 'explorer.view.ignoredDim', values['explorer.gitIgnored'] === 'dim'),
    radio('ignored:hide', 'explorer.view.ignoredHide', values['explorer.gitIgnored'] === 'hide'),
    { type: 'separator' },
    check('follow', 'explorer.view.followCwd', values['explorer.followTerminalCwd']),
  ];
  const choice = await call(bridge.menus.popup(items)).catch(() => null);
  if (choice === null) return;
  if (choice.startsWith('ignored:'))
    setSetting('explorer.gitIgnored', choice.slice('ignored:'.length));
  else if (choice === 'hidden') setSetting('explorer.showHidden', !values['explorer.showHidden']);
  else if (choice === 'git')
    setSetting('explorer.gitDecorations', !values['explorer.gitDecorations']);
  else if (choice === 'follow')
    setSetting('explorer.followTerminalCwd', !values['explorer.followTerminalCwd']);
}
