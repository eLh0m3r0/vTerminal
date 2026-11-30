import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import {
  channelName,
  type EventPayload,
  type IpcResult,
  type ServiceDef,
  type ServiceImpl,
} from '@shared/ipc/define';
import { services, type ServiceName, type Services } from '@shared/ipc/contract';
import { parse, formatIssues } from '@shared/schema';
import type { Logger } from '../log';

/** Decides whether an IPC message comes from our own renderer's main frame. */
export type SenderCheck = (event: IpcMainEvent | IpcMainInvokeEvent) => boolean;

export function createSenderCheck(
  isTrustedContents: (contents: WebContents) => boolean,
  isTrustedUrl: (url: string) => boolean,
): SenderCheck {
  return (event) => {
    const frame = event.senderFrame;
    if (!frame || frame.isDestroyed()) return false;
    if (!isTrustedContents(event.sender)) return false;
    if (frame !== event.sender.mainFrame) return false;
    return isTrustedUrl(frame.url);
  };
}

/** Error with a machine-readable code that survives the IPC envelope. */
export class IpcError extends Error {
  override name = 'IpcError';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function toErrorInfo(error: unknown): { code: string; message: string } {
  if (error instanceof IpcError) return { code: error.code, message: error.message };
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'internal';
  return { code, message: error instanceof Error ? error.message : String(error) };
}

/**
 * Registers every method of a service: invoke methods via ipcMain.handle (result envelope), send
 * methods via ipcMain.on. Each call is sender-checked and its arguments validated against the
 * contract before the implementation runs.
 */
export function registerService<K extends ServiceName>(
  name: K,
  impl: ServiceImpl<Services[K]>,
  checkSender: SenderCheck,
  logger: Logger,
): () => void {
  const definition: ServiceDef = services[name];
  const channels: string[] = [];
  for (const [method, def] of Object.entries(definition.methods)) {
    const channel = channelName(definition.name, method);
    channels.push(channel);
    const fn = (impl as Record<string, (...args: unknown[]) => unknown>)[method];
    if (typeof fn !== 'function') throw new Error(`missing IPC implementation ${channel}`);
    if (def.kind === 'invoke') {
      ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<IpcResult<unknown>> => {
        if (!checkSender(event)) {
          logger.warn('rejected IPC from untrusted sender', {
            channel,
            url: event.senderFrame?.url,
          });
          // eslint-disable-next-line vterm/no-ui-literals -- diagnostic for logs, never rendered
          return { ok: false, error: { code: 'forbidden', message: 'untrusted sender' } };
        }
        const parsed = parse(def.args, args);
        if (!parsed.ok) {
          logger.warn('rejected IPC with invalid arguments', {
            channel,
            issues: formatIssues(parsed.issues),
          });
          return {
            ok: false,
            error: { code: 'invalid-arguments', message: formatIssues(parsed.issues) },
          };
        }
        try {
          const value = await fn.apply(impl, parsed.value as unknown[]);
          return { ok: true, value };
        } catch (error) {
          const info = toErrorInfo(error);
          logger.error(`IPC ${channel} failed`, error);
          return { ok: false, error: info };
        }
      });
    } else {
      ipcMain.on(channel, (event, ...args: unknown[]) => {
        if (!checkSender(event)) {
          logger.warn('rejected IPC from untrusted sender', { channel });
          return;
        }
        const parsed = parse(def.args, args);
        if (!parsed.ok) {
          logger.warn('rejected IPC with invalid arguments', {
            channel,
            issues: formatIssues(parsed.issues),
          });
          return;
        }
        try {
          fn.apply(impl, parsed.value as unknown[]);
        } catch (error) {
          logger.error(`IPC ${channel} failed`, error);
        }
      });
    }
  }
  return () => {
    for (const channel of channels) {
      ipcMain.removeHandler(channel);
      ipcMain.removeAllListeners(channel);
    }
  };
}

/** Typed main → renderer event emission. */
export function emitEvent<K extends ServiceName, E extends keyof Services[K]['events'] & string>(
  contents: WebContents,
  service: K,
  event: E,
  ...payload: EventPayload<Services[K], E> & readonly unknown[]
): void {
  if (contents.isDestroyed()) return;
  contents.send(channelName(services[service].name, event), ...payload);
}
