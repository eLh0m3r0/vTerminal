import { Component, type ReactNode } from 'react';
import { bridge } from '../ipc';
import { retryFailedChunks } from '../workbench/chunks';

interface Props {
  /** What failed, for the log ("item view", "explorer", …). */
  readonly name: string;
  /** Shown instead of the children; `retry` renders them again (failed chunks load again). */
  readonly fallback: ReactNode | ((retry: () => void) => ReactNode);
  /** A failed boundary renders its children again when this changes (new content, reopened). */
  readonly resetKey?: unknown;
  readonly children: ReactNode;
}

/**
 * Contains a failing part of the window (a render error, a lazy chunk that cannot load) so the
 * rest keeps working, and logs the error locally.
 */
export class ErrorBoundary extends Component<Props, { readonly failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    bridge.app.log(
      'error',
      `${this.props.name} crashed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  }

  private readonly retry = (): void => {
    retryFailedChunks();
    this.setState({ failed: false });
  };

  override componentDidUpdate(previous: Props): void {
    if (this.state.failed && !Object.is(previous.resetKey, this.props.resetKey)) this.retry();
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { fallback } = this.props;
    return typeof fallback === 'function' ? fallback(this.retry) : fallback;
  }
}
