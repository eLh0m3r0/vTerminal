import { useEffect, useRef } from 'react';
import { setSidebarOverlay } from '../store/ui';
import { focusActivePane } from '../workbench/focus';

/**
 * A sidebar shown above the pane area while the window is too narrow to fit it beside the panes
 * (an explicit toggle wins over the automatic collapse). A click outside, Escape or the toggle
 * again closes it; the keyboard then goes back to the active pane.
 */
export function SidebarOverlay({
  side,
  children,
}: {
  readonly side: 'left' | 'right';
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && ref.current?.contains(target)) return;
      // The toggle buttons close it themselves (closing here would make their click reopen it).
      if (target instanceof Element && target.closest('[data-sidebar-toggle]')) return;
      setSidebarOverlay(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);
  return (
    <div
      ref={ref}
      className={`sidebar-overlay sidebar-overlay--${side}`}
      data-sidebar-overlay={side}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        focusActivePane();
      }}
    >
      {children}
    </div>
  );
}
