/**
 * Parsers for the shell-integration escape sequences (payload after "ESC ]<n>;").
 * Shared by the daemon (session info) and the renderer (prompt marks).
 */

export interface CwdReport {
  /** Host name as reported (may be empty). */
  readonly host: string;
  readonly path: string;
}

/** OSC 7 payload "file://host/path" (percent-encoded) → host and absolute path, or null. */
export function parseOsc7(data: string): CwdReport | null {
  const match = /^file:\/\/([^/]*)(\/.*)$/.exec(data);
  if (match?.[1] === undefined || !match[2]) return null;
  try {
    const host = decodeURIComponent(match[1]);
    const path = decodeURIComponent(match[2]);
    return path.includes('\0') ? null : { host, path };
  } catch {
    return null;
  }
}

const shortName = (name: string): string => {
  const dot = name.indexOf('.');
  return dot < 0 ? name : name.slice(0, dot);
};

/**
 * Whether an OSC 7 host is this machine: empty, "localhost", or one of `names` (case-insensitive;
 * a name without a domain matches the same name with one, as `HOST` and `hostname` may differ
 * in that).
 */
export function isLocalHostname(host: string, names: readonly string[]): boolean {
  const reported = host.toLowerCase().replace(/\.$/, '');
  if (reported === '' || reported === 'localhost') return true;
  return names.some((name) => {
    const local = name.toLowerCase().replace(/\.$/, '');
    if (local === reported) return true;
    const either = !local.includes('.') || !reported.includes('.');
    return either && shortName(local) === shortName(reported);
  });
}

/** Semantic prompt marks (FinalTerm / OSC 133). */
export type PromptMark =
  | { readonly kind: 'prompt-start' }
  | { readonly kind: 'command-start' }
  | { readonly kind: 'command-executed' }
  | { readonly kind: 'command-finished'; readonly exitCode: number | null };

export function parseOsc133(data: string): PromptMark | null {
  const [kind = '', ...rest] = data.split(';');
  switch (kind) {
    case 'A':
      return { kind: 'prompt-start' };
    case 'B':
      return { kind: 'command-start' };
    case 'C':
      return { kind: 'command-executed' };
    case 'D': {
      const code = rest[0] === undefined || rest[0] === '' ? null : Number(rest[0]);
      return {
        kind: 'command-finished',
        exitCode: code !== null && Number.isInteger(code) ? code : null,
      };
    }
    default:
      return null;
  }
}
