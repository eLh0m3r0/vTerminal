import { defineService, event, invoke } from '../define';

/**
 * Where automatic updates stand (src/main/services/updates). `unavailable`: this build cannot
 * update itself — a development or test run, or a build not signed with the release certificate.
 */
export type UpdateState =
  | { readonly kind: 'unavailable'; readonly reason: 'development' | 'unsigned' }
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'upToDate' }
  | { readonly kind: 'downloading'; readonly version: string; readonly percent: number | null }
  | { readonly kind: 'ready'; readonly version: string }
  | { readonly kind: 'failed'; readonly message: string };

export interface UpdateStatus {
  readonly state: UpdateState;
  /** The running version. */
  readonly version: string;
  /** When the last check finished (epoch ms), or null. */
  readonly lastCheck: number | null;
}

/** Automatic updates from GitHub Releases (Settings › General › Updates). */
export const updatesService = defineService(
  'updates',
  {
    status: invoke().returns<UpdateStatus>(),
    /** Checks now (and downloads a newer version); answers with the status once it started. */
    check: invoke().returns<UpdateStatus>(),
    /** Quits and installs the downloaded update, then reopens vTerminal. */
    restart: invoke().returns<null>(),
  },
  {
    changed: event<[status: UpdateStatus]>(),
  },
);
