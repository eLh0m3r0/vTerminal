import * as v from '../../schema';
import { defineService, invoke, send } from '../define';

/** OS integration: clipboard and opening links in the default browser. */
export const systemService = defineService(
  'system',
  {
    readClipboard: invoke().returns<string>(),
    writeClipboard: send(v.string({ max: 64 * 1024 * 1024 })),
    /** Only http(s) and mailto URLs; anything else is rejected in main. */
    openExternal: invoke(v.string({ max: 8192 })).returns<null>(),
  },
  {},
);
