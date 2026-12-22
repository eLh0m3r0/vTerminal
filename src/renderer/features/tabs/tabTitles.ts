/**
 * Tab titles (UX review 2, U2/U3). A tab's title is stable — it does not follow the focus:
 * the name the user gave it, else its primary terminal (the first terminal of its layout:
 * "process — folder", or for an agent session "Claude — folder · done"), else its first item.
 * The focused item's own name is shown only in its pane header.
 */
import type { AgentView } from '@shared/agents/machine';
import { agentDisplayName } from '@shared/agents/names';
import type { Translate } from '@shared/i18n';
import type { PaneItem, PaneItemOf } from '@shared/items';
import { allItems } from '@shared/layout';
import type { SessionInfo } from '@shared/protocol/messages';
import type { Tab } from '@shared/state/schema';
import { userHome } from '../../app/appInfo';
import { basename } from '../../workbench/paths';

/** The item a tab is named after: its first terminal, else its first item. */
export function primaryItem(tab: Tab): PaneItem | null {
  const items = allItems(tab.layout);
  return items.find((item) => item.type === 'terminal') ?? items[0] ?? null;
}

const SHORT_STATE = {
  working: 'agents.short.working',
  waiting: 'agents.short.waiting',
  done: 'agents.short.done',
} as const;

/** A folder as a title part: "~" for the home folder, "/" for the root, else its name. */
function folderLabel(path: string, home: string): string {
  return home !== '' && path === home ? '~' : basename(path);
}

/**
 * The foreground program as a name: "/bin/zsh" and the login shell's "-zsh" are "zsh"; the pty
 * helper seen for a moment while a shell starts is no program of the user's (QA Q4).
 */
export function programName(foreground: string | null): string | null {
  if (foreground === null || foreground === '') return null;
  const name = basename(foreground).replace(/^-/, '');
  return name === '' || name === 'spawn-helper' ? null : name;
}

/**
 * Title of a terminal: agent + folder (+ state), else the program's own title, else the
 * foreground program + folder, else the folder. A recovered terminal (one vTerminal found
 * in no layout) always names its program — "zsh — ~", "sh — /", "ssh — app" — since a bare
 * folder says nothing about a session nobody placed. A saved command's terminal is named after
 * the command (SPEC §4.2) — the name the user gave it says more than the program it runs or the
 * title that program sets; an agent in it keeps its name and state, with the command's name in
 * place of the folder.
 */
export function terminalTitle(
  t: Translate,
  item: PaneItemOf<'terminal'>,
  info: SessionInfo | undefined,
  agent: AgentView | undefined,
  home: string = userHome(),
): string {
  const { recovered } = item.props;
  const remote = recovered?.remote === true;
  // An SSH session's cwd is its remote folder (the daemon reports none for it); without a known
  // host that folder is unknown too.
  const folder = !remote
    ? folderLabel(info?.cwd ?? item.props.cwd, home)
    : recovered.host !== undefined
      ? basename(item.props.cwd)
      : t('sessions.recovered.remoteFolder');
  const label = item.props.savedCommand?.name;
  if (agent) {
    const name = `${agentDisplayName(agent.agent)} — ${label ?? folder}`;
    return agent.state === 'idle' ? name : `${name} · ${t(SHORT_STATE[agent.state])}`;
  }
  if (label !== undefined) return label;
  if (info?.title) return info.title;
  const shell = info ? basename(info.file) : null;
  const program = programName(info?.foreground ?? null);
  if (program !== null && program !== shell && info?.status === 'running')
    return `${program} — ${folder}`;
  if (recovered) return `${remote ? 'ssh' : (shell ?? recovered.program)} — ${folder}`;
  return folder;
}

type Infos = Readonly<Record<string, SessionInfo>>;
type Views = Readonly<Record<string, AgentView>>;

const ordinalCache = new WeakMap<
  readonly Tab[],
  { t: Translate; infos: Infos; views: Views; ordinals: ReadonlyMap<string, number> }
>();

/**
 * For every tab titled by its terminal: which of the tabs with that title it is, from 1. Kept
 * until anything it depends on changes, so all tabs of a workspace share one pass.
 */
export function titleOrdinals(
  t: Translate,
  tabs: readonly Tab[],
  infos: Infos,
  views: Views,
): ReadonlyMap<string, number> {
  const cached = ordinalCache.get(tabs);
  if (cached?.t === t && cached.infos === infos && cached.views === views) return cached.ordinals;
  const counts = new Map<string, number>();
  const ordinals = new Map<string, number>();
  for (const tab of tabs) {
    if (tab.title) continue;
    const item = primaryItem(tab);
    if (item?.type !== 'terminal') continue;
    const id = item.props.sessionId;
    const title = terminalTitle(t, item, infos[id], views[id]);
    const ordinal = (counts.get(title) ?? 0) + 1;
    counts.set(title, ordinal);
    ordinals.set(tab.id, ordinal);
  }
  ordinalCache.set(tabs, { t, infos, views, ordinals });
  return ordinals;
}
