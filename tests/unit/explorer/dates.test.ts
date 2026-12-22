import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  dateGrouper,
  dateGroupKey,
  startOfDay,
  untilNextDay,
  type DateGroup,
} from '@shared/explorer/dates';
import { createTranslator } from '@shared/i18n';
import '@shared/i18n/all';
import { dateGroupLabel } from '../../../src/renderer/features/explorer/dateGroupLabel';

// Prague: 23-hour day on 2026-03-29, 25-hour day on 2026-10-25.
const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Europe/Prague';
  expect(new Date(2026, 6, 1).getTimezoneOffset()).toBe(-120);
});
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const at = (...args: [number, number, number, number?, number?, number?, number?]): number => {
  const [year, month, day, ...time] = args;
  return new Date(year, month - 1, day, ...time).getTime();
};
const key = (now: number, ms: number | undefined): string => dateGroupKey(dateGrouper(now)(ms));

describe('date groups', () => {
  const now = at(2026, 12, 22, 14, 30);

  it('change exactly at local midnight', () => {
    const cases: [number, string][] = [
      [at(2026, 12, 22), 'today'],
      [at(2026, 12, 21, 23, 59, 59, 999), 'yesterday'],
      [at(2026, 12, 21), 'yesterday'],
      [at(2026, 12, 20, 23, 59, 59, 999), 'previous7'],
      [at(2026, 12, 15), 'previous7'],
      [at(2026, 12, 14, 23, 59, 59, 999), 'previous30'],
      [at(2026, 11, 22), 'previous30'],
      [at(2026, 11, 21, 23, 59, 59, 999), 'month:2026-11'],
      [at(2026, 1, 1), 'month:2026-1'],
      [at(2025, 12, 31, 23, 59, 59, 999), 'year:2025'],
      [at(2019, 5, 5), 'year:2019'],
    ];
    for (const [ms, expected] of cases) expect([ms, key(now, ms)]).toEqual([ms, expected]);
    // One minute before and after midnight the same item moves on.
    expect(key(at(2026, 12, 22, 23, 59), now)).toBe('today');
    expect(key(at(2026, 12, 23, 0, 1), now)).toBe('yesterday');
  });

  it('count calendar days, not 24 hours, when the clock changes', () => {
    expect(untilNextDay(at(2026, 3, 29))).toBe(23 * 3_600_000);
    expect(untilNextDay(at(2026, 10, 25))).toBe(25 * 3_600_000);
    // Spring: 00:30 the day after the short day is 23.5 h after 00:00 of that day.
    expect(key(at(2026, 3, 30, 0, 30), at(2026, 3, 29))).toBe('yesterday');
    expect(key(at(2026, 3, 30, 0, 30), at(2026, 3, 28, 23, 59))).toBe('previous7');
    // Autumn: 23:30 of the long day is 24.5 h after its midnight and still the same day.
    expect(key(at(2026, 10, 25, 23, 30), at(2026, 10, 25))).toBe('today');
    expect(key(at(2026, 10, 26, 0, 30), at(2026, 10, 25))).toBe('yesterday');
    expect(startOfDay(at(2026, 10, 26, 12), -1)).toBe(at(2026, 10, 25));
  });

  it('cross the year: recent days first, older ones under last year', () => {
    const january = at(2027, 1, 2, 9);
    expect(key(january, at(2027, 1, 1))).toBe('yesterday');
    expect(key(january, at(2026, 12, 31))).toBe('previous7');
    expect(key(january, at(2026, 12, 3))).toBe('previous30');
    expect(key(january, at(2026, 12, 2, 23))).toBe('year:2026');
  });

  it('put the future into Today and unknown dates apart', () => {
    expect(key(now, now + 1)).toBe('today');
    expect(key(now, at(2031, 1, 1))).toBe('today');
    for (const ms of [undefined, 0, -1, Number.NaN]) expect(key(now, ms)).toBe('none');
  });

  it('are labelled as in Finder', () => {
    const groups: DateGroup[] = [
      { kind: 'today' },
      { kind: 'yesterday' },
      { kind: 'previous7' },
      { kind: 'previous30' },
      { kind: 'month', year: 2026, month: 8 },
      { kind: 'year', year: 2025 },
      { kind: 'none' },
    ];
    const labels = (locale: 'en' | 'cs'): string[] =>
      groups.map((group) => dateGroupLabel(group, createTranslator(locale).t, locale));
    expect(labels('en')).toEqual([
      'Today',
      'Yesterday',
      'Previous 7 Days',
      'Previous 30 Days',
      'September',
      '2025',
      'No Date',
    ]);
    expect(labels('cs')).toEqual([
      'Dnes',
      'Včera',
      'Předchozích 7 dní',
      'Předchozích 30 dní',
      'Září',
      '2025',
      'Bez data',
    ]);
  });
});
