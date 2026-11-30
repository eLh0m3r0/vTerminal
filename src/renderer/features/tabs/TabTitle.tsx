import type { PaneItem, PaneItemOf } from '@shared/items';
import type { Translate } from '@shared/i18n';
import type { Tab } from '@shared/state/schema';
import { useT } from '../../i18n';
import { definitionFor } from '../../items/registry';
import { useSessions } from '../../store/sessions';
import { findTab, useWorkspaces } from '../../store/workspace';
import { useAgents, useSessionAgent } from '../agents/store';
import { primaryItem, terminalTitle } from './tabTitles';

/**
 * Which of the workspace's tabs with this same terminal title this one is (1 for the first):
 * eight plain shells in "demo-repo" read "demo-repo", "demo-repo · 2", … (QA Q4).
 */
function useTitleOrdinal(t: Translate, tab: Tab, title: string): number {
  const siblings = useWorkspaces((state) => findTab(tab.id, state)?.workspace.tabs);
  const infos = useSessions((state) => state.infos);
  const views = useAgents((state) => state.views);
  if (!siblings) return 1;
  let ordinal = 1;
  for (const other of siblings) {
    if (other.id === tab.id) break;
    if (other.title) continue;
    const item = primaryItem(other);
    if (item?.type !== 'terminal') continue;
    const id = item.props.sessionId;
    if (terminalTitle(t, item, infos[id], views[id]) === title) ordinal += 1;
  }
  return ordinal;
}

function TerminalTabTitle({
  tab,
  item,
}: {
  readonly tab: Tab;
  readonly item: PaneItemOf<'terminal'>;
}): string {
  const t = useT();
  const info = useSessions((state) => state.infos[item.props.sessionId]);
  const agent = useSessionAgent(item.props.sessionId);
  const title = terminalTitle(t, item, info, agent);
  const ordinal = useTitleOrdinal(t, tab, title);
  return ordinal === 1 ? title : `${title} · ${ordinal}`;
}

function ItemTabTitle({ item }: { readonly item: PaneItem }): string {
  return definitionFor(item).useTitle(item);
}

/** A tab's stable title (see tabTitles.ts), as text for the tab bar, sidebar and lists. */
export function TabTitle({ tab }: { readonly tab: Tab }): React.JSX.Element {
  const t = useT();
  if (tab.title) return <>{tab.title}</>;
  const item = primaryItem(tab);
  if (!item) return <>{t('tabs.untitled')}</>;
  // Keyed by the item: each item type titles itself with its own hooks.
  return item.type === 'terminal' ? (
    <TerminalTabTitle key={item.id} tab={tab} item={item} />
  ) : (
    <ItemTabTitle key={item.id} item={item} />
  );
}
