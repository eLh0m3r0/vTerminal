/**
 * The pane area scrolls once panes reach their minimum size (QA Q3). This keeps the active pane
 * fully in view — when it changes (new split, keyboard focus moves, opening an item), when the
 * layout changes and when the window resizes — and reports which edges hide panes, for the
 * edge shadows and the "more panes" affordance.
 */
import { useEffect, useLayoutEffect, useState } from 'react';

export interface PaneScrollEdges {
  readonly left: boolean;
  readonly right: boolean;
  readonly top: boolean;
  readonly bottom: boolean;
}

const NONE: PaneScrollEdges = { left: false, right: false, top: false, bottom: false };

/** Scrolls `scroller` the least needed for `target` to be fully visible (start edge first). */
export function revealWithin(scroller: HTMLElement, target: HTMLElement): void {
  const outer = scroller.getBoundingClientRect();
  const inner = target.getBoundingClientRect();
  let dx = 0;
  if (inner.right > outer.right) dx = inner.right - outer.right;
  if (inner.left + dx < outer.left) dx = inner.left - outer.left;
  let dy = 0;
  if (inner.bottom > outer.bottom) dy = inner.bottom - outer.bottom;
  if (inner.top + dy < outer.top) dy = inner.top - outer.top;
  if (dx !== 0 || dy !== 0) scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
}

export function usePaneScroll(
  scroller: HTMLElement | null,
  activePaneId: string,
  layoutKey: unknown,
): PaneScrollEdges {
  const [edges, setEdges] = useState<PaneScrollEdges>(NONE);

  // The active pane comes into view whenever it or the layout changes.
  useLayoutEffect(() => {
    if (!scroller) return;
    const pane = scroller.querySelector<HTMLElement>(`[data-pane="${activePaneId}"]`);
    if (pane) revealWithin(scroller, pane);
  }, [scroller, activePaneId, layoutKey]);

  useEffect(() => {
    if (!scroller) return undefined;
    const measure = (): void => {
      const next: PaneScrollEdges = {
        left: scroller.scrollLeft > 1,
        right: scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1,
        top: scroller.scrollTop > 1,
        bottom: scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1,
      };
      setEdges((current) =>
        current.left === next.left &&
        current.right === next.right &&
        current.top === next.top &&
        current.bottom === next.bottom
          ? current
          : next,
      );
    };
    // A resize (window, sidebars, a new split) may push the active pane out again.
    const onResize = (): void => {
      const pane = scroller.querySelector<HTMLElement>(`[data-pane="${activePaneId}"]`);
      if (pane) revealWithin(scroller, pane);
      measure();
    };
    onResize();
    const observer = new ResizeObserver(onResize);
    observer.observe(scroller);
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    scroller.addEventListener('scroll', measure, { passive: true });
    // Focus moving into a pane that is partly hidden (a click, Tab) reveals it too.
    const onFocus = (event: FocusEvent): void => {
      const pane = (event.target as Element | null)?.closest<HTMLElement>('[data-pane]');
      if (pane && scroller.contains(pane)) revealWithin(scroller, pane);
    };
    scroller.addEventListener('focusin', onFocus);
    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', measure);
      scroller.removeEventListener('focusin', onFocus);
    };
  }, [scroller, activePaneId, layoutKey]);

  return edges;
}
