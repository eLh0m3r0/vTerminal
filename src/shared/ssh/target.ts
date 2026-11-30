/**
 * SSH destinations as the user types them (`user@host[:port]`, `[v6]:port`) or picks them from
 * the OpenSSH config (aliases). Validation is deliberately strict: a destination ends up as an
 * ssh argument, so nothing that could look like an option or contain shell/whitespace/control
 * characters is accepted.
 */

export interface SshTarget {
  /** Host name, address or OpenSSH config alias. */
  readonly host: string;
  readonly user?: string;
  readonly port?: number;
}

const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const HOST = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/;
const IPV6 = /^[0-9A-Fa-f:.]{2,45}(%[A-Za-z0-9]{1,16})?$/;

export type TargetError = 'empty' | 'invalid-user' | 'invalid-host' | 'invalid-port';

export type ParsedTarget =
  | { readonly ok: true; readonly target: SshTarget }
  | { readonly ok: false; readonly error: TargetError };

export function isValidHostName(host: string): boolean {
  return HOST.test(host) || (host.includes(':') && IPV6.test(host));
}

/** Parses `user@host:port`, `host`, `[::1]:2222`, `user@[fe80::1%en0]`. */
export function parseTarget(input: string): ParsedTarget {
  const text = input.trim();
  if (text === '') return { ok: false, error: 'empty' };
  let rest = text;
  let user: string | undefined;
  const at = rest.lastIndexOf('@');
  if (at >= 0) {
    user = rest.slice(0, at);
    rest = rest.slice(at + 1);
    if (!USER.test(user)) return { ok: false, error: 'invalid-user' };
  }
  let host: string;
  let portText: string | undefined;
  if (rest.startsWith('[')) {
    const close = rest.indexOf(']');
    if (close < 0) return { ok: false, error: 'invalid-host' };
    host = rest.slice(1, close);
    const after = rest.slice(close + 1);
    if (after !== '') {
      if (!after.startsWith(':')) return { ok: false, error: 'invalid-host' };
      portText = after.slice(1);
    }
    if (!IPV6.test(host) || !host.includes(':')) return { ok: false, error: 'invalid-host' };
  } else {
    const colon = rest.indexOf(':');
    host = colon >= 0 ? rest.slice(0, colon) : rest;
    if (colon >= 0) portText = rest.slice(colon + 1);
    if (!HOST.test(host)) return { ok: false, error: 'invalid-host' };
  }
  let port: number | undefined;
  if (portText !== undefined) {
    if (!/^[0-9]{1,5}$/.test(portText)) return { ok: false, error: 'invalid-port' };
    port = Number(portText);
    if (port < 1 || port > 65_535) return { ok: false, error: 'invalid-port' };
  }
  return {
    ok: true,
    target: {
      host,
      ...(user !== undefined ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
    },
  };
}

/** Canonical text form (what is stored as `Workspace.sshHost`). */
export function formatTarget(target: SshTarget): string {
  const host = target.host.includes(':') ? `[${target.host}]` : target.host;
  return `${target.user !== undefined ? `${target.user}@` : ''}${host}${target.port !== undefined ? `:${target.port}` : ''}`;
}

/** Canonical form of user input, or null when it is not a valid destination. */
export function normalizeTarget(input: string): string | null {
  const parsed = parseTarget(input);
  return parsed.ok ? formatTarget(parsed.target) : null;
}
