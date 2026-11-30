/**
 * Sandboxed preload: exposes exactly the channels of the IPC contract as `window.vterm` —
 * no generic ipcRenderer access. Arguments are validated again in main.
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import {
  BRIDGE_KEY,
  FILES_BRIDGE_KEY,
  FILES_GRANT_CHANNEL,
  services,
  type FilesBridge,
} from '@shared/ipc/contract';
import { channelName } from '@shared/ipc/define';

type Listener = (...payload: unknown[]) => void;

function buildBridge(): Record<string, Record<string, unknown>> {
  const bridge: Record<string, Record<string, unknown>> = {};
  for (const definition of Object.values(services)) {
    const api: Record<string, unknown> = {};
    for (const [method, def] of Object.entries(definition.methods)) {
      const channel = channelName(definition.name, method);
      const kind: 'invoke' | 'send' = (def as { readonly kind: 'invoke' | 'send' }).kind;
      api[method] =
        kind === 'invoke'
          ? (...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(channel, ...args)
          : (...args: unknown[]): void => {
              ipcRenderer.send(channel, ...args);
            };
    }
    const events = new Set(Object.keys(definition.events));
    api.on = (event: string, listener: Listener): (() => void) => {
      if (!events.has(event)) throw new Error(`unknown event ${definition.name}.${event}`);
      const channel = channelName(definition.name, event);
      const wrapped = (_event: IpcRendererEvent, ...payload: unknown[]): void => {
        listener(...payload);
      };
      ipcRenderer.on(channel, wrapped);
      return () => {
        ipcRenderer.removeListener(channel, wrapped);
      };
    };
    bridge[definition.name] = api;
  }
  return bridge;
}

contextBridge.exposeInMainWorld(BRIDGE_KEY, buildBridge());

const files: FilesBridge = {
  pathForFile: (file) => {
    const path = webUtils.getPathForFile(file);
    // Synchronous so main has granted the path before any request that names it.
    if (path !== '') ipcRenderer.sendSync(FILES_GRANT_CHANNEL, path);
    return path;
  },
};
contextBridge.exposeInMainWorld(FILES_BRIDGE_KEY, files);
