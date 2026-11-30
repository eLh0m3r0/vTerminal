/**
 * Fixed-row-height virtual list: only the rows in (and slightly around) the viewport exist in
 * the DOM, so 50 000 entries scroll as smoothly as 50. `activeIndex` is kept scrolled into view.
 */
import { useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react';

export interface VirtualListProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  readonly count: number;
  /** Row height in px (must match the CSS of the rendered rows). */
  readonly rowHeight: number;
  readonly renderRow: (index: number) => React.ReactNode;
  readonly activeIndex?: number;
  /** Extra rows rendered above and below the viewport. */
  readonly overscan?: number;
}

export function VirtualList({
  count,
  rowHeight,
  renderRow,
  activeIndex,
  overscan = 8,
  className,
  style,
  ...rest
}: VirtualListProps): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => {
      setHeight(element.clientHeight);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || activeIndex === undefined || activeIndex < 0) return;
    const top = activeIndex * rowHeight;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + rowHeight > element.scrollTop + element.clientHeight)
      element.scrollTop = top + rowHeight - element.clientHeight;
  }, [activeIndex, rowHeight]);

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  const rows: React.ReactNode[] = [];
  for (let index = first; index < last; index++) {
    rows.push(
      <div
        key={index}
        className="virtual-list__row"
        role="presentation"
        style={{ top: index * rowHeight, height: rowHeight }}
      >
        {renderRow(index)}
      </div>,
    );
  }

  return (
    <div
      ref={ref}
      className={`virtual-list${className ? ` ${className}` : ''}`}
      style={style}
      onScroll={(event) => {
        setScrollTop(event.currentTarget.scrollTop);
      }}
      {...rest}
    >
      <div
        className="virtual-list__spacer"
        role="presentation"
        style={{ height: count * rowHeight }}
      >
        {rows}
      </div>
    </div>
  );
}
