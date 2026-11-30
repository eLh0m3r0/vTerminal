import { describe, expect, it } from 'vitest';
import '@shared/i18n/all';
import { createTranslator } from '../../../src/shared/i18n';
import { countdownParts } from '../../../src/shared/usage/countdown';
import {
  DAY_MS,
  HOUR_MS,
  elapsedFraction,
  paceOf,
  paceTone,
  windowLengthMs,
} from '../../../src/shared/usage/pace';
import { countdownText, paceTexts } from '../../../src/renderer/features/usage/format';

const NOW = 1_800_000_000_000;
const FIVE_HOURS = 5 * HOUR_MS;
const WEEK = 7 * DAY_MS;

describe('countdown', () => {
  const text = (locale: 'en' | 'cs', ms: number | null): string | null =>
    countdownText(createTranslator(locale).t, ms === null ? null : NOW + ms, NOW);
  const cases: [string, number, string, string][] = [
    ['59 s', 59_000, '<1m', '<1 min'],
    ['60 s', 60_000, '1m', '1 min'],
    ['22 min', 22 * 60_000, '22m', '22 min'],
    ['59 min', 59 * 60_000, '59m', '59 min'],
    ['1 h', HOUR_MS, '1h', '1 h'],
    ['2 h 5 min', 2 * HOUR_MS + 5 * 60_000, '2h 5m', '2 h 5 min'],
    ['23 h 59 min', 23 * HOUR_MS + 59 * 60_000, '23h 59m', '23 h 59 min'],
    ['1 d', DAY_MS, '1d', '1 d'],
    ['6 d 13 h', 6 * DAY_MS + 13 * HOUR_MS + 59 * 60_000, '6d 13h', '6 d 13 h'],
    ['6 d 23 h', 6 * DAY_MS + 23 * HOUR_MS, '6d 23h', '6 d 23 h'],
  ];
  for (const [name, ms, en, cs] of cases)
    it(`formats ${name}`, () => {
      expect(text('en', ms)).toBe(en);
      expect(text('cs', ms)).toBe(cs);
    });

  it('is absent for a past, current or unknown reset time', () => {
    expect(text('en', 0)).toBeNull();
    expect(text('en', -1000)).toBeNull();
    expect(text('en', null)).toBeNull();
    expect(countdownParts(Number.NaN, NOW)).toBeNull();
  });
});

describe('window length', () => {
  it('knows the Claude windows and infers others from the key', () => {
    expect(windowLengthMs('five_hour')).toBe(FIVE_HOURS);
    expect(windowLengthMs('seven_day')).toBe(WEEK);
    expect(windowLengthMs('seven_day_opus')).toBe(WEEK);
    expect(windowLengthMs('three_day_x')).toBe(3 * DAY_MS);
    expect(windowLengthMs('12_hours')).toBe(12 * HOUR_MS);
    expect(windowLengthMs('5h')).toBe(FIVE_HOURS);
    expect(windowLengthMs('weekly')).toBe(WEEK);
    expect(windowLengthMs('spend_limit')).toBeNull();
    expect(windowLengthMs('fable-limit')).toBeNull();
    expect(windowLengthMs('')).toBeNull();
  });
});

