import { Fragment, useRef } from 'react';
import { minExtent, type LayoutNode, type SplitNode } from '@shared/layout';
import type { Workspace } from '@shared/state/schema';
import { useT } from '../../i18n';
import { dragDivider, equalizeSplit, setSizes } from '../../store/workspace';
import { PaneView } from './PaneView';

const KEYBOARD_STEP = 0.02;

/**
 * Every pane keeps at least this much room (every pane view is designed to work from 280 px).
 * Dividers stop there; when the window shrinks, panes shrink proportionally down to it and then
 * the pane area scrolls instead of squeezing them further.
 */
export const PANE_MIN_WIDTH = 280;
export const PANE_MIN_HEIGHT = 140;
/** The gap between two frames: `--pane-gap` in styles/tokens.css. */
const DIVIDER = 6;

/** Minimum size of a layout node in px, as inline style (see PANE_MIN_WIDTH). */
export function minSizeStyle(node: LayoutNode): { minWidth: number; minHeight: number } {
  return {
    minWidth: minExtent(node, 'width', PANE_MIN_WIDTH, DIVIDER),
    minHeight: minExtent(node, 'height', PANE_MIN_HEIGHT, DIVIDER),
  };
}

function minPx(node: LayoutNode | undefined, row: boolean): number {
  if (!node) return 0;
  return row
    ? minExtent(node, 'width', PANE_MIN_WIDTH, DIVIDER)
    : minExtent(node, 'height', PANE_MIN_HEIGHT, DIVIDER);
}

export interface LayoutViewProps {
  readonly node: LayoutNode;
  readonly tabId: string;
  readonly workspace: Workspace;
  readonly activePaneId: string;
  readonly multiplePanes: boolean;
}

export function LayoutView(props: LayoutViewProps): React.JSX.Element {
  const { node } = props;
  if (node.type === 'pane') {
    return (
      <PaneView
        pane={node}
        tabId={props.tabId}
        workspace={props.workspace}
        active={node.id === props.activePaneId}
        multiplePanes={props.multiplePanes}
      />
    );
  }
  return <SplitView {...props} node={node} />;
}

function SplitView(props: LayoutViewProps & { readonly node: SplitNode }): React.JSX.Element {
  const { node, tabId } = props;
  const ref = useRef<HTMLDivElement>(null);
  const row = node.direction === 'row';
  return (
    <div ref={ref} className={`split split--${node.direction}`} data-split={node.id}>
      {node.children.map((child, index) => (
        <Fragment key={child.id}>
          {index > 0 && (
            <Divider
              split={node}
              index={index - 1}
              container={ref}
              onDrag={(sizes) => {
                setSizes(tabId, node.id, sizes);
              }}
              onEqualize={() => {
                equalizeSplit(tabId, node.id);
              }}
              onStep={(delta) => {
                const extent = row ? ref.current?.clientWidth : ref.current?.clientHeight;
                const min = Math.max(minPx(node.children[index - 1], row), minPx(child, row));
                dragDivider(tabId, node.id, index - 1, delta, extent ? min / extent : 0.05);
              }}
            />
          )}
          <div
            className="split__child"
            style={{ flexGrow: node.sizes[index] ?? 1, ...minSizeStyle(child) }}
          >
            <LayoutView {...props} node={child} />
          </div>
        </Fragment>
      ))}
    </div>
  );
}

interface DividerProps {
  readonly split: SplitNode;
  readonly index: number;
  readonly container: React.RefObject<HTMLDivElement | null>;
  readonly onDrag: (sizes: number[]) => void;
  readonly onEqualize: () => void;
  readonly onStep: (delta: number) => void;
}

function Divider({
  split,
  index,
  container,
  onDrag,
  onEqualize,
  onStep,
}: DividerProps): React.JSX.Element {
  const t = useT();
  const row = split.direction === 'row';
  const before = split.sizes[index] ?? 0;
  return (
    <div
      className={`divider divider--${split.direction}`}
      role="separator"
      tabIndex={0}
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label={t('panes.divider')}
      aria-valuenow={Math.round(before * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      onDoubleClick={onEqualize}
      onKeyDown={(event) => {
        const backward = row ? 'ArrowLeft' : 'ArrowUp';
        const forward = row ? 'ArrowRight' : 'ArrowDown';
        if (event.key !== backward && event.key !== forward) return;
        event.preventDefault();
        event.stopPropagation();
        onStep(event.key === forward ? KEYBOARD_STEP : -KEYBOARD_STEP);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const element = container.current;
        if (!element) return;
        event.preventDefault();
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        const extent = row ? element.clientWidth : element.clientHeight;
        const start = row ? event.clientX : event.clientY;
        const initial = [...split.sizes];
        const a = initial[index] ?? 0;
        const b = initial[index + 1] ?? 0;
        // Each neighbour keeps its own minimum (a nested split needs room for all its panes).
        const minA = Math.min(minPx(split.children[index], row) / extent, (a + b) / 2);
        const minB = Math.min(minPx(split.children[index + 1], row) / extent, (a + b) / 2);
        document.body.dataset.resizing = row ? 'col' : 'row';
        const move = (moveEvent: PointerEvent): void => {
          const delta = ((row ? moveEvent.clientX : moveEvent.clientY) - start) / extent;
          const next = [...initial];
          const first = Math.max(minA, Math.min(a + b - minB, a + delta));
          next[index] = first;
          next[index + 1] = a + b - first;
          onDrag(next);
        };
        const up = (): void => {
          target.removeEventListener('pointermove', move);
          target.removeEventListener('pointerup', up);
          target.removeEventListener('pointercancel', up);
          delete document.body.dataset.resizing;
        };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
      }}
    />
  );
}
