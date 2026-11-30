import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';

export interface SidebarResizerProps {
  readonly side: 'left' | 'right';
  readonly width: number;
  readonly onResize: (width: number) => void;
}

const KEYBOARD_STEP = 16;

/** Drag handle on the inner edge of a sidebar (also keyboard-operable with ←/→). */
export function SidebarResizer({ side, width, onResize }: SidebarResizerProps): React.JSX.Element {
  const t = useT();
  // With the sidebars swapped (Settings › Appearance) each one sits on the other edge.
  const swapped = useSettings((state) => state.values['appearance.workspacesSide'] === 'right');
  const edge = swapped ? (side === 'left' ? 'right' : 'left') : side;
  const direction = edge === 'left' ? 1 : -1;
  return (
    <div
      className={`sidebar-resizer sidebar-resizer--${edge}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={t('shell.resizeSidebar')}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        onResize(width + (event.key === 'ArrowRight' ? KEYBOARD_STEP : -KEYBOARD_STEP) * direction);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);
        const startX = event.clientX;
        const startWidth = width;
        document.body.dataset.resizing = 'col';
        const move = (moveEvent: PointerEvent): void => {
          onResize(startWidth + (moveEvent.clientX - startX) * direction);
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
