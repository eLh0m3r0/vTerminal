/** Locale-aware formatting of token counts, percentages and times for the usage indicator. */
import type { Locale, Translate } from '@shared/i18n';
import { countdownParts } from '@shared/usage/countdown';
import { currentWindows } from '@shared/usage/limits';
import { paceOf, paceTone, type Pace } from '@shared/usage/pace';
import { totalTokens, type CodexWindow, type UsageSummary } from '@shared/usage/types';

export function compactTokens(locale: Locale, value: number): string {
  return new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: value < 1e6 ? 0 : 1,
  }).format(value);
}

export function fullTokens(locale: Locale, value: number): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function percent(locale: Locale, value: number): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(
    value / 100,
  );
}

/** "in 2 hours", "3 minutes ago", "tomorrow"… */
export function relativeTime(locale: Locale, target: number, now: number): string {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const minutes = Math.round((target - now) / 60_000);
  if (Math.abs(minutes) < 90) return format.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 36) return format.format(hours, 'hour');
  return format.format(Math.round(hours / 24), 'day');
}

/** "14:05" today, "Thu 14:05" another day. */
export function clockTime(locale: Locale, time: number, now: number): string {
  const sameDay = new Date(time).toDateString() === new Date(now).toDateString();
  return new Intl.DateTimeFormat(locale, {
    ...(sameDay ? {} : { weekday: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
  }).format(time);
}

/** A tool appears in the status bar once it has something to say. */
export function visibleTools(summary: UsageSummary | null): {
  claude: boolean;
  codex: boolean;
} {
  const shown = (status: string | undefined): boolean =>
    status === 'ok' || status === 'unavailable';
  return { claude: shown(summary?.claude.status), codex: shown(summary?.codex.status) };
}

export type UsageDisplay = 'percent' | 'tokens' | 'hidden';
export type UsageLevel = 'normal' | 'warn' | 'critical';

/** Warning colour from 80 %, a stronger one from 95 %. */
export function usageLevel(value: number): UsageLevel {
  return value >= 95 ? 'critical' : value >= 80 ? 'warn' : 'normal';
}

export interface ItemSegment {
  readonly text: string;
  readonly level: UsageLevel;
  /** A limit window: its short name ("5h", "7d"), its percentage ("68 %") and the raw value. */
  readonly key?: string;
  readonly value?: string;
  readonly used?: number;
  /** Time until the window resets, compact ("22m", "6d 13h"); absent when unknown or past. */
  readonly countdown?: string;
  /** The segment read aloud: "5-hour limit 68 percent, resets in 22 minutes". */
  readonly spoken?: string;
}

/** "<1m", "22m", "2h 5m", "1d", "6d 13h": two units at most; null for an unknown or past time. */
export function countdownText(t: Translate, target: number | null, now: number): string | null {
  const parts = countdownParts(target, now);
  if (!parts) return null;
  const unit = (key: 'd' | 'h' | 'm', n: number): string => t(`usage.countdown.${key}`, { n });
  if (parts.days > 0)
    return [unit('d', parts.days), ...(parts.hours > 0 ? [unit('h', parts.hours)] : [])].join(' ');
  if (parts.hours > 0)
    return [unit('h', parts.hours), ...(parts.minutes > 0 ? [unit('m', parts.minutes)] : [])].join(
      ' ',
    );
  return parts.minutes > 0 ? unit('m', parts.minutes) : t('usage.countdown.underMinute');
}

export interface ToolItem {
  readonly tool: 'claude' | 'codex';
  /** `percent`: limit percentages; `tokens`: a token figure; `limited`: Claude's limit was hit. */
  readonly mode: 'percent' | 'tokens' | 'limited';
  /** Percentages wanted but not known (bridge off, no data yet, stale): tokens shown instead. */
  readonly fallback: boolean;
  readonly segments: readonly ItemSegment[];
}

const WEEK_MINUTES = 10_080;
const FIVE_HOUR_MINUTES = 300;

/** What the status bar shows for each tool, by the per-tool display setting. */
export function toolItems(
  summary: UsageSummary | null,
  display: { readonly claude: UsageDisplay; readonly codex: UsageDisplay },
  locale: Locale,
  t: Translate,
  /** The wall clock for the countdowns (the summary's own time when omitted). */
  clock?: number,
): ToolItem[] {
  if (!summary) return [];
  const now = summary.generatedAt;
  const tick = clock ?? now;
  const items: ToolItem[] = [];
  const { claude, codex } = summary;
  const seg = (text: string, level: UsageLevel = 'normal'): ItemSegment => ({ text, level });
  const pct = (
    key: 'usage.item.fiveHour' | 'usage.item.week',
    value: number,
    resetsAt: number | null,
  ): ItemSegment => {
    const countdown = countdownText(t, resetsAt, tick);
    const week = key === 'usage.item.week';
    const spokenKey = week ? 'usage.item.weekSpoken' : 'usage.item.fiveHourSpoken';
    const spoken = t(spokenKey, { value: Math.round(value) });
    // Warning from 80 % or when used faster than an even pace, critical from 95 %.
    const tone = paceTone(
      value,
      paceOf(value, resetsAt, (week ? WEEK_MINUTES : FIVE_HOUR_MINUTES) * 60_000, tick),
    );
    return {
      ...seg(t(key, { percent: percent(locale, value) }), tone === 'ok' ? 'normal' : tone),
      key: t(week ? 'usage.item.weekKey' : 'usage.item.fiveHourKey'),
      value: percent(locale, value),
      used: value,
      ...(countdown && resetsAt !== null
        ? {
            countdown,
            spoken: `${spoken}, ${t('usage.item.resetsSpoken', { relative: relativeTime(locale, resetsAt, tick) })}`,
          }
        : { spoken }),
    };
  };

  if (display.claude !== 'hidden' && (claude.status === 'ok' || claude.status === 'unavailable')) {
    const windows = currentWindows(claude.limits);
    const fiveHour = windows.find((w) => w.kind === 'fiveHour');
    const sevenDay = windows.find((w) => w.kind === 'sevenDay');
    const wanted = display.claude === 'percent';
    if (wanted && (fiveHour || sevenDay)) {
      items.push({
        tool: 'claude',
        mode: 'percent',
        fallback: false,
        segments: [
          ...(fiveHour
            ? [pct('usage.item.fiveHour', fiveHour.usedPercent, fiveHour.resetsAt)]
            : []),
          ...(sevenDay ? [pct('usage.item.week', sevenDay.usedPercent, sevenDay.resetsAt)] : []),
        ],
      });
    } else {
      const limited = claude.limit !== null && claude.limit.resetsAt > now;
      const block = claude.block && claude.block.end > now ? claude.block : null;
      items.push({
        tool: 'claude',
        mode: limited ? 'limited' : 'tokens',
        fallback: wanted,
        segments: [
          seg(
            limited
              ? t('usage.item.limitReached')
              : claude.status === 'ok' && block
                ? compactTokens(locale, totalTokens(block.totals.tokens))
                : t('usage.item.none'),
          ),
        ],
      });
    }
  }

  if (display.codex !== 'hidden' && (codex.status === 'ok' || codex.status === 'unavailable')) {
    const segments: ItemSegment[] = [];
    [codex.primary, codex.secondary].forEach((window: CodexWindow | null, index) => {
      if (!window || window.reset || window.resetsAt <= now || window.usedPercent === null) return;
      const week =
        window.windowMinutes === WEEK_MINUTES ||
        (window.windowMinutes !== FIVE_HOUR_MINUTES && index === 1);
      segments.push(
        pct(week ? 'usage.item.week' : 'usage.item.fiveHour', window.usedPercent, window.resetsAt),
      );
    });
    if (display.codex === 'percent' && segments.length > 0)
      items.push({ tool: 'codex', mode: 'percent', fallback: false, segments });
    else
      items.push({
        tool: 'codex',
        mode: 'tokens',
        fallback: display.codex === 'percent',
        segments: [
          seg(
            display.codex === 'tokens' && codex.status === 'ok'
              ? compactTokens(locale, totalTokens(codex.today))
              : t('usage.item.none'),
          ),
        ],
      });
  }
  return items;
}

/** The plain text of an item ("Claude 5h 42% · week 18%"), for the accessible name. */
export function itemText(item: ToolItem, t: Translate): string {
  const tool = t(item.tool === 'claude' ? 'usage.tools.claude' : 'usage.tools.codex');
  return `${tool} ${item.segments.map((s) => s.text).join(' · ')}`;
}

/** "25% under pace", "At this pace: ~73% used by reset" / "… runs out in 4d 5h". */
export function paceTexts(t: Translate, locale: Locale, pace: Pace, now: number): string[] {
  const points = percent(locale, Math.round(Math.abs(pace.difference)));
  const texts = [
    pace.state === 'on'
      ? t('usage.pace.on')
      : t(pace.state === 'under' ? 'usage.pace.under' : 'usage.pace.over', { percent: points }),
  ];
  if (pace.projected < 100)
    texts.push(
      t('usage.pace.projection', { percent: percent(locale, Math.round(pace.projected)) }),
    );
  else if (pace.runsOutInMs !== null)
    texts.push(
      t('usage.pace.runsOut', {
        time: countdownText(t, now + pace.runsOutInMs, now) ?? t('usage.countdown.underMinute'),
      }),
    );
  return texts;
}

/** The item read aloud: each window with its percentage and when it resets. */
export function itemSpoken(item: ToolItem, t: Translate): string {
  const tool = t(item.tool === 'claude' ? 'usage.tools.claude' : 'usage.tools.codex');
  return `${tool}: ${item.segments.map((s) => s.spoken ?? s.text).join(', ')}`;
}
