import { appendFileSync, renameSync, statSync } from 'node:fs';

/**
 * Size-capped local log (no remote reporting, ever). Rotates to `<file>.1` when the cap is hit.
 * Logging never throws: a full disk must not take the app down.
 */
export interface Logger {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

function describe(detail: unknown): string {
  if (detail === undefined) return '';
  if (detail instanceof Error) return ` ${detail.stack ?? detail.message}`;
  if (typeof detail === 'string') return ` ${detail}`;
  try {
    return ` ${JSON.stringify(detail)}`;
  } catch {
    return ' [unserializable detail]';
  }
}

export function createFileLogger(file: string, maxBytes = 1024 * 1024): Logger {
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    size = 0;
  }
  const write = (level: string, message: string, detail: unknown): void => {
    const line = `${new Date().toISOString()} ${level} ${message}${describe(detail)}\n`;
    const bytes = Buffer.byteLength(line);
    try {
      if (size + bytes > maxBytes && size > 0) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, line, { mode: 0o600 });
      size += bytes;
    } catch {
      // Logging is best effort; there is nowhere else to report a failing log.
    }
  };
  return {
    info: (message, detail) => {
      write('INFO', message, detail);
    },
    warn: (message, detail) => {
      write('WARN', message, detail);
    },
    error: (message, detail) => {
      write('ERROR', message, detail);
    },
  };
}
