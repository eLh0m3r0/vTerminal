/**
 * The one palette shell of the app: a modal popover (`aria-modal`, so app shortcuts stay off
 * while it is open) with a query input and a virtualised result list, fully keyboard driven
 * (↑ ↓ PageUp PageDown, ↵ accept, ⌘↵ accept "to the side", esc close, a click outside closes).
 * It knows nothing about what it lists — quick open (⌘P) and the command palette (⇧⌘P) provide
 * items, rendering and actions; optional group headers and disabled items. ARIA combobox +
 * listbox pattern.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { claimTypeahead } from '../../workbench/typeahead';
import { VirtualList } from './VirtualList';
import './palette.css';

export interface PaletteAcceptOptions {
  /** ⌘↵: e.g. open to the side. */
  readonly alternate: boolean;
}

export interface PaletteProps<T> {
  /** Accessible name of the palette. */
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly items: readonly T[];
  readonly getKey: (item: T) => string;
  readonly renderItem: (item: T, active: boolean) => React.ReactNode;
  readonly onAccept: (item: T, options: PaletteAcceptOptions) => void;
  readonly onClose: () => void;
  /** Shown instead of the list when there are no items (empty / loading / error text). */
  readonly empty?: React.ReactNode;
  /** Line below the list (hints, truncation notes). */
  readonly footer?: React.ReactNode;
  /** Row height in px; rows are styled by `.palette__option`. */
  readonly rowHeight?: number;
  readonly maxVisibleRows?: number;
  /** Controlled highlight (e.g. live theme preview); uncontrolled when omitted. */
  readonly activeIndex?: number;
  readonly onActiveChange?: (index: number) => void;
  /** Disabled items are shown but cannot be accepted. */
  readonly isDisabled?: (item: T) => boolean;
  /** A header row is shown above the first item of each group. */
  readonly groupOf?: (item: T) => string | undefined;
  /**
   * The items do not match the query yet (ranking deferred, file list loading): ↵ waits for
   * them instead of accepting a stale row (QA Q1).
   */
  readonly pending?: boolean;
}

type DisplayRow =
  | { readonly kind: 'header'; readonly label: string }
  | { readonly kind: 'item'; readonly index: number };

const DEFAULT_ROW_HEIGHT = 34;

export function Palette<T>({
  label,
  placeholder,
  query,
  onQueryChange,
  items,
  getKey,
  renderItem,
  onAccept,
  onClose,
  empty,
  footer,
  rowHeight = DEFAULT_ROW_HEIGHT,
  maxVisibleRows = 12,
  activeIndex,
  onActiveChange,
  isDisabled,
  groupOf,
  pending = false,
}: PaletteProps<T>): React.JSX.Element {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [ownActive, setOwnActive] = useState(0);
  const [lastItems, setLastItems] = useState(items);
  if (lastItems !== items) {
    // New results (query changed): the best match is selected again.
    setLastItems(items);
    setOwnActive(0);
  }
  const active = activeIndex ?? ownActive;
  const setActive = (index: number): void => {
    if (onActiveChange) onActiveChange(index);
    else setOwnActive(index);
  };
  const current = Math.min(active, items.length - 1);
  const rows = useMemo(() => {
    const out: DisplayRow[] = [];
    let previous: string | undefined;
    items.forEach((item, index) => {
      const group = groupOf?.(item);
      if (group !== undefined && group !== previous) out.push({ kind: 'header', label: group });
      previous = group;
      out.push({ kind: 'item', index });
    });
    return out;
  }, [items, groupOf]);
  const rowOf = (index: number): number =>
    rows.findIndex((row) => row.kind === 'item' && row.index === index);

  // ↵ pressed before the results caught up with the query: accepted once they have.
  const queued = useRef<PaletteAcceptOptions | null>(null);

  useLayoutEffect(() => {
    const previous = document.activeElement;
    inputRef.current?.focus();
    inputRef.current?.select();
    // What was typed while this palette's code was loading (QA Q2).
    const typed = claimTypeahead();
    if (typed && typed.text !== '') onQueryChange(typed.text);
    if (typed?.enter) queued.current = typed.enter;
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
    // Once, when the palette opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Element) || !event.target.closest('.palette')) onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [onClose]);

  const accept = (index: number, alternate: boolean): void => {
    const item = items[index];
    if (item !== undefined && !isDisabled?.(item)) onAccept(item, { alternate });
  };

  useEffect(() => {
    const options = queued.current;
    if (options === null || pending) return;
    queued.current = null;
    accept(Math.max(0, current), options.alternate);
    // `accept` and `current` are read at the moment the results are ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, items]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    const page = Math.max(1, maxVisibleRows - 1);
    const move = (delta: number): void => {
      if (items.length === 0) return;
      setActive(Math.max(0, Math.min(items.length - 1, current + delta)));
    };
    switch (event.key) {
      case 'ArrowDown':
        if (items.length > 0) setActive((current + 1) % items.length);
        break;
      case 'ArrowUp':
        if (items.length > 0) setActive((current - 1 + items.length) % items.length);
        break;
      case 'PageDown':
        move(page);
        break;
      case 'PageUp':
        move(-page);
        break;
      case 'Enter':
        if (pending) queued.current = { alternate: event.metaKey || event.ctrlKey };
        else accept(current, event.metaKey || event.ctrlKey);
        break;
      case 'Escape':
        onClose();
        break;
      case 'Tab':
        // Focus stays in the palette (it has a single control).
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const optionId = (index: number): string => `${listId}-${index}`;
  const visibleRows = Math.min(rows.length, maxVisibleRows);

  return (
    <div className="palette" role="dialog" aria-modal="true" aria-label={label}>
      <div className="palette__field">
        <input
          ref={inputRef}
          className="palette__input"
          type="text"
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={items.length > 0 ? optionId(current) : undefined}
          aria-label={label}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {items.length > 0 ? (
        <VirtualList
          id={listId}
          role="listbox"
          aria-label={label}
          className="palette__list"
          style={{ height: visibleRows * rowHeight }}
          count={rows.length}
          rowHeight={rowHeight}
          activeIndex={rowOf(current)}
          renderRow={(rowIndex) => {
            const row = rows[rowIndex];
            if (!row) return null;
            if (row.kind === 'header')
              return (
                <div className="palette__group" role="presentation">
                  {row.label}
                </div>
              );
            const { index } = row;
            const item = items[index] as T;
            const selected = index === current;
            const disabled = isDisabled?.(item) ?? false;
            return (
              <div
                id={optionId(index)}
                key={getKey(item)}
                className={`palette__option${disabled ? ' palette__option--disabled' : ''}`}
                role="option"
                aria-selected={selected}
                aria-disabled={disabled || undefined}
                onPointerMove={() => {
                  if (index !== current) setActive(index);
                }}
                onClick={(event) => {
                  accept(index, event.metaKey || event.ctrlKey);
                }}
              >
                {renderItem(item, selected)}
              </div>
            );
          }}
        />
      ) : (
        empty !== undefined && <div className="palette__empty">{empty}</div>
      )}
      {footer !== undefined && <div className="palette__footer">{footer}</div>}
    </div>
  );
}
