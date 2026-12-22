// Types of export-public.mjs (plain Node script, imported by its unit test).
export interface Hit {
  readonly path: string;
  readonly line: number;
  readonly rule: string;
  readonly text: string;
}

export interface DenyRule {
  readonly name: string;
  /** A pattern, or SHA-256 hashes of lower-cased words. */
  readonly pattern?: RegExp;
  readonly words?: ReadonlySet<string>;
  readonly allow?: (line: string, path: string) => boolean;
}

export type GateExempt = Readonly<Record<string, readonly string[]>>;

export interface Rewrite {
  readonly name: string;
  readonly files: readonly string[];
  readonly apply: (
    text: string,
    context: { readonly path: string },
  ) => {
    text: string;
    count: number;
  };
}

export interface ExportFile {
  readonly path: string;
  readonly binary: boolean;
  readonly text: string;
}

export const PUBLIC_REPO: string;
export const EXCLUDE: readonly string[];
export const REWRITES: readonly Rewrite[];
export const DENY: readonly DenyRule[];
export const GATE_EXEMPT: GateExempt;
export const KEY_FILES: readonly string[];

export function globToRegExp(glob: string): RegExp;
export function matchesAny(path: string, globs: readonly string[]): boolean;
export function isExcluded(path: string, exclude?: readonly string[]): boolean;
export function linkTargets(line: string): string[];
export function resolveLink(fromPath: string, target: string): string | null;
export function dropLinksToExcluded(
  text: string,
  path: string,
  exclude?: readonly string[],
): { text: string; count: number };
export function withoutRepositorySlug(line: string): string;
export function sha256(text: string): string;
export function wordsOf(line: string): Set<string>;
export function withoutPlaceholderHomes(line: string): string;
export function scanText(
  path: string,
  text: string,
  deny?: readonly DenyRule[],
  exempt?: GateExempt,
): Hit[];
export function isBinary(buffer: Uint8Array): boolean;
export function rewriteFile(
  path: string,
  text: string,
  rewrites?: readonly Rewrite[],
): { text: string; counts: Record<string, number> };
export function brokenLinks(path: string, text: string, exists: (path: string) => boolean): Hit[];
export function gate(
  files: readonly ExportFile[],
  deny?: readonly DenyRule[],
  exempt?: GateExempt,
): Hit[];
