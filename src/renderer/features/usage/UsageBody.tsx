/** The usage popover's content (a lazy chunk, see UsageStatusItem.tsx). Numbers only. */
import { useEffect, useRef, useState } from 'react';
import { bridge, call } from '../../ipc';
import { logWarning } from '../../workbench/report';
import type { Translate } from '@shared/i18n';
import {
  totalTokens,
  type ClaudeUsage,
  type CodexUsage,
  type CodexWindow,
  type TokenCounts,
  type TokenTotals,
} from '@shared/usage/types';
import { IconButton } from '../../components/Button';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { clockTime, compactTokens, fullTokens, relativeTime, visibleTools } from './format';
import { limitsAt } from '@shared/usage/limits';
import type { UsageSummary } from '@shared/usage/types';
import { ClaudeLimitsList, LimitBar } from './LimitsList';
import { useBridgeStatus } from './BridgePanel';
import { closeUsage, useUsage } from './UsageStatusItem';
import { openSettings } from '../../workbench/open';
import { Button } from '../../components/Button';

const WIDTH = 340;

/** Above or below its anchor, inside the window. */
function placement(anchor: HTMLElement | null): React.CSSProperties {
  const rect = anchor?.getBoundingClientRect();
  if (!rect) return { bottom: 40, right: 16 };
  const left = Math.min(Math.max(8, rect.right - WIDTH), window.innerWidth - WIDTH - 8);
  return rect.top > window.innerHeight / 2
    ? { bottom: window.innerHeight - rect.top + 6, left }
    : { top: rect.bottom + 6, left };
}

interface Formats {
  readonly t: Translate;
  readonly locale: Parameters<typeof compactTokens>[0];
  readonly now: number;
}

