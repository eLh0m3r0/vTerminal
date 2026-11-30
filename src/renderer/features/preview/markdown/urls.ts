/**
 * What markdown previews do with URLs (SPEC §9: no remote loads, links only on explicit click).
 * Pure, so the policy is unit-tested without a DOM.
 */
import { resolvePath } from '@shared/documents/files';
import { HEADING_ID_PREFIX, slugify } from './render';

export type ImageSource =
  /** A file on the workspace's host, served through the vterm-file protocol. */
  | { readonly kind: 'local'; readonly path: string }
  /** An inline data: image. */
  | { readonly kind: 'data' }
  /** Remote or unsupported: never loaded. */
  | { readonly kind: 'blocked' };

export type LinkTarget =
  | { readonly kind: 'external'; readonly url: string }
  | { readonly kind: 'anchor'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'ignore' };

const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function localPath(reference: string, baseDir: string): string | null {
  const withoutSuffix = reference.replace(/[?#].*$/, '');
  if (withoutSuffix === '') return null;
  const decoded = decode(withoutSuffix);
  if (decoded.includes('\0')) return null;
  return resolvePath(baseDir, decoded);
}

export function classifyImageSource(src: string, baseDir: string): ImageSource {
  const value = src.trim();
  if (value === '' || value.startsWith('//')) return { kind: 'blocked' };
  if (/^data:image\/[a-z0-9.+-]+[;,]/i.test(value)) return { kind: 'data' };
  const scheme = SCHEME.exec(value)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme !== 'file') return { kind: 'blocked' };
    const path = localPath(value.replace(/^file:\/\/(localhost)?/i, ''), '/');
    return path ? { kind: 'local', path } : { kind: 'blocked' };
  }
  const path = localPath(value, baseDir);
  return path ? { kind: 'local', path } : { kind: 'blocked' };
}

export function classifyLink(href: string, baseDir: string): LinkTarget {
  const value = href.trim();
  if (value === '') return { kind: 'ignore' };
  if (value.startsWith('#')) {
    const fragment = decode(value.slice(1));
    return fragment
      ? { kind: 'anchor', id: `${HEADING_ID_PREFIX}${slugify(fragment)}` }
      : { kind: 'ignore' };
  }
  if (value.startsWith('//')) return { kind: 'ignore' };
  const scheme = SCHEME.exec(value)?.[1]?.toLowerCase();
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto')
    return { kind: 'external', url: value };
  if (scheme === 'file') {
    const path = localPath(value.replace(/^file:\/\/(localhost)?/i, ''), '/');
    return path ? { kind: 'file', path } : { kind: 'ignore' };
  }
  if (scheme !== undefined) return { kind: 'ignore' };
  const path = localPath(value, baseDir);
  return path ? { kind: 'file', path } : { kind: 'ignore' };
}
