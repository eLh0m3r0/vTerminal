import { useEffect, useState } from 'react';

export interface EdgeFade {
  /** Content is scrolled away behind the start edge. */
  readonly start: boolean;
  /** More content lies beyond the end edge. */
  readonly end: boolean;
}

/**
 * Which ends of a horizontally scrolling strip hide content, kept up to date on scroll and
 * resize — for `data-fade-start` / `data-fade-end` mask styles that hint at more to scroll.
 * `contentKey` changes when the strip's content does (e.g. its item count).
 */
export function useEdgeFade(element: HTMLElement | null, contentKey?: unknown): EdgeFade {
  const [fade, setFade] = useState<EdgeFade>({ start: false, end: false });
  useEffect(() => {
    if (!element) return undefined;
    const measure = (): void => {
      const start = element.scrollLeft > 1;
      const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setFade((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [element, contentKey]);
  return fade;
}
