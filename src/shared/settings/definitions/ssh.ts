import * as v from '../../schema';
import { setting } from '../define';

export const sshSettings = {
  /** Reconnect SSH terminals automatically (with backoff) when the connection drops. */
  'ssh.autoReconnect': setting(v.boolean(), false),
};
