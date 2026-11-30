/** File classification and size limits shared by main (protocol, reads) and the renderer. */

/** Above this size a text file opens read-only, after an explicit confirmation. */
export const LARGE_FILE_BYTES = 10 * 1024 * 1024;
/** Above this size a file is not opened at all. */
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export type FileKind = 'markdown' | 'image' | 'pdf' | 'text';

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
};

const MARKDOWN = new Set(['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx']);

export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function fileKind(path: string): FileKind {
  const ext = extensionOf(path);
  if (MARKDOWN.has(ext)) return 'markdown';
  if (ext === 'pdf') return 'pdf';
  if (Object.hasOwn(IMAGE_TYPES, ext)) return 'image';
  return 'text';
}

/** MIME type of an image the file protocol may serve; null for everything else. */
export function imageMimeType(path: string): string | null {
  const ext = extensionOf(path);
  return Object.hasOwn(IMAGE_TYPES, ext) ? (IMAGE_TYPES[ext] ?? null) : null;
}

/** POSIX dirname for absolute paths ("/a/b" → "/a", "/a" → "/"). */
export function parentDirectory(path: string): string {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
}

/** Resolves `target` (absolute, or relative to `baseDir`) to a normalised absolute path. */
export function resolvePath(baseDir: string, target: string): string {
  const joined = target.startsWith('/') ? target : `${baseDir}/${target}`;
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** `path` relative to `root` when inside it, else the absolute path unchanged. */
export function relativeTo(path: string, root: string): string {
  const prefix = root.endsWith('/') ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}
