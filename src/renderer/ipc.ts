import type { FilesBridge, VtermBridge } from '@shared/ipc/contract';
import type { IpcResult } from '@shared/ipc/define';

declare global {
  interface Window {
    readonly vterm: VtermBridge;
    readonly vtermFiles: FilesBridge;
  }
}

/** The typed preload bridge. */
export const bridge: VtermBridge = window.vterm;
export const filesBridge: FilesBridge = window.vtermFiles;

export class IpcCallError extends Error {
  override name = 'IpcCallError';
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Unwraps an invoke result envelope, throwing an {@link IpcCallError} on failure. */
export async function call<R>(pending: Promise<IpcResult<R>>): Promise<R> {
  const result = await pending;
  if (result.ok) return result.value;
  throw new IpcCallError(result.error.code, result.error.message);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
