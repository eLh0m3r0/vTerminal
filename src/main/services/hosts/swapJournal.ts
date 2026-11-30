/**
 * Swaps through a backup, and their journal (ARCHITECTURE.md §8). Replacing a folder (or a file
 * where the server has no atomic rename) moves the original aside to a `.<name>.<hex>.vterm-old`
 * backup, renames the complete new item into its place, then removes the backup. A connection
 * that dies — or an app that stops — between those steps can leave the backup holding the
 * original while the new item is missing (or still under its `.vterm-tmp` name), or the backup
 * next to a finished swap.
 *
 * Every such swap is recorded before its first rename — in `<VTERM_HOME>/replace-journal.json`
 * (written only by main, fsync'ed) — with fingerprints of the original and the new item, and
 * forgotten once its backup is known to be gone. The next connection to that host repairs what
 * is left: only at the paths the journal names (never a scan of the remote tree), and nothing
 * is removed unless it is verifiably the entry the app recorded:
 *
 * | backup | target                                         | → action                          |
 * |--------|------------------------------------------------|-----------------------------------|
 * | gone   | any                                            | nothing to repair                 |
 * | there  | missing                                        | restore the original in place     |
 * | there  | the new item (same fingerprint, incoming gone) | remove the backup — if it is the  |
 * |        | and the backup is the original's fingerprint   | original (the swap had finished)  |
 * | there  | anything else                                  | keep both: the backup gets the    |
 * |        |                                                | visible "<name> (vTerminal backup)"|
 *
 * A new item still under the app's temp name (a complete upload or copy whose source is
 * untouched) is removed only when its fingerprint is the recorded one and the target holds the
 * original or the restored original; otherwise it is kept as "<name> (vTerminal new version)".
 * The user is told what happened (localised notices), except when nothing visible changed.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { labelledName, nameSet } from '@shared/explorer/names';
import { isReplaceBackupName, isWorkInProgressName } from '@shared/explorer/paths';
import { HostError, type EntryType, type FileStat } from '@shared/host/types';
import type { Notice } from '@shared/ipc/services/app';
import * as v from '@shared/schema';
import type { Logger } from '../../log';
import { writeFileAtomicSync } from '../persistence/atomicFile';
import type { TreeEndpoint } from './treeCopy';

// ---------------------------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------------------------

/** What an entry looked like: enough to tell it from anything else that took its place. */
export interface Fingerprint {
  readonly type: EntryType;
  readonly size: number;
  readonly mtimeMs: number;
  /** Folders: a hash of their entry names (renames keep it; so do date-only changes). */
  readonly children?: string;
}

export async function fingerprint(
  fs: { list(path: string): Promise<string[]> },
  path: string,
  stat: FileStat,
): Promise<Fingerprint> {
  const print = { type: stat.type, size: stat.size, mtimeMs: stat.mtimeMs };
  if (stat.type !== 'directory') return print;
  const names = (await fs.list(path)).sort();
  return { ...print, children: createHash('sha256').update(names.join('\0')).digest('hex') };
}

/** Whether `now` is (still) the entry `recorded` describes. */
export function sameEntry(recorded: Fingerprint, now: Fingerprint): boolean {
  if (recorded.type !== now.type) return false;
  // A folder's own date changes when it moves to another parent on some file systems.
  if (recorded.type === 'directory') return recorded.children === now.children;
  return recorded.size === now.size && recorded.mtimeMs === now.mtimeMs;
}

// ---------------------------------------------------------------------------------------------
// The swap
// ---------------------------------------------------------------------------------------------

/** One swap: `incoming` replaces `target`; the original waits at `backup` meanwhile. */
export interface Swap {
  readonly target: string;
  readonly backup: string;
  readonly incoming: string;
  readonly original: Fingerprint;
  readonly replacement: Fingerprint;
}

/** The journal as a swap sees it (one host). */
export interface SwapLog {
  /**
   * Records `swap` before its first step. `settle` is called once the swap is over: with
   * `backupGone` it is forgotten, otherwise it waits for the repair. Until then it is in
   * progress, and no repair (on whatever connection) touches it.
   */
  begin(swap: Swap): { settle(backupGone: boolean): void };
}

