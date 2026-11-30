/**
 * Attention list (SPEC §14 P0): a popover listing agent sessions that wait for the user, work,
 * or recently exited. Opened from the status bar, the workspaces sidebar or ⇧⌥⌘A.
 */
import { Suspense } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { Region } from '../../components/Region';
import { useT } from '../../i18n';
import { retryableLazy } from '../../workbench/chunks';
import { useAgents } from './store';
import './agents.css';

interface AttentionState {
  readonly open: boolean;
  /** Element to anchor to and to return focus to. */
  readonly anchor: HTMLElement | null;
}

export const useAttention = create<AttentionState>(() => ({ open: false, anchor: null }));

export function openAttention(anchor: HTMLElement | null = null): void {
  const fallback =
    anchor ?? document.querySelector<HTMLElement>('[data-attention-anchor="status"]');
  useAttention.setState({ open: true, anchor: fallback });
}

export function closeAttention(): void {
  const { anchor } = useAttention.getState();
  useAttention.setState({ open: false });
  anchor?.focus();
}

export function toggleAttention(anchor: HTMLElement): void {
  if (useAttention.getState().open) closeAttention();
  else openAttention(anchor);
}

// The list itself is a lazy chunk: it is only needed once the popover opens.
const AttentionBody = retryableLazy(() => import('./AttentionBody'), 'attention list');

export function AttentionPopover(): React.JSX.Element | null {
  const { open, anchor } = useAttention(useShallow((state) => state));
  return open ? (
    <Region name="attention list">
      <Suspense fallback={null}>
        <AttentionBody anchor={anchor} />
      </Suspense>
    </Region>
  ) : null;
}

/** Button that opens the attention list; shows how many agents wait. */
export function AttentionButton({
  placement,
}: {
  readonly placement: 'status' | 'sidebar';
}): React.JSX.Element | null {
  const t = useT();
  const counts = useAgents(
    useShallow((state) => {
      const views = Object.values(state.views);
      return {
        any: views.length,
        waiting: views.filter((view) => view.state === 'waiting').length,
        working: views.filter((view) => view.state === 'working').length,
      };
    }),
  );
  const open = useAttention((state) => state.open);
  // Nothing waiting or working: nothing to attend to, so no badge (QA Q12; the list stays
  // reachable from the palette).
  if (counts.any === 0 || (counts.waiting === 0 && counts.working === 0 && !open)) return null;
  const label =
    counts.waiting > 0
      ? t('agents.attention.openWithCount', { count: counts.waiting })
      : t('agents.attention.open');
  return (
    <button
      type="button"
      className={`attention-button attention-button--${placement}`}
      data-attention-anchor={placement}
      data-waiting={counts.waiting > 0 ? 'true' : undefined}
      aria-label={label}
      aria-expanded={open}
      aria-haspopup="dialog"
      title={label}
      onClick={(event) => {
        toggleAttention(event.currentTarget);
      }}
    >
      <span
        className={`agent-dot agent-dot--${counts.waiting > 0 ? 'waiting' : counts.working > 0 ? 'working' : 'idle'}`}
        aria-hidden="true"
      />
      {counts.waiting > 0 ? (
        <span className="attention-button__count" aria-hidden="true">
          {counts.waiting}
        </span>
      ) : (
        placement === 'status' && (
          <span className="attention-button__count" aria-hidden="true">
            {t('agents.attention.title')}
          </span>
        )
      )}
    </button>
  );
}
