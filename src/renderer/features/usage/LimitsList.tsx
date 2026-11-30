/** One limit window with its bar, and the list of Claude Code's windows (popover and Settings). */
import type { Translate } from '@shared/i18n';
import { limitsAt, type ClaudeLimits, type LimitWindowView } from '@shared/usage/limits';
import { elapsedFraction, limitWindowLength, paceOf, paceTone } from '@shared/usage/pace';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { clockTime, paceTexts, percent, relativeTime } from './format';

type Locale = Parameters<typeof percent>[0];

export function LimitBar({
  label,
  used,
  resetsAt,
  reset,
  now,
  locale,
  lengthMs = null,
  scope = 'limits',
}: {
  readonly label: string;
  /** Null when the value no longer applies (the window has reset). */
  readonly used: number | null;
  readonly resetsAt: number | null;
  readonly reset: boolean;
  readonly now: number;
  readonly locale: Locale;
  /** The window's length when known: the even-pace marker and the pace line need it. */
  readonly lengthMs?: number | null;
  readonly scope?: 'limits' | 'codex';
}): React.JSX.Element {
  const t = useT();
  const codex = scope === 'codex';
  const current = used !== null && !reset;
  const elapsed = current ? elapsedFraction(resetsAt, lengthMs, now) : null;
  const pace = current ? paceOf(used, resetsAt, lengthMs, now) : null;
  const tone = used === null ? null : paceTone(used, pace);
  const level =
    tone === null ? 'none' : tone === 'critical' ? 'high' : tone === 'warn' ? 'mid' : 'low';
  const meta =
    resetsAt === null
      ? null
      : reset
        ? t(codex ? 'usage.codex.reset' : 'usage.limits.reset', {
            relative: relativeTime(locale, resetsAt, now),
          })
        : t(codex ? 'usage.codex.resets' : 'usage.limits.resets', {
            relative: relativeTime(locale, resetsAt, now),
            time: clockTime(locale, resetsAt, now),
          });
  const line = [meta, ...(pace ? paceTexts(t, locale, pace, now) : [])].filter(
    (part): part is string => part !== null,
  );
  return (
    <div className="usage__window" data-limit-window={label}>
      <div className="usage__row">
        <span className="usage__row-label">{label}</span>
        <span className="usage__row-value">
          {used === null
            ? t('usage.item.none')
            : t(codex ? 'usage.codex.used' : 'usage.limits.used', {
                percent: percent(locale, used),
              })}
        </span>
      </div>
      <div
        className="usage__bar"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used ?? 0}
        aria-valuetext={
          elapsed === null
            ? undefined
            : `${percent(locale, used ?? 0)}; ${t('usage.pace.marker', { percent: percent(locale, Math.round(elapsed * 100)) })}`
        }
        data-level={level}
        data-pace={pace?.state}
      >
        <span style={{ width: `${Math.min(100, used ?? 0)}%` }} />
        {elapsed !== null && (
          <i
            className="usage__pace-marker"
            style={{ left: `${elapsed * 100}%` }}
            aria-hidden="true"
          />
        )}
      </div>
      {line.length > 0 && <p className="usage__meta usage__pace">{line.join(' · ')}</p>}
    </div>
  );
}

export function limitLabel(t: Translate, window: LimitWindowView): string {
  switch (window.kind) {
    case 'fiveHour':
      return t('usage.limits.fiveHour');
    case 'sevenDay':
      return t('usage.limits.sevenDay');
    case 'spend':
      return t('usage.limits.spend');
    case 'other':
      // "seven_day_opus" -> "Week · Opus", "five_hour_x" -> "5 hours · X".
      if (/^seven_day[_.-]/i.test(window.key))
        return t('usage.limits.otherWeek', { name: window.name });
      if (/^five_hour[_.-]/i.test(window.key))
        return t('usage.limits.otherFiveHour', { name: window.name });
      return t('usage.limits.other', { name: window.name });
  }
}

/**
 * A model-specific window ("seven_day_opus"): Claude Code reports them, but they repeat the
 * general windows per model and are left out (owner feedback: no "Week · <model>" rows).
 */
function modelWindow(window: LimitWindowView): boolean {
  return window.kind === 'other' && /^(seven_day|five_hour)[_.-]/i.test(window.key);
}

/** The windows Claude Code reported (general and spend ones, not per model), plus "as of". */
export function ClaudeLimitsList({
  limits,
  now,
}: {
  readonly limits: ClaudeLimits;
  readonly now: number;
}): React.JSX.Element {
  const t = useT();
  const locale = useSettings((state) => state.translator.locale);
  const current = limitsAt(limits, now) ?? limits;
  return (
    <div data-limits-list="" data-stale={current.stale ? 'true' : undefined}>
      {current.windows
        .filter((window) => !modelWindow(window))
        .map((window) => {
          const out = current.stale || window.stale;
          return (
            <LimitBar
              key={window.key}
              label={limitLabel(t, window)}
              used={out ? null : window.usedPercent}
              resetsAt={window.resetsAt}
              reset={out}
              now={now}
              locale={locale}
              lengthMs={limitWindowLength(window)}
            />
          );
        })}
      <p className="usage__meta">
        {t('usage.limits.asOf', {
          time: `${clockTime(locale, current.asOf, now)} (${relativeTime(locale, current.asOf, now)})`,
        })}
      </p>
      {current.stale && <p className="usage__meta">{t('usage.limits.stale')}</p>}
    </div>
  );
}
