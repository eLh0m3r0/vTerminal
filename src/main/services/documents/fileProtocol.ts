/**
 * `vterm-file://<workspace id>/<absolute path>`: image content for previews (markdown images,
 * image items), read through the workspace's Host. Only GET, only image types (by extension; the
 * response type is fixed by us, never sniffed), only canonical paths of a known workspace that
 * the path-access rules let it show (inside the root, granted, or next to a granted document).
 */
import { protocol } from 'electron';
import { imageMimeType, MAX_FILE_BYTES } from '@shared/documents/files';
import type { Host } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import { canonicalPathProblem } from '@shared/schema';
import { FILE_SCHEME } from '@shared/security/requests';
import type { Logger } from '../../log';

const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface FileRequestTarget {
  readonly workspaceId: string;
  readonly path: string;
  readonly mimeType: string;
}

/** Parses and validates a request URL; null when it must be refused. */
export function parseFileUrl(url: string): FileRequestTarget | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${FILE_SCHEME}:` || !WORKSPACE_ID.test(parsed.hostname)) return null;
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (canonicalPathProblem(path) !== null) return null;
  const mimeType = imageMimeType(path);
  return mimeType ? { workspaceId: parsed.hostname, path, mimeType } : null;
}

export function serveFileProtocol(
  hostFor: (workspaceId: string) => Host,
  allowed: (workspaceId: string, path: string) => boolean,
  logger: Logger,
): void {
  protocol.handle(FILE_SCHEME, async (request) => {
    const target = request.method === 'GET' ? parseFileUrl(request.url) : null;
    if (!target) return new Response(null, { status: 403 });
    try {
      if (!allowed(target.workspaceId, target.path)) return new Response(null, { status: 403 });
      const host = hostFor(target.workspaceId);
      const body = await host.fs.readFile(target.path, { maxBytes: MAX_FILE_BYTES });
      return new Response(body as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: {
          'Content-Type': target.mimeType,
          'X-Content-Type-Options': 'nosniff',
          // An SVG opened on its own could otherwise run script; as an <img> it never can.
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          'Cache-Control': 'no-cache',
        },
      });
    } catch (error) {
      const status = error instanceof HostError && error.code === 'not-found' ? 404 : 500;
      if (status === 500) logger.warn('file protocol: read failed', { error: String(error) });
      return new Response(null, { status });
    }
  });
}