async function absent(endpoint: TreeEndpoint, path: string): Promise<boolean> {
  try {
    await endpoint.lstat(path);
    return false;
  } catch (error) {
    return error instanceof HostError && error.code === 'not-found';
  }
}

/**
 * Puts `incoming` in the place of `target` through `backup` (a fresh `tempSibling(target,
 * 'old')`): the original steps aside, the new item takes its name, the backup is removed; a
 * failed second step puts the original back. Journaled when the endpoint has a journal: the
 * entry is forgotten only once the backup is known to be gone — else the next connection
 * repairs (see the table above).
 */
export async function swapThroughBackup(
  endpoint: TreeEndpoint,
  incoming: { readonly path: string; readonly stat: FileStat },
  target: { readonly path: string; readonly stat: FileStat },
  backup: string,
): Promise<void> {
  const record = endpoint.swaps
    ? endpoint.swaps.begin({
        target: target.path,
        backup,
        incoming: incoming.path,
        original: await fingerprint(endpoint, target.path, target.stat),
        replacement: await fingerprint(endpoint, incoming.path, incoming.stat),
      })
    : null;
  try {
    await endpoint.rename(target.path, backup);
    try {
      await endpoint.rename(incoming.path, target.path);
    } catch (error) {
      await endpoint.rename(backup, target.path).catch(() => undefined);
      throw error;
    }
    await endpoint.removeTree(backup).catch(() => undefined);
  } finally {
    if (record) record.settle(await absent(endpoint, backup));
  }
}

// ---------------------------------------------------------------------------------------------
// Repair: decision (pure) and execution
// ---------------------------------------------------------------------------------------------

export type SwapAction = 'forget' | 'restore' | 'removeBackup' | 'keepBoth';
/** What becomes of a new item still under the app's temp name. */
export type IncomingFate = 'none' | 'discard' | 'keep';

export interface SwapDecision {
  readonly action: SwapAction;
  readonly incoming: IncomingFate;
}

/** Fingerprints of what is at the swap's three paths now (null = nothing). */
export interface SwapFacts {
  readonly backup: Fingerprint | null;
  readonly target: Fingerprint | null;
  readonly incoming: Fingerprint | null;
}

/** The decision table of the module comment. */
export function decideSwapRepair(swap: Swap, facts: SwapFacts): SwapDecision {
  const temp = facts.incoming !== null && isWorkInProgressName(posix.basename(swap.incoming));
  const verified = facts.incoming !== null && sameEntry(swap.replacement, facts.incoming);
  const fate = (removable: boolean): IncomingFate =>
    !temp ? 'none' : removable && verified ? 'discard' : 'keep';
  if (facts.backup === null) return { action: 'forget', incoming: fate(facts.target !== null) };
  if (facts.target === null) return { action: 'restore', incoming: fate(true) };
  if (
    facts.incoming === null &&
    sameEntry(swap.replacement, facts.target) &&
    sameEntry(swap.original, facts.backup)
  )
    return { action: 'removeBackup', incoming: 'none' };
  return { action: 'keepBoth', incoming: fate(false) };
}

/** The few operations a repair needs, on one connection (never re-entering its cleanup). */
export interface RepairFs {
  /** null when nothing is at `path`. */
  lstat(path: string): Promise<FileStat | null>;
  /** Never replaces an existing `to`. */
  rename(from: string, to: string): Promise<void>;
  removeTree(path: string): Promise<void>;
  list(dir: string): Promise<string[]>;
}

/** What the user is told about one repaired swap (or a leftover temp that was kept). */
export interface SwapOutcome {
  readonly result: 'restored' | 'removedBackup' | 'keptBackup' | 'unchanged' | 'keptLeftover';
  /** The item the swap was replacing (keptLeftover: the temp entry that was kept). */
  readonly target: string;
  /** keptBackup: where the original is now (a visible name). */
  readonly backup?: string;
  /** Where the new version was kept (a visible name), when it was. */
  readonly kept?: string;
}

const BACKUP_LABEL = 'vTerminal backup';
const NEW_VERSION_LABEL = 'vTerminal new version';

async function printOf(fs: RepairFs, path: string): Promise<Fingerprint | null> {
  const stat = await fs.lstat(path);
  return stat ? fingerprint(fs, path, stat) : null;
}

