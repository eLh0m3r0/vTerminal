/**
 * Error boundaries for the parts of the window. `Region`: a sidebar, a pane item, an overlay —
 * a render error or a chunk that cannot load there shows a short notice with "Try Again" and the
 * rest of the window keeps working. Small parts (tab bar, status bar, toasts) show a compact
 * notice in their place; overlays (quick open, palette, dialogs) a floating one that can also be
 * closed. A failed region tries again by itself when its `resetKey` changes (the overlay is
 * opened again, a new toast comes) — one throw never silently disables a part (round 3, N21). `WindowBoundary`: the last line, around the whole app — a
 * calm "Something went wrong" screen with Reload Window. Terminals live in the session service,
 * so reloading the window never ends one.
 */
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { Button } from './Button';
import { ErrorBoundary } from './ErrorBoundary';
import './region.css';

export function RegionFailed({
  retry,
  message,
  look = 'full',
  name,
  onDismiss,
}: {
  readonly retry: () => void;
  /** Localised; default: "This part of the window could not be shown." */
  readonly message?: string;
  /** 'full' fills the region; 'compact' is one line in place; 'floating' sits over the window. */
  readonly look?: 'full' | 'compact' | 'floating';
  /** The part's name (for tests and the log), not shown. */
  readonly name?: string;
  /** Closes the part (an overlay): offered as Close next to Try Again. */
  readonly onDismiss?: () => void;
}): React.JSX.Element {
  const t = useT();
  return (
    <div
      className={`region-failed region-failed--${look}`}
      role="alert"
      data-region-failed={name ?? ''}
    >
      <p className="region-failed__text">{message ?? t('errors.region.failed')}</p>
      <Button variant="secondary" onClick={retry}>
        {t('errors.region.retry')}
      </Button>
      {onDismiss && (
        <Button variant="secondary" onClick={onDismiss}>
          {t('errors.region.close')}
        </Button>
      )}
    </div>
  );
}

const noResetKey = (): unknown => undefined;

export function Region({
  name,
  quiet = false,
  overlay = false,
  useResetKey = noResetKey,
  onDismiss,
  children,
}: {
  /** For the log. */
  readonly name: string;
  /** A small part (tab bar, status bar, toasts): a compact notice in its place. */
  readonly quiet?: boolean;
  /** An overlay: a floating notice (it has no place of its own in the layout). */
  readonly overlay?: boolean;
  /**
   * A hook (selector) whose value, when it changes, renders the children again (see
   * ErrorBoundary). A hook, so only this boundary re-renders on the change — its children are
   * the same elements and stay as they are.
   */
  readonly useResetKey?: () => unknown;
  /** Closes the overlay from its notice. */
  readonly onDismiss?: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  const resetKey = useResetKey();
  const look = overlay ? 'floating' : quiet ? 'compact' : 'full';
  return (
    <ErrorBoundary
      name={name}
      resetKey={resetKey}
      fallback={(retry: () => void) => (
        <RegionFailed retry={retry} look={look} name={name} {...(onDismiss ? { onDismiss } : {})} />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

function WindowFailed(): React.JSX.Element {
  const t = useT();
  return (
    <div className="window-failed" role="alert" data-window-failed>
      <h1 className="window-failed__title">{t('errors.window.title')}</h1>
      <p className="window-failed__body">{t('errors.window.body')}</p>
      <Button
        variant="primary"
        autoFocus
        onClick={() => {
          window.location.reload();
        }}
      >
        {t('errors.window.reload')}
      </Button>
    </div>
  );
}

export function WindowBoundary({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <ErrorBoundary name="window" fallback={<WindowFailed />}>
      {children}
    </ErrorBoundary>
  );
}
