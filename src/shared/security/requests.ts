/**
 * The only URLs the app's web contents may request. Everything else is cancelled by the
 * main-process webRequest filter (SPEC §9) — the app never talks to the network.
 */
export const APP_SCHEME = 'app';
export const APP_HOST = 'vterminal';
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

/**
 * File content for previews (images in markdown, image items): `vterm-file://<workspace id>/<path>`.
 * Served by main through the workspace's Host with path validation and an image-only type list.
 */
export const FILE_SCHEME = 'vterm-file';

export interface RequestPolicy {
  /** Dev server origin (http://localhost:<port>) in development builds only. */
  readonly devOrigin: string | null;
  readonly allowDevTools: boolean;
}

export function isAllowedRequestUrl(url: string, policy: RequestPolicy): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  switch (parsed.protocol) {
    case `${APP_SCHEME}:`:
      return parsed.host === APP_HOST;
    case `${FILE_SCHEME}:`:
      return true;
    case 'data:':
      return true;
    case 'blob:':
      return (
        url.startsWith(`blob:${APP_ORIGIN}/`) ||
        (policy.devOrigin !== null && url.startsWith(`blob:${policy.devOrigin}/`))
      );
    case 'devtools:':
      return policy.allowDevTools;
    case 'http:':
    case 'ws:': {
      if (policy.devOrigin === null) return false;
      const dev = new URL(policy.devOrigin);
      return parsed.hostname === dev.hostname && parsed.port === dev.port;
    }
    default:
      return false;
  }
}

/** Whether a renderer-supplied URL may be opened in the user's default browser. */
export function isExternalUrlAllowed(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:';
  } catch {
    return false;
  }
}