describe('elapsed, pace and projection', () => {
  const at = (elapsed: number, length = FIVE_HOURS): { resets: number; now: number } => ({
    resets: NOW + length * (1 - elapsed),
    now: NOW,
  });

  it('elapsed is clamped and null without a length or a future reset', () => {
    expect(elapsedFraction(NOW + FIVE_HOURS, FIVE_HOURS, NOW)).toBe(0);
    expect(elapsedFraction(NOW + FIVE_HOURS / 2, FIVE_HOURS, NOW)).toBeCloseTo(0.5);
    expect(elapsedFraction(NOW + FIVE_HOURS * 2, FIVE_HOURS, NOW)).toBe(0);
    expect(elapsedFraction(NOW, FIVE_HOURS, NOW)).toBeNull();
    expect(elapsedFraction(NOW - 1, FIVE_HOURS, NOW)).toBeNull();
    expect(elapsedFraction(null, FIVE_HOURS, NOW)).toBeNull();
    expect(elapsedFraction(NOW + 1000, null, NOW)).toBeNull();
  });

  it('is omitted at the start of the window, for 0 used and for a past reset', () => {
    const early = at(0.01);
    expect(paceOf(10, early.resets, FIVE_HOURS, NOW)).toBeNull();
    expect(paceOf(0, at(0.5).resets, FIVE_HOURS, NOW)).toBeNull();
    expect(paceOf(50, NOW - 1, FIVE_HOURS, NOW)).toBeNull();
    expect(paceOf(50, null, FIVE_HOURS, NOW)).toBeNull();
    expect(paceOf(50, at(0.5).resets, null, NOW)).toBeNull();
    expect(paceOf(5, at(0.02).resets, FIVE_HOURS, NOW)).not.toBeNull();
  });

  it('under pace: 25 points under, projected 73 percent', () => {
    const pace = paceOf(25, at(0.5).resets, FIVE_HOURS, NOW);
    expect(pace?.state).toBe('under');
    expect(pace?.difference).toBeCloseTo(-25);
    expect(pace?.projected).toBeCloseTo(50);
    expect(pace?.runsOutInMs).toBeNull();
    expect(paceOf(44, at(0.6).resets, FIVE_HOURS, NOW)?.projected).toBeCloseTo(73.3, 1);
  });

  it('exactly on pace and within one point', () => {
    expect(paceOf(50, at(0.5).resets, FIVE_HOURS, NOW)?.state).toBe('on');
    expect(paceOf(50.9, at(0.5).resets, FIVE_HOURS, NOW)?.state).toBe('on');
    expect(paceOf(51.5, at(0.5).resets, FIVE_HOURS, NOW)?.state).toBe('over');
  });

  it('over pace: projects when the limit runs out', () => {
    // 60 % used after a quarter of the week: 240 % projected; empty after 40 % more used time.
    const pace = paceOf(60, at(0.25, WEEK).resets, WEEK, NOW);
    expect(pace?.state).toBe('over');
    expect(pace?.projected).toBeCloseTo(240);
    // elapsed 1.75 d * (100 - 60) / 60
    expect(pace?.runsOutInMs).toBeCloseTo((1.75 * DAY_MS * 40) / 60);
  });

  it('100 percent used has no time to run out', () => {
    const pace = paceOf(100, at(0.5).resets, FIVE_HOURS, NOW);
    expect(pace?.projected).toBeCloseTo(200);
    expect(pace?.runsOutInMs).toBeNull();
  });

  it('tone follows level and pace', () => {
    const under = paceOf(25, at(0.5).resets, FIVE_HOURS, NOW);
    const over = paceOf(60, at(0.5).resets, FIVE_HOURS, NOW);
    expect(paceTone(25, under)).toBe('ok');
    expect(paceTone(60, over)).toBe('warn');
    expect(paceTone(80, under)).toBe('warn');
    expect(paceTone(94.9, null)).toBe('warn');
    expect(paceTone(95, under)).toBe('critical');
    expect(paceTone(10, null)).toBe('ok');
  });

  it('formats the pace lines (en and cs)', () => {
    const en = createTranslator('en');
    const cs = createTranslator('cs');
    const under = paceOf(25, at(0.5).resets, FIVE_HOURS, NOW);
    const over = paceOf(60, at(0.25, WEEK).resets, WEEK, NOW);
    const on = paceOf(50, at(0.5).resets, FIVE_HOURS, NOW);
    if (!under || !over || !on) throw new Error('pace expected');
    expect(paceTexts(en.t, 'en', under, NOW)).toEqual([
      '25% under pace',
      'At this pace: ~50% used by reset',
    ]);
    expect(paceTexts(cs.t, 'cs', under, NOW).map((s) => s.replace(/\s/g, ' '))).toEqual([
      '25 % pod tempem',
      'Tímto tempem: ~50 % do resetu',
    ]);
    const overEn = paceTexts(en.t, 'en', over, NOW);
    expect(overEn[0]).toBe('35% over pace');
    expect(overEn[1]).toBe('At this pace: runs out in 1d 4h');
    expect(paceTexts(cs.t, 'cs', over, NOW).map((s) => s.replace(/\s/g, ' '))).toEqual([
      '35 % nad tempem',
      'Tímto tempem dojde za 1 d 4 h',
    ]);
    expect(paceTexts(en.t, 'en', on, NOW)[0]).toBe('on pace');
    expect(paceTexts(cs.t, 'cs', on, NOW)[0]).toBe('v tempu');
  });
});
