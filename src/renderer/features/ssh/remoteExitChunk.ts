import { deferred } from '../../components/deferred';

/** The bar over an ended SSH terminal: loaded when idle, most sessions never show it. */
export const remoteExitChunk = deferred(() =>
  import('./RemoteExitOverlay').then((module) => module.RemoteExitOverlay),
);