export async function planSwapRepair(fs: RepairFs, swap: Swap): Promise<SwapDecision> {
  const [backup, target, incoming] = await Promise.all([
    printOf(fs, swap.backup),
    printOf(fs, swap.target),
    printOf(fs, swap.incoming),
  ]);
  return decideSwapRepair(swap, { backup, target, incoming });
}

/** Renames `path` to a free visible name next to `target`; resolves with the new path. */
async function keepVisible(fs: RepairFs, path: string, target: string, label: string) {
  const stat = await fs.lstat(path);
  const dir = posix.dirname(target);
  const name = labelledName(
    posix.basename(target),
    stat?.type === 'directory',
    label,
    nameSet(await fs.list(dir)),
  );
  await fs.rename(path, posix.join(dir, name));
  return posix.join(dir, name);
}

/** Carries out a decision; resolves with what the user is told (null: nothing visible changed). */
export async function applySwapRepair(
  fs: RepairFs,
  swap: Swap,
  decision: SwapDecision,
): Promise<SwapOutcome | null> {
  let result: SwapOutcome['result'] = 'unchanged';
  let backup: string | undefined;
  if (decision.action === 'restore') {
    await fs.rename(swap.backup, swap.target);
    result = 'restored';
  } else if (decision.action === 'removeBackup') {
    await fs.removeTree(swap.backup);
    result = 'removedBackup';
  } else if (decision.action === 'keepBoth') {
    backup = await keepVisible(fs, swap.backup, swap.target, BACKUP_LABEL);
    result = 'keptBackup';
  }
  let kept: string | undefined;
  if (decision.incoming === 'discard') await fs.removeTree(swap.incoming);
  if (decision.incoming === 'keep')
    kept = await keepVisible(fs, swap.incoming, swap.target, NEW_VERSION_LABEL);
  if (result === 'unchanged' && kept === undefined) return null;
  return {
    result,
    target: swap.target,
    ...(backup !== undefined ? { backup } : {}),
    ...(kept !== undefined ? { kept } : {}),
  };
}

/** The notice for an outcome on `host` (a destination as the user named it). */
export function swapNotice(outcome: SwapOutcome, host: string): Omit<Notice, 'id'> {
  const name = posix.basename(outcome.target);
  const kept = outcome.kept !== undefined ? posix.basename(outcome.kept) : null;
  switch (outcome.result) {
    case 'restored':
      return kept === null
        ? { level: 'warning', key: 'explorer.recovery.restored', params: { name, host } }
        : {
            level: 'warning',
            key: 'explorer.recovery.restoredKeptNew',
            params: { name, host, kept },
          };
    case 'removedBackup':
      return { level: 'info', key: 'explorer.recovery.removedBackup', params: { name, host } };
    case 'keptBackup': {
      const backup = posix.basename(outcome.backup ?? '');
      return kept === null
        ? { level: 'warning', key: 'explorer.recovery.keptBackup', params: { name, host, backup } }
        : {
            level: 'warning',
            key: 'explorer.recovery.keptBackupAndNew',
            params: { name, host, backup, kept },
          };
    }
    case 'unchanged':
      return {
        level: 'warning',
        key: 'explorer.recovery.keptNew',
        params: { name, host, kept: kept ?? '' },
      };
    case 'keptLeftover':
      return {
        level: 'warning',
        key: 'explorer.recovery.keptLeftover',
        params: { host, path: outcome.target },
      };
  }
}

// ---------------------------------------------------------------------------------------------
// The persisted journal
// ---------------------------------------------------------------------------------------------

interface Entry extends Swap {
  readonly id: string;
  /** Host id (`ssh:<destination>`). */
  readonly host: string;
}

const ENTRY_TYPES: readonly EntryType[] = ['file', 'directory', 'symlink', 'other'];
const printSchema = v.object({
  type: v.oneOf(ENTRY_TYPES),
  size: v.number({ min: 0 }),
  mtimeMs: v.number(),
  children: v.optional(v.string({ min: 64, max: 64 })),
});
const storedSchema = v.object({ version: v.literal(1), entries: v.array(v.unknown()) });
const entrySchema = v.object({
  id: v.string({ min: 1, max: 64 }),
  host: v.string({ min: 1, max: 300 }),
  target: v.canonicalPath(),
  backup: v.canonicalPath(),
  incoming: v.canonicalPath(),
  original: printSchema,
  replacement: printSchema,
});

