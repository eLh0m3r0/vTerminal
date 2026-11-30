import * as v from '../../schema';
import type { ConnectionStatus } from '../../ssh/connection';
import { normalizeTarget } from '../../ssh/target';
import type { BroadRoot } from '../../state/broadRoots';
import { defineService, event, invoke } from '../define';

/** A canonical SSH destination (`user@host:port` or a config alias). */
const target = v.refine(v.string({ min: 1, max: 300 }), (value) =>
  normalizeTarget(value) === value ? null : 'must be a canonical SSH destination',
);

export interface SshHostEntry {
  readonly alias: string;
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
}

export interface SshHostList {
  readonly hosts: readonly SshHostEntry[];
  /** The config file that was read. */
  readonly configFile: string;
  /** True when VTERM_SSH_CONFIG replaces ~/.ssh/config. */
  readonly custom: boolean;
}

export interface RemoteFolder {
  readonly name: string;
  readonly path: string;
  readonly hidden: boolean;
}

export const sshService = defineService(
  'ssh',
  {
    /** Concrete host aliases from the user's OpenSSH config (read-only). */
    listHosts: invoke().returns<SshHostList>(),
    /** Current state of every known destination. */
    statuses: invoke().returns<ConnectionStatus[]>(),
    /** Connects without prompting (agent/keys); the result says when a terminal sign-in is needed. */
    connect: invoke(target).returns<ConnectionStatus>(),
    /** Ends the shared connection (and the host's terminals with it). */
    disconnect: invoke(target).returns<null>(),
    /** Remote home folder (requires a connection). */
    home: invoke(target).returns<string>(),
    /** Sub-folders for the remote folder picker (requires a connection). */
    folders: invoke(target, v.canonicalPath()).returns<RemoteFolder[]>(),
    inspect: invoke(target, v.canonicalPath()).returns<'directory' | 'file' | 'missing'>(),
    /**
     * A remote folder about to become a workspace root: its real path (links resolved) and why it
     * is an over-broad root, if it is — a link to `/` is `/` (round 3 N13).
     */
    resolveFolder: invoke(target, v.canonicalPath()).returns<{
      path: string;
      broad: BroadRoot | null;
    }>(),
    /** Whether tmux exists on the host (the tmux option is only offered then). */
    tmuxAvailable: invoke(target).returns<boolean>(),
  },
  {
    status: event<[status: ConnectionStatus]>(),
  },
);
