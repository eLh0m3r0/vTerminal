import { useEffect, useRef, useState } from 'react';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { dismissToast, useUi, type Toast } from '../../store/ui';
import { ToastClock } from './toastClock';
import './toasts.css';

/**
 * Dismisses toasts whose time is up (toastClock.ts): one timer for the next deadline, and a
 * check whenever the window is focused or shown again, since a hidden or covered window's
 * timers are throttled.
 */
function useToastDeadlines(toasts: readonly Toast[], paused: boolean): void {
  const clock = useRef<ToastClock | null>(null);
  clock.current ??= new ToastClock();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const current = clock.current;
    if (!current) return undefined;
    current.sync(toasts);
    current.setPaused(paused);
    for (const id of current.due()) dismissToast(id);
    const wait = current.next();
    const timer =
      wait === null
        ? null
        : window.setTimeout(() => {
            setTick((value) => value + 1);
          }, wait);
    const check = (): void => {
      if (document.visibilityState === 'visible') setTick((value) => value + 1);
    };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [toasts, paused, tick]);
}

function ToastView({ toast }: { readonly toast: Toast }): React.JSX.Element {
  const t = useT();
  const text = toast.text ?? (toast.key ? t(toast.key, toast.params) : '');
  return (
    <div
      className={`toast toast--${toast.level}`}
      role={toast.level === 'error' ? 'alert' : 'status'}
      data-toast-key={toast.key}
    >
      <Icon
        name={toast.level === 'info' ? 'info' : toast.level === 'warning' ? 'warning' : 'error'}
        className="toast__icon"
      />
      <div className="toast__body">
        <p className="toast__text">
          {text}
          {toast.count !== undefined && (
            <span className="toast__count">{t('shell.toasts.count', { count: toast.count })}</span>
          )}
        </p>
        {toast.detail && <p className="toast__detail">{toast.detail}</p>}
      </div>
      {toast.action && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            dismissToast(toast.id);
            toast.action?.run();
          }}
        >
          {t(toast.action.key)}
        </button>
      )}
      <IconButton
        size="sm"
        icon="close"
        label={t('common.dismiss')}
        onClick={() => {
          dismissToast(toast.id);
        }}
      />
    </div>
  );
}

/**
 * Toasts sit at the bottom right of the pane area — above the status bar and never over the
 * sidebars (the explorer's last rows stay reachable). Hovering or focusing them pauses their
 * timers.
 */
export function Toasts(): React.JSX.Element {
  const t = useT();
  const toasts = useUi((state) => state.toasts);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useToastDeadlines(toasts, hovered || focused);
  return (
    <section
      className="toasts"
      aria-label={t('shell.toasts.label')}
      onPointerEnter={() => {
        setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {toasts.map((toast) => (
        <ToastView key={toast.id} toast={toast} />
      ))}
    </section>
  );
}