function Breakdown({ f, tokens }: { readonly f: Formats; readonly tokens: TokenCounts }) {
  const rows: [string, number][] = [
    [f.t('usage.tokens.input'), tokens.input],
    [f.t('usage.tokens.output'), tokens.output],
    [f.t('usage.tokens.cacheRead'), tokens.cacheRead],
    [f.t('usage.tokens.cacheWrite'), tokens.cacheWrite],
  ];
  return (
    <dl className="usage__breakdown">
      {rows.map(([label, value]) => (
        <div key={label} className="usage__cell">
          <dt>{label}</dt>
          <dd title={fullTokens(f.locale, value)}>{compactTokens(f.locale, value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function TotalRow({
  f,
  label,
  totals,
}: {
  readonly f: Formats;
  readonly label: string;
  readonly totals: TokenTotals;
}) {
  const total = totalTokens(totals.tokens);
  return (
    <div className="usage__row">
      <span className="usage__row-label">{label}</span>
      <span className="usage__row-value" title={fullTokens(f.locale, total)}>
        {compactTokens(f.locale, total)}
      </span>
    </div>
  );
}

/** Why there are no percentages, with a one-click way to the setting. */
function LimitsHint(): React.JSX.Element | null {
  const t = useT();
  const { status } = useBridgeStatus();
  if (status === null) return null;
  const waiting = status.state === 'installed';
  return (
    <div className="usage__hint" data-limits-hint={waiting ? 'waiting' : 'off'}>
      <p className="usage__meta">{waiting ? t('usage.limits.waiting') : t('usage.limits.off')}</p>
      {!waiting && (
        <Button
          variant="ghost"
          onClick={() => {
            closeUsage();
            openSettings('agents', 'claudeBridge');
          }}
        >
          {t('usage.limits.show')}
        </Button>
      )}
    </div>
  );
}

function ClaudeSection({ f, usage }: { readonly f: Formats; readonly usage: ClaudeUsage }) {
  const { t, locale, now } = f;
  const block = usage.block && usage.block.end > now ? usage.block : null;
  const limit = usage.limit && usage.limit.resetsAt > now ? usage.limit : null;
  return (
    <section className="usage__section" aria-labelledby="usage-claude" data-tool="claude">
      <h3 id="usage-claude" className="usage__tool">
        {t('usage.tools.claude')}
      </h3>
      {usage.status === 'unavailable' ? (
        <p className="usage__note">{t('usage.unavailable')}</p>
      ) : (
        <>
          {usage.limits && !(limitsAt(usage.limits, now) ?? usage.limits).stale ? (
            <ClaudeLimitsList limits={usage.limits} now={now} />
          ) : (
            <LimitsHint />
          )}
          {limit && (
            <p className="usage__limit" role="status">
              {t('usage.claude.limit', {
                relative: relativeTime(locale, limit.resetsAt, now),
                time: clockTime(locale, limit.resetsAt, now),
              })}
            </p>
          )}
          {block ? (
            <div className="usage__block">
              <div className="usage__row">
                <span className="usage__row-label">{t('usage.claude.block')}</span>
                <span
                  className="usage__row-value usage__row-value--big"
                  title={fullTokens(locale, totalTokens(block.totals.tokens))}
                >
                  {compactTokens(locale, totalTokens(block.totals.tokens))}
                </span>
              </div>
              <p className="usage__meta">
                {t('usage.claude.blockSpan', {
                  start: clockTime(locale, block.start, now),
                  end: clockTime(locale, block.end, now),
                  relative: relativeTime(locale, block.end, now),
                })}
              </p>
              <details className="usage__details">
                <summary>{t('usage.claude.details')}</summary>
                <Breakdown f={f} tokens={block.totals.tokens} />
                {block.totals.models.length > 1 && (
                  <ul className="usage__models">
                    {block.totals.models.map((model) => (
                      <li key={model.model}>
                        <span className="usage__model">{model.model}</span>
                        <span>{compactTokens(locale, totalTokens(model.tokens))}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </div>
          ) : (
            <p className="usage__meta">{t('usage.claude.noBlock')}</p>
          )}
          <TotalRow f={f} label={t('usage.claude.today')} totals={usage.today} />
          <TotalRow f={f} label={t('usage.claude.week')} totals={usage.week} />
          {usage.partial && <p className="usage__meta">{t('usage.claude.partial')}</p>}
        </>
      )}
    </section>
  );
}

function WindowBar({
  f,
  label,
  window: limit,
}: {
  readonly f: Formats;
  readonly label: string;
  readonly window: CodexWindow;
}) {
  const { locale, now } = f;
  const reset = limit.reset || limit.resetsAt <= now || limit.usedPercent === null;
  return (
    <LimitBar
      label={label}
      used={reset ? null : limit.usedPercent}
      resetsAt={limit.resetsAt}
      reset={reset}
      now={now}
      locale={locale}
      lengthMs={limit.windowMinutes > 0 ? limit.windowMinutes * 60_000 : null}
      scope="codex"
    />
  );
}

function windowLabel(t: Translate, limit: CodexWindow, fallback: 'primary' | 'secondary'): string {
  if (limit.windowMinutes === 300) return t('usage.codex.primary');
  if (limit.windowMinutes === 10080) return t('usage.codex.secondary');
  if (limit.windowMinutes % 60 === 0)
    return t('usage.codex.window', { hours: limit.windowMinutes / 60 });
  return t(fallback === 'primary' ? 'usage.codex.primary' : 'usage.codex.secondary');
}

function CodexSection({ f, usage }: { readonly f: Formats; readonly usage: CodexUsage }) {
  const { t, locale, now } = f;
  return (
    <section className="usage__section" aria-labelledby="usage-codex" data-tool="codex">
      <h3 id="usage-codex" className="usage__tool">
        {t('usage.tools.codex')}
      </h3>
      {usage.status === 'unavailable' ? (
        <p className="usage__note">{t('usage.unavailable')}</p>
      ) : (
        <>
          {usage.primary && (
            <WindowBar
              f={f}
              label={windowLabel(t, usage.primary, 'primary')}
              window={usage.primary}
            />
          )}
          {usage.secondary && (
            <WindowBar
              f={f}
              label={windowLabel(t, usage.secondary, 'secondary')}
              window={usage.secondary}
            />
          )}
          {!usage.primary && !usage.secondary && (
            <p className="usage__meta">{t('usage.codex.noLimits')}</p>
          )}
          {usage.asOf !== null && (
            <p className="usage__meta">
              {t('usage.codex.asOf', {
                time: `${clockTime(locale, usage.asOf, now)} (${relativeTime(locale, usage.asOf, now)})`,
              })}
            </p>
          )}
          <div className="usage__row">
            <span className="usage__row-label">{t('usage.codex.today')}</span>
            <span className="usage__row-value" title={fullTokens(locale, totalTokens(usage.today))}>
              {compactTokens(locale, totalTokens(usage.today))}
            </span>
          </div>
        </>
      )}
    </section>
  );
}

export default function UsageBody({
  anchor,
}: {
  readonly anchor: HTMLElement | null;
}): React.JSX.Element {
  const t = useT();
  const locale = useSettings((state) => state.translator.locale);
  const summary = useUsage((state) => state.summary);
  const [now, setNow] = useState(() => Date.now());
  const [position] = useState(() => placement(anchor));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Only while open: relative times stay fresh.
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    rootRef.current?.focus();
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || anchor?.contains(target)) return;
      useUsage.setState({ open: false });
    };
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [anchor]);

  const [scanning, setScanning] = useState(false);
  const [about, setAbout] = useState(false);
  const refresh = (): void => {
    setScanning(true);
    call(bridge.usage.refresh()).then(
      (next: UsageSummary | null) => {
        if (next) useUsage.setState({ summary: next });
        setNow(Date.now());
        setScanning(false);
      },
      (error: unknown) => {
        logWarning('cannot refresh usage', error);
        setScanning(false);
      },
    );
  };
  // When the numbers were last reported (Claude Code's status line, Codex's log): never "now".
  const reported = [summary?.claude.limits?.asOf, summary?.codex.asOf].filter(
    (time): time is number => typeof time === 'number',
  );
  const updated = reported.length > 0 ? Math.max(...reported) : null;
  const f: Formats = { t, locale, now };
  const tools = visibleTools(summary);
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="usage"
      style={position}
      role="dialog"
      aria-label={t('usage.title')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeUsage();
        }
      }}
    >
      <header className="usage__header">
        <span className="usage__title">{t('usage.title')}</span>
        {updated !== null && (
          <span className="usage__updated" data-usage-updated="">
            {now - updated < 60_000
              ? t('usage.pace.updatedNow')
              : t('usage.pace.updated', { relative: relativeTime(locale, updated, now) })}
          </span>
        )}
        <IconButton
          size="sm"
          icon="restart"
          className="usage__refresh"
          label={scanning ? t('usage.pace.refreshing') : t('usage.pace.refresh')}
          disabled={scanning}
          onClick={refresh}
        />
        <IconButton
          size="sm"
          icon="info"
          className="usage__about"
          label={t('usage.pace.about')}
          pressed={about}
          aria-expanded={about}
          aria-controls="usage-about"
          onClick={() => {
            setAbout((open) => !open);
          }}
        />
        <IconButton size="sm" icon="close" label={t('common.close')} onClick={closeUsage} />
      </header>
      {/* What the even-pace line means and where the numbers come from: on demand only. */}
      {about && (
        <div id="usage-about" className="usage__about-text" role="note">
          <p>{t('usage.pace.footnote')}</p>
          <p>{t('usage.estimated')}</p>
        </div>
      )}
      <div className="usage__content">
        {summary && tools.claude && <ClaudeSection f={f} usage={summary.claude} />}
        {summary && tools.codex && <CodexSection f={f} usage={summary.codex} />}
        {!summary && <p className="usage__meta">{t('usage.loading')}</p>}
      </div>
    </div>
  );
}
