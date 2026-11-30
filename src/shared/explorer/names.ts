/** Finder-style names for copies ("report copy.txt", "report copy 2.txt") and other name rules. */
import { splitExtension } from './paths';

const COPY_SUFFIX = /^(.*) copy(?: (\d+))?$/;

/**
 * First free copy name for `name`. `taken` answers for a candidate name (callers compare
 * case-insensitively on macOS volumes). Folders keep dots in their names ("my.app copy").
 */
export function copyName(
  name: string,
  isDirectory: boolean,
  taken: (candidate: string) => boolean,
): string {
  const { stem, extension } = isDirectory ? { stem: name, extension: '' } : splitExtension(name);
  const match = COPY_SUFFIX.exec(stem);
  const base = match ? (match[1] as string) : stem;
  let n = match ? (match[2] ? Number(match[2]) + 1 : 2) : 1;
  for (;;) {
    const candidate = `${base} copy${n === 1 ? '' : ` ${n}`}${extension}`;
    if (!taken(candidate)) return candidate;
    n += 1;
  }
}

/**
 * First free visible name for an item the app keeps when it cannot tell which of two versions
 * is the right one: "report (vTerminal backup).txt", "report (vTerminal backup 2).txt" for
 * `label` "vTerminal backup". Not localised (like Finder's " copy" here); fits in 255 bytes.
 */
export function labelledName(
  name: string,
  isDirectory: boolean,
  label: string,
  taken: (candidate: string) => boolean,
): string {
  const { stem, extension } = isDirectory ? { stem: name, extension: '' } : splitExtension(name);
  for (let n = 1; ; n += 1) {
    const suffix = ` (${label}${n === 1 ? '' : ` ${n}`})${extension}`;
    const candidate = `${fitBytes(stem, NAME_MAX_BYTES - utf8Length(suffix))}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Longest file name (bytes) on APFS, HFS+ and the usual Linux file systems. */
const NAME_MAX_BYTES = 255;
const utf8Length = (text: string): number => new TextEncoder().encode(text).byteLength;

/** `text` cut (at a character boundary) to at most `maxBytes` of UTF-8. */
function fitBytes(text: string, maxBytes: number): string {
  if (utf8Length(text) <= maxBytes) return text;
  let out = '';
  for (const character of text) {
    if (utf8Length(out + character) > maxBytes) break;
    out += character;
  }
  return out;
}

/** Case-insensitive name set (APFS and HFS+ default volumes are case-insensitive). */
export function nameSet(names: Iterable<string>): (candidate: string) => boolean {
  const set = new Set<string>();
  for (const name of names) set.add(name.normalize('NFC').toLowerCase());
  return (candidate) => set.has(candidate.normalize('NFC').toLowerCase());
}

/**
 * Whether expanding a directory symlink would recurse forever: its resolved target is the
 * folder containing the link or one of that folder's ancestors (real paths, so chains of links
 * are covered).
 */
export function isSymlinkCycle(targetReal: string, parentReal: string): boolean {
  if (targetReal === parentReal) return true;
  if (targetReal === '/') return true;
  return parentReal.startsWith(`${targetReal}/`);
}
