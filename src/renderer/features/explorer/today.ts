/**
 * Moves the explorer's date groups on with the calendar while the tree is shown (part of the
 * explorer's lazy chunk).
 */
import { useEffect } from 'react';
import { startOfDay, untilNextDay } from '@shared/explorer/dates';
import { useExplorer } from './store';

/** Nothing happens within one day: the rows depend on the day only. */
export function updateToday(now = Date.now()): void {
  const today = startOfDay(now);
  if (useExplorer.getState().today !== today) useExplorer.setState({ today });
}

/**
 * "Today" ends at local midnight. Timers stand still while the Mac sleeps, so the day is also
 * checked when the user comes back to the window, and when the tree appears.
 */
export function useDayChange(): void {
  useEffect(() => {
    let timer = 0;
    const arm = (): void => {
      // Never early: a timer that fires just before midnight would find the same day.
      timer = window.setTimeout(check, untilNextDay(Date.now()) + 50);
    };
    const check = (): void => {
      window.clearTimeout(timer);
      updateToday();
      arm();
    };
    check();
    window.addEventListener('focus', check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', check);
    };
  }, []);
}