/** A backup the app made itself for `target`: its own sibling with the backup name. */
export function isOwnBackup(swap: Pick<Swap, 'target' | 'backup'>): boolean {
  return (
    posix.dirname(swap.backup) === posix.dirname(swap.target) &&
    isReplaceBackupName(posix.basename(swap.backup))
  );
}

export interface HostSwaps extends SwapLog {
  /** Whether anything waits for repair on this host (swaps in progress do not). */
  pending(): boolean;
  /** Whether a recorded swap names `path` (its backup or new item): only the repair touches it. */
  owns(path: string): boolean;
  /** Repairs every recorded swap through `fs` (a connection after the swap's own). */
  repair(fs: RepairFs): Promise<void>;
  /** Tells the user (used for leftover temps that were kept). */
  report(outcome: SwapOutcome): void;
}

export class SwapJournal {
  private readonly entries = new Map<string, Entry>();
  /** Swaps of this process still in progress (never repaired from under them). */
  private readonly inProgress = new Set<string>();

  constructor(
    private readonly file: string | null,
    private readonly logger: Logger,
    private readonly onOutcome: (host: string, outcome: SwapOutcome) => void,
  ) {}

  load(): void {
    if (!this.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.logger.warn('replace journal unreadable, ignored', String(error));
      return;
    }
    const stored = v.parse(storedSchema, raw);
    if (!stored.ok) {
      this.logger.warn('replace journal has an unknown format, ignored');
      return;
    }
    for (const candidate of stored.value.entries) {
      const parsed = v.parse(entrySchema, candidate);
      if (parsed.ok && isOwnBackup(parsed.value)) this.entries.set(parsed.value.id, parsed.value);
      else this.logger.warn('replace journal: skipped an invalid entry');
    }
  }

  /** The journal of one host. */
  forHost(host: string): HostSwaps {
    const mine = (): Entry[] => [...this.entries.values()].filter((entry) => entry.host === host);
    const waiting = (): Entry[] => mine().filter((entry) => !this.inProgress.has(entry.id));
    return {
      begin: (swap) => this.begin(host, swap),
      pending: () => waiting().length > 0,
      owns: (path) => mine().some((entry) => entry.backup === path || entry.incoming === path),
      repair: (fs) => this.repair(waiting(), fs),
      report: (outcome) => {
        this.onOutcome(host, outcome);
      },
    };
  }

  private begin(host: string, swap: Swap): { settle(backupGone: boolean): void } {
    if (!isOwnBackup(swap))
      throw new HostError('invalid-argument', `not a backup of ${swap.target}`, swap.backup);
    const entry: Entry = { ...swap, id: randomBytes(8).toString('hex'), host };
    this.entries.set(entry.id, entry);
    this.inProgress.add(entry.id);
    this.save();
    return {
      settle: (backupGone) => {
        this.inProgress.delete(entry.id);
        if (backupGone) this.forget(entry.id);
      },
    };
  }

  private async repair(entries: readonly Entry[], fs: RepairFs): Promise<void> {
    for (const entry of entries) {
      try {
        const outcome = await applySwapRepair(fs, entry, await planSwapRepair(fs, entry));
        this.forget(entry.id);
        if (outcome) {
          this.logger.info('replace journal: repaired an interrupted swap', {
            result: outcome.result,
          });
          this.onOutcome(entry.host, outcome);
        }
      } catch (error) {
        // The connection went again: everything left waits for the next one.
        if (error instanceof HostError && error.code === 'unavailable') return;
        // Kept: nothing was removed that the next attempt could not still decide about.
        this.logger.warn('replace journal: could not repair an interrupted swap', String(error));
      }
    }
  }

  private forget(id: string): void {
    if (this.entries.delete(id)) this.save();
  }

  private save(): void {
    if (!this.file) return;
    const entries = [...this.entries.values()];
    try {
      writeFileAtomicSync(this.file, `${JSON.stringify({ version: 1, entries })}\n`);
    } catch (error) {
      // Still kept in memory: this session's next connection repairs; only a crash would not.
      this.logger.warn('replace journal could not be written', String(error));
    }
  }
}
