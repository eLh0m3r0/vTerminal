/**
 * Size-capped local log. When the file would exceed `maxBytes` it is rotated to `<file>.1`
 * (one generation kept), so the log never grows without bound. Every filesystem operation is
 * guarded: a full disk or a vanished directory must never take the daemon down.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface FileLoggerOptions {
  readonly file: string;
  readonly maxBytes: number;
  readonly now?: () => number;
}

export function createFileLogger({ file, maxBytes, now = Date.now }: FileLoggerOptions): Logger {
  let size = 0;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    size = statSync(file).size;
  } catch {
    size = 0;
  }

  function write(level: LogLevel, message: string): void {
    const line = `${new Date(now()).toISOString()} ${level} [${process.pid}] ${message.replace(/\n/g, '\\n')}\n`;
    const bytes = Buffer.byteLength(line);
    try {
      if (size + bytes > maxBytes && size > 0) {
        renameSync(file, `${file}.1`);
        size = 0;
      }
      appendFileSync(file, line, { mode: 0o600 });
      size += bytes;
    } catch {
      // Logging is best effort by design (full disk, removed directory); never throw from here.
    }
  }

  return {
    info: (m) => write('info', m),
    warn: (m) => write('warn', m),
    error: (m) => write('error', m),
  };
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return String(error);
}
