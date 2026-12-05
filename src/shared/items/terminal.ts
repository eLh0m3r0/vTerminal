import * as v from '../schema';

/** A terminal item is a view onto one daemon session. */
export const terminalItemProps = v.object({
  /** Daemon session id. Stable across app restarts and across reboot restores. */
  sessionId: v.id(),
  /** Last known working directory; used to restore the session after a reboot. */
  cwd: v.absolutePath(),
  /**
   * Terminals of a "Recovered sessions" workspace: what the session was when vTerminal found it
   * in no layout. `program` names it before it was ever shown (the shell or the program in
   * front); `remote` marks an SSH session and `host` its destination, when known — it then lives
   * in the recovered workspace of that host and restarts over ssh in its folder (`cwd`). An SSH
   * session of unknown host is never restarted: a local shell in its place would pose as it.
   */
  /**
   * The terminal of a saved command (SPEC §4.2): its id (Restart runs it again, while it still
   * exists) and name (the terminal's title). Never run on its own: only by Restart.
   */
  savedCommand: v.optional(
    v.object({
      id: v.id(),
      name: v.string({ min: 1, max: 200 }),
    }),
  ),
  recovered: v.optional(
    v.object({
      program: v.string({ min: 1, max: 200 }),
      remote: v.boolean(),
      host: v.optional(v.string({ min: 1, max: 500 })),
    }),
  ),
});
export type TerminalItemProps = v.Infer<typeof terminalItemProps>;
