/**
 * Finder-compatible file lists on the system clipboard: Finder reads and writes copied files as
 * an `NSFilenamesPboardType` property list of paths (and file URLs, `text/uri-list`).
 */
import { fileURLToPath } from 'node:url';

export const FILENAMES_FORMAT = 'electron application/osclipboard;format="NSFilenamesPboardType"';
export const URI_LIST_FORMAT = 'text/uri-list';

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function unescapeXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

export function filenamesPlist(paths: readonly string[]): string {
  const items = paths.map((path) => `<string>${escapeXml(path)}</string>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><array>${items}</array></plist>\n`;
}

export function parseFilenamesPlist(plist: string): string[] {
  return [...plist.matchAll(/<string>([^<]*)<\/string>/g)].map((match) =>
    unescapeXml(match[1] ?? ''),
  );
}

/** Absolute paths from a `text/uri-list` (comments and non-file URLs are ignored). */
export function parseUriList(list: string): string[] {
  return list.split(/\r?\n/).flatMap((line) => {
    const url = line.trim();
    if (!url.startsWith('file://')) return [];
    try {
      return [fileURLToPath(url)];
    } catch {
      return [];
    }
  });
}
