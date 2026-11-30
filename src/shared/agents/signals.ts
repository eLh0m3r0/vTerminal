/**
 * Status and notification escape sequences that programs (notably AI coding agents) write to the
 * terminal. Parsed by vtermd for every session — visible or not — and forwarded as `signal`
 * events. Findings about what the real CLIs emit are documented in docs/ARCHITECTURE.md §9.
 *
 *   OSC 7501 ; ?                         probe: "does the terminal speak the Program Status
 *                                        Protocol?" — vtermd answers `OSC 7501 ; ? ST`
 *   OSC 7501 ; state=<s>:app=<a>[:id=<sub>][:kind=<k>][:progress=<n>][:title=<b64>][:msg=<b64>]
 *   OSC 7501 ; state=clear[:id=<sub>]
 *   OSC 9 ; <text>                       iTerm2-style notification
 *   OSC 9 ; 4 ; <st> ; <pr>              ConEmu progress (0 clear, 1 set, 2 error, 3 busy, 4 paused)
 *   OSC 777 ; notify ; <title> ; <body>  urxvt / Ghostty notification
 *   OSC 99 ; <meta> ; <payload>          kitty desktop notification
 */

export const PROGRAM_STATUS_OSC = 7501;
/** Our answer to the probe: any OSC 7501 reply starting with "?" means "supported". */
export const PROGRAM_STATUS_REPLY = '\x1b]7501;?\x1b\\';

export type ProgramState = 'working' | 'blocked' | 'done' | 'idle' | 'error' | 'clear';
const PROGRAM_STATES: readonly ProgramState[] = [
  'working',
  'blocked',
  'done',
  'idle',
  'error',
  'clear',
];

export type ProgressState = 'clear' | 'set' | 'error' | 'busy' | 'paused';
const PROGRESS_STATES: readonly ProgressState[] = ['clear', 'set', 'error', 'busy', 'paused'];

export type TerminalSignal =
  | {
      readonly kind: 'status';
      readonly state: ProgramState;
      /** Reporting program, e.g. "claude-code". */
      readonly app?: string;
      /** Sub-task id; absent for the program's main status. */
      readonly subId?: string;
      /** What a blocked program waits for, e.g. "permission", "question", "auth". */
      readonly reason?: string;
      readonly message?: string;
    }
  | { readonly kind: 'notify'; readonly title?: string; readonly body?: string }
  | { readonly kind: 'progress'; readonly state: ProgressState }
  /** OSC 133;C — the shell started running a command. */
  | { readonly kind: 'command-executed' }
  /** OSC 133;D — the command finished (exit code when reported). */
  | { readonly kind: 'command-finished'; readonly exitCode: number | null };

const MAX_TEXT = 300;
const TOKEN = /^[A-Za-z0-9_.+-]{1,64}$/;

/** Removes control characters and limits the length of untrusted text. */
export function cleanText(text: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return cleaned.length > MAX_TEXT ? `${cleaned.slice(0, MAX_TEXT - 1)}…` : cleaned;
}

function decodeBase64(text: string): string | null {
  try {
    const binary = atob(text);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function optional<K extends string, V>(key: K, value: V | null | undefined): { [P in K]?: V } {
  return (value === null || value === undefined || value === '' ? {} : { [key]: value }) as {
    [P in K]?: V;
  };
}

/** `true` for the probe `OSC 7501 ; ?`. */
export function isProgramStatusProbe(data: string): boolean {
  return data === '?';
}

export function parseProgramStatus(data: string): TerminalSignal | null {
  if (data.length > 8192 || data.startsWith('?')) return null;
  const fields = new Map<string, string>();
  for (const part of data.split(':')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    fields.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const state = fields.get('state');
  if (!state || !(PROGRAM_STATES as readonly string[]).includes(state)) return null;
  const token = (key: string): string | null => {
    const value = fields.get(key);
    return value !== undefined && TOKEN.test(value) ? value : null;
  };
  const text = (key: string): string | null => {
    const value = fields.get(key);
    if (value === undefined) return null;
    const decoded = decodeBase64(value);
    return decoded === null ? null : cleanText(decoded);
  };
  return {
    kind: 'status',
    state: state as ProgramState,
    ...optional('app', token('app')),
    ...optional('subId', token('id')),
    ...optional('reason', token('kind')),
    ...optional('message', text('msg') ?? text('title')),
  };
}

/** ConEmu OSC 9 sub-commands other than progress; they are not notifications. */
const CONEMU_COMMANDS = new Set(['1', '2', '3', '5', '6', '7', '8', '9', '10', '11', '12']);

export function parseOsc9(data: string): TerminalSignal | null {
  const progress = /^4;(\d)(?:;(\d{1,3}))?;?$/.exec(data);
  if (progress) {
    const state = PROGRESS_STATES[Number(progress[1])];
    return state ? { kind: 'progress', state } : null;
  }
  const prefix = /^(\d{1,2});/.exec(data);
  if (prefix?.[1] && (CONEMU_COMMANDS.has(prefix[1]) || prefix[1] === '4')) return null;
  const body = cleanText(data);
  return body ? { kind: 'notify', body } : null;
}

export function parseOsc777(data: string): TerminalSignal | null {
  const parts = data.split(';');
  if (parts[0] !== 'notify') return null;
  const title = cleanText(parts[1] ?? '');
  const body = cleanText(parts.slice(2).join(';'));
  if (!title && !body) return null;
  return { kind: 'notify', ...optional('title', title), ...optional('body', body) };
}

/**
 * kitty notifications may arrive in chunks (`d=0` = more follows); only the final chunk counts,
 * which is enough to know that the program asked for attention.
 */
export function parseOsc99(data: string): TerminalSignal | null {
  const semicolon = data.indexOf(';');
  if (semicolon < 0) return null;
  const meta = new Map<string, string>();
  for (const part of data.slice(0, semicolon).split(':')) {
    const eq = part.indexOf('=');
    if (eq > 0) meta.set(part.slice(0, eq), part.slice(eq + 1));
  }
  if (meta.get('d') === '0') return null;
  const payloadType = meta.get('p') ?? 'title';
  if (payloadType !== 'title' && payloadType !== 'body') return null;
  const raw = data.slice(semicolon + 1);
  const text = cleanText(meta.get('e') === '1' ? (decodeBase64(raw) ?? '') : raw);
  if (!text) return null;
  return { kind: 'notify', ...(payloadType === 'title' ? { title: text } : { body: text }) };
}
