/** The attention list's popover content (a lazy chunk, see AttentionList.tsx). */
import { useEffect, useRef, useState } from 'react';
import { agentDisplayName } from '@shared/agents/names';
import { IconButton } from '../../components/Button';
import { useT } from '../../i18n';
import { useWorkspaces } from '../../store/workspace';
import { TabTitle } from '../tabs/TabTitle';
import { describeAgent, sinceLabel } from './labels';
import { locatedAgents, revealSession, type LocatedAgent } from './reveal';
import { useAgents } from './store';
import './agents.css';

import { closeAttention, useAttention } from './AttentionList';

const ORDER = { waiting: 0, working: 1, done: 2, idle: 3 } as const;

function TabName({ agent }: { readonly agent: LocatedAgent }): React.JSX.Element {
  return <TabTitle tab={agent.location.tab} />;
}

/** Where the popover goes: next to its anchor, opening towards the larger side. */
function placement(anchor: HTMLElement | null): React.CSSProperties {
  const rect = anchor?.getBoundingClientRect();
  if (!rect) return { top: 64, right: 16 };
  const width = 340;
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
  return rect.top > window.innerHeight / 2
    ? { bottom: window.innerHeight - rect.top + 6, left }
    : { top: rect.bottom + 6, left };
}

export default function AttentionBody({
  anchor,
}: {
  readonly anchor: HTMLElement | null;
}): React.JSX.Element {
  const t = useT();
  // Re-render when agents or layouts change while open.
  useAgents((state) => state.views);
  useWorkspaces((state) => state.workspaces);
  const [now, setNow] = useState(() => Date.now());
  const [position] = useState(() => placement(anchor));
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    // Only while the list is open: relative times stay fresh.
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 10_000);
    const first = listRef.current?.querySelector<HTMLElement>('[role="option"]');
    (first ?? rootRef.current)?.focus();
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || anchor?.contains(target)) return;
      useAttention.setState({ open: false });
    };
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [anchor]);

  const agents = locatedAgents().sort(
    (a, b) => ORDER[a.view.state] - ORDER[b.view.state] || a.view.since - b.view.since,
  );
  const groups: { key: keyof typeof ORDER; label: string; items: LocatedAgent[] }[] = [
    { key: 'waiting', label: t('agents.attention.waiting'), items: [] },
    { key: 'working', label: t('agents.attention.working'), items: [] },
    { key: 'done', label: t('agents.attention.finished'), items: [] },
    { key: 'idle', label: t('agents.attention.idle'), items: [] },
  ];
  for (const agent of agents) groups.find((g) => g.key === agent.view.state)?.items.push(agent);

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAttention();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const options = [...(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const index = options.indexOf(document.activeElement as HTMLElement);
    const next =
      options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length];
    next?.focus();
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="attention"
      style={position}
      role="dialog"
      aria-label={t('agents.attention.title')}
      onKeyDown={onKeyDown}
    >
      <header className="attention__header">
        <span className="attention__title">{t('agents.attention.title')}</span>
        <IconButton size="sm" icon="close" label={t('common.close')} onClick={closeAttention} />
      </header>
      {agents.length === 0 ? (
        <div className="attention__empty">
          <p className="attention__empty-title">{t('agents.attention.empty')}</p>
          <p className="attention__empty-hint">{t('agents.attention.emptyHint')}</p>
        </div>
      ) : (
        <ul
          className="attention__list"
          role="listbox"
          ref={listRef}
          aria-label={t('agents.attention.title')}
        >
          {groups
            .filter((group) => group.items.length > 0)
            .map((group) => (
              <li key={group.key} role="presentation" className="attention__group">
                <div className="attention__group-label" role="presentation">
                  {group.label}
                </div>
                <ul role="group" aria-label={group.label} className="attention__items">
                  {group.items.map((agent) => (
                    <li
                      key={agent.sessionId}
                      role="option"
                      aria-selected={false}
                      tabIndex={-1}
                      className="attention__item"
                      data-session-id={agent.sessionId}
                      data-agent-state={agent.view.state}
                      onClick={() => {
                        useAttention.setState({ open: false });
                        revealSession(agent.sessionId);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          useAttention.setState({ open: false });
                          revealSession(agent.sessionId);
                        }
                      }}
                    >
                      <span
                        className={`agent-dot agent-dot--${agent.view.state}`}
                        aria-hidden="true"
                      />
                      <span className="attention__main">
                        <span className="attention__line">
                          <span className="attention__agent">
                            {agentDisplayName(agent.view.agent)}
                          </span>
                          <span className="attention__state">{describeAgent(t, agent.view)}</span>
                          <span className="attention__time">
                            {sinceLabel(t, agent.view.since, now)}
                          </span>
                        </span>
                        {agent.view.message && (
                          <span className="attention__message">{agent.view.message}</span>
                        )}
                        <span className="attention__location">
                          <span
                            className="attention__swatch"
                            style={{
                              background: `var(--workspace-${agent.location.workspace.color})`,
                            }}
                            aria-hidden="true"
                          />
                          {agent.location.workspace.name}
                          <span aria-hidden="true">›</span>
                          <TabName agent={agent} />
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
