/**
 * Status bar item: the 5-hour and weekly limit percentages of Claude Code (from the opt-in status
 * line bridge) and Codex, with token figures as the fallback, read by main from local files. Main only reads (and watches) them while
 * this item is mounted and the window is visible; the popover with details is a lazy chunk.
 */
import { Fragment, Suspense, useEffect, useState } from 'react';
import { create } from 'zustand';
import type { UsageSummary } from '@shared/usage/types';
import { Region } from '../../components/Region';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { retryableLazy } from '../../workbench/chunks';
import { logWarning } from '../../workbench/report';
import { itemSpoken, toolItems } from './format';
import './usage.css';

interface UsageState {
  readonly summary: UsageSummary | null;
  readonly open: boolean;
  readonly anchor: HTMLElement | null;
}

export const useUsage = create<UsageState>(() => ({ summary: null, open: false, anchor: null }));

export function closeUsage(): void {
  const { anchor } = useUsage.getState();
  useUsage.setState({ open: false });
  anchor?.focus();
}

const UsageBody = retryableLazy(() => import('./UsageBody'), 'usage details');

/** Tells main to read while the item is visible; mirrors its summaries. */
function useUsageSubscription(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let subscribed = false;
    const update = (): void => {
      subscribed = true;
      bridge.usage.watch(document.visibilityState === 'visible');
    };
    const off = bridge.usage.on('changed', (summary) => {
      useUsage.setState({ summary });
    });
    // Never on the startup path: the first read waits until the window is idle.
    const idle = window.requestIdleCallback(
      () => {
        update();
        call(bridge.usage.summary()).then(
          (summary) => {
            if (summary && !useUsage.getState().summary) useUsage.setState({ summary });
          },
          (error: unknown) => {
            logWarning('cannot read usage', error);
          },
        );
      },
      { timeout: 4000 },
    );
    const onVisibility = (): void => {
      if (subscribed) update();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.cancelIdleCallback(idle);
      document.removeEventListener('visibilitychange', onVisibility);
      off();
      if (subscribed) bridge.usage.watch(false);
      useUsage.setState({ summary: null, open: false });
    };
  }, [enabled]);
}

/**
 * The wall clock for the countdowns, advanced once per minute: one timer aligned to the next
 * minute boundary, only while `active` (the item shows a countdown) and the window is visible.
 */
function useMinuteClock(active: boolean): number {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const arm = (): void => {
      stop();
      setClock(Date.now());
      if (document.visibilityState !== 'visible') return;
      timer = setTimeout(arm, 60_000 - (Date.now() % 60_000) + 50);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', arm);
    };
  }, [active]);
  return clock;
}

export function UsageStatusItem(): React.JSX.Element | null {
  const t = useT();
  const enabled = useSettings((state) => state.values['usage.enabled']);
  const claudeDisplay = useSettings((state) => state.values['usage.claudeDisplay']);
  const codexDisplay = useSettings((state) => state.values['usage.codexDisplay']);
  const locale = useSettings((state) => state.translator.locale);
  const { summary, open, anchor } = useUsage();
  useUsageSubscription(enabled);
  const display = { claude: claudeDisplay, codex: codexDisplay };
  // Whether any window has a reset time ahead (the clock only runs for those).
  const counting = toolItems(summary, display, locale, t).some((item) =>
    item.segments.some((segment) => segment.countdown !== undefined),
  );
  const clock = useMinuteClock(enabled && counting);
  const items = toolItems(summary, display, locale, t, clock);
  if (!enabled || !summary || items.length === 0) return null;
  const limited = items.some((item) => item.mode === 'limited');
  const label = `${t('usage.open')}: ${items.map((item) => itemSpoken(item, t)).join('; ')}`;
  return (
    <>
      <button
        type="button"
        className="usage-button"
        data-usage-anchor=""
        data-limited={limited ? 'true' : undefined}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label}
        onClick={(event) => {
          if (open) closeUsage();
          else useUsage.setState({ open: true, anchor: event.currentTarget });
        }}
      >
        {items.map((item) => (
          <span
            key={item.tool}
            className="usage-button__tool"
            data-tool={item.tool}
            data-mode={item.mode}
          >
            <span className="usage-button__name">
              {t(item.tool === 'claude' ? 'usage.item.claude' : 'usage.item.codex')}{' '}
            </span>
            {item.segments.map((segment, index) => (
              <Fragment key={index}>
                {/* Real spaces (the flex gap is only visual) so copied and read text is natural. */}
                {index > 0 && <span className="usage-button__sep"> · </span>}
                <span className="usage-window" data-level={segment.level}>
                  {segment.key !== undefined && (
                    <span className="usage-window__key">{segment.key} </span>
                  )}
                  <span className="usage-button__value" data-level={segment.level}>
                    {segment.value ?? segment.text}
                  </span>
                  {segment.used !== undefined && (
                    <span className="usage-window__meter" aria-hidden="true">
                      <span style={{ width: `${Math.min(100, Math.max(0, segment.used))}%` }} />
                    </span>
                  )}
                  {segment.countdown !== undefined && (
                    <span className="usage-button__reset"> {segment.countdown}</span>
                  )}
                </span>
              </Fragment>
            ))}
          </span>
        ))}
      </button>
      {open && (
        <Region name="usage details">
          <Suspense fallback={null}>
            <UsageBody anchor={anchor} />
          </Suspense>
        </Region>
      )}
    </>
  );
}
