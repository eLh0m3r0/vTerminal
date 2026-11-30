/**
 * Copy / move / duplicate / import jobs with Finder semantics: name conflicts are asked about
 * (Replace / Keep both / Skip / Stop, optionally for all remaining), folders can never go into
 * themselves, every item gets its own result, and a cancelled job keeps what was already
 * finished.
 *
 * Replace never destroys the destination before the replacement is complete: the new item is
 * written (or moved) under a temporary name next to the destination and swapped in only then. A
 * replaced item goes to the Trash where the host has one (reported, so Undo can put it back),
 * otherwise it is deleted once the new one is in its place. Cancel, errors, a full disk or a lost
 * connection leave the destination as it was.
 *
 * "Same item", "into itself" and "contains the source" are decided by identity (see
 * identity.ts), never by comparing path strings.
 */
import {
  HostError,
  type CopyOptions,
  type FileStat,
  type Host,
  type HostFs,
  type TransferProgress as CopyProgress,
} from '@shared/host/types';
import { toHostError } from '../hosts/localHost';
import { tempSibling } from '../hosts/treeCopy';
import { copyName, nameSet } from '@shared/explorer/names';
import { basename, dirname, join, outermost } from '@shared/explorer/paths';
import type {
  ItemError,
  TransferItemResult,
  TransferProgress,
  TransferRequest,
  TransferResult,
} from '@shared/explorer/types';
import { Identities, type EntryId } from './identity';

export type ConflictChoice = 'replace' | 'keepBoth' | 'skip' | 'stop';

export interface ConflictQuestion {
  readonly name: string;
  readonly folder: string;
  readonly isDirectory: boolean;
  /** Replace deletes permanently (no Trash on this host). */
  readonly permanent: boolean;
  /** More items follow, so "apply to all" makes sense. */
  readonly more: boolean;
}

export interface TransferContext {
  readonly host: Host;
  readonly ask: (question: ConflictQuestion) => Promise<{ choice: ConflictChoice; all: boolean }>;
  readonly signal: AbortSignal;
  readonly onProgress: (progress: TransferProgress) => void;
  /** The local machine's fs: import sources (Finder) and export targets (downloads) live there. */
  readonly localFs: HostFs;
  /** Whether the local machine has a Trash (replaced local files go there on export). */
  readonly localTrash: boolean;
  /** A replaced item went to the Trash at `trashedTo` (it can be put back at `target`). */
  readonly onReplaced?: (target: string, trashedTo: string) => void;
}

const PROGRESS_INTERVAL_MS = 100;

export function itemError(error: unknown): ItemError {
  const failure = toHostError(error);
  return { code: failure.code, message: failure.message };
}

async function treeSize(fs: HostFs, path: string, signal: AbortSignal): Promise<number> {
  if (signal.aborted) return 0;
  const stat = await fs.lstat(path);
  if (stat.type !== 'directory') return stat.type === 'file' ? stat.size : 0;
  let total = 0;
  for (const entry of await fs.readdir(path))
    total += await treeSize(fs, join(path, entry.name), signal);
  return total;
}

async function lstatOrNull(fs: HostFs, path: string): Promise<FileStat | null> {
  try {
    return await fs.lstat(path);
  } catch (error) {
    if (error instanceof HostError && error.code === 'not-found') return null;
    throw error;
  }
}

async function freeCopyName(
  fs: HostFs,
  dir: string,
  name: string,
  isDirectory: boolean,
): Promise<string> {
  const taken = nameSet((await fs.readdir(dir)).map((entry) => entry.name));
  return join(dir, copyName(name, isDirectory, taken));
}

/**
 * Replace on a host with a Trash: `produce` writes the new item to a temporary sibling; then
 * the old item goes to the Trash and the new one takes its name. Should that last step fail,
 * the old item comes back from the Trash and `rollback` undoes `produce`. Resolves with where
 * the old item went (null when the Trash does not say).
 */
async function replaceViaTrash(
  fs: HostFs,
  target: string,
  produce: (temp: string) => Promise<void>,
  rollback: (temp: string) => Promise<void>,
): Promise<string | null> {
  const temp = tempSibling(target);
  await produce(temp);
  let trashedTo: string | null;
  try {
    trashedTo = await fs.trash(target);
  } catch (error) {
    await rollback(temp);
    throw error;
  }
  try {
    await fs.rename(temp, target);
  } catch (error) {
    if (trashedTo !== null) await fs.rename(trashedTo, target).catch(() => undefined);
    await rollback(temp);
    throw error;
  }
  return trashedTo;
}

const intoItself = (source: string): TransferItemResult => ({
  source,
  target: null,
  status: 'failed',
  // eslint-disable-next-line vterm/no-ui-literals -- diagnostic; the UI localises by code
  error: { code: 'intoItself', message: 'a folder cannot go into itself' },
});

const containsSource = (source: string, target: string): TransferItemResult => ({
  source,
  target,
  status: 'failed',
  // eslint-disable-next-line vterm/no-ui-literals -- diagnostic; the UI localises by code
  error: { code: 'containsSource', message: 'the destination contains the source' },
});

export async function runTransfer(
  request: TransferRequest,
  context: TransferContext,
): Promise<TransferResult> {
  const { host, signal } = context;
  const sources = outermost(request.sources);
  const results: TransferItemResult[] = [];
  // An import moves (⌘-drop from Finder) only onto the local machine; an upload is always a
  // copy — the local originals stay, whatever the request says.
  const importMoves = request.kind === 'import' && request.move === true && host.kind === 'local';
  const renames = request.kind === 'move' || importMoves;
  const copying = !renames;
  const sourceFs = request.kind === 'import' ? context.localFs : host.fs;
  const targetFs = request.kind === 'export' ? context.localFs : host.fs;
  const targetTrash = request.kind === 'export' ? context.localTrash : host.capabilities.trash;
  // Source and destination on the same machine (identities comparable, rename possible).
  const sameHost =
    (request.kind !== 'import' && request.kind !== 'export') || host.kind === 'local';
  const progress: TransferProgress = {
    jobId: request.jobId,
    kind: request.kind,
    doneItems: 0,
    totalItems: sources.length,
    doneBytes: 0,
    totalBytes: 0,
    current: '',
  };
  let state = progress;
  let lastEmit = 0;
  const emit = (patch: Partial<TransferProgress>, force = false): void => {
    state = { ...state, ...patch };
    const now = Date.now();
    if (force || now - lastEmit >= PROGRESS_INTERVAL_MS) {
      lastEmit = now;
      context.onProgress(state);
    }
  };

  /** Copies / moves / uploads / downloads `source` to `to`. */
  const produce = (source: string, to: string, options: CopyOptions): Promise<void> => {
    if (renames) return host.fs.rename(source, to, options);
    if (request.kind === 'import') return host.fs.importLocal(source, to, options);
    if (request.kind === 'export') return host.fs.exportLocal(source, to, options);
    return host.fs.copy(source, to, options);
  };
  /** Undoes `produce` into a temporary name (best effort; the source of a copy is untouched). */
  const rollback = async (source: string, temp: string): Promise<void> => {
    if (renames) await host.fs.rename(temp, source).catch(() => undefined);
    else await targetFs.remove(temp, { recursive: true }).catch(() => undefined);
  };

  const ids = new Identities(targetFs);
  let targetDirId: EntryId | null = null;
  if (request.kind !== 'duplicate') {
    const target = await targetFs.stat(request.targetDir).catch((error: unknown) => {
      throw error instanceof HostError ? error : new HostError('io', String(error));
    });
    if (target.type !== 'directory')
      throw new HostError('not-a-directory', `not a folder: ${request.targetDir}`);
    if (sameHost) targetDirId = await ids.folder(request.targetDir);
  }

  if (copying) {
    let total = 0;
    for (const source of sources) {
      try {
        total += await treeSize(sourceFs, source, signal);
      } catch {
        // Unreadable parts are reported by the copy itself.
      }
    }
    emit({ totalBytes: total }, true);
  }

  let applyToAll: ConflictChoice | null = null;
  let stopped = false;
  for (const [index, source] of sources.entries()) {
    if (signal.aborted || stopped) {
      results.push({ source, target: null, status: 'cancelled' });
      continue;
    }
    const name = basename(source);
    const dir = request.kind === 'duplicate' ? dirname(source) : request.targetDir;
    emit({ current: name });
    try {
      const sourceStat = await sourceFs.lstat(source);
      const isDirectory = sourceStat.type === 'directory';
      // Same host: where the source is, by identity (links, case and normalisation resolved).
      let sourceId: EntryId | null = null;
      let sourceParentId: EntryId | null = null;
      if (targetDirId !== null) {
        sourceId = await ids.entry(source, sourceStat);
        sourceParentId = await ids.folder(dirname(source));
        if (!copying && (await ids.same(sourceParentId, targetDirId))) {
          results.push({ source, target: source, status: 'skipped' });
          continue;
        }
        if (isDirectory && (await ids.within(targetDirId, sourceId))) {
          results.push(intoItself(source));
          continue;
        }
      }
      let target = join(dir, name);
      let conflict = false;
      if (request.kind === 'duplicate') {
        target = await freeCopyName(targetFs, dir, name, isDirectory);
      } else {
        const existing = await lstatOrNull(targetFs, target);
        conflict = existing !== null;
        if (existing !== null && sourceId !== null && sourceParentId !== null) {
          const targetId = await ids.entry(target, existing);
          if (await ids.same(targetId, sourceId)) {
            // The destination is the source itself (reached through another spelling or a link).
            if (!copying) {
              results.push({ source, target: source, status: 'skipped' });
              continue;
            }
            target = await freeCopyName(targetFs, dir, name, isDirectory);
            conflict = false;
          } else if (
            existing.type === 'directory' &&
            (await ids.within(sourceParentId, targetId))
          ) {
            results.push(containsSource(source, target));
            continue;
          }
        }
      }
      let replace = false;
      if (conflict) {
        const answer: { choice: ConflictChoice; all: boolean } =
          applyToAll !== null
            ? { choice: applyToAll, all: true }
            : await context.ask({
                name,
                folder: basename(dir),
                isDirectory,
                permanent: !targetTrash,
                more: index < sources.length - 1,
              });
        if (answer.all) applyToAll = answer.choice;
        if (answer.choice === 'stop') {
          stopped = true;
          results.push({ source, target: null, status: 'cancelled' });
          continue;
        }
        if (answer.choice === 'skip') {
          results.push({ source, target, status: 'skipped' });
          continue;
        }
        if (answer.choice === 'keepBoth')
          target = await freeCopyName(targetFs, dir, name, isDirectory);
        else replace = true;
      }
      // Copy progress is cumulative per item; the job's bytes are those of earlier items plus it.
      const before = state.doneBytes;
      const options: CopyOptions = {
        signal,
        onProgress: (copied: CopyProgress) => {
          emit({ doneBytes: before + copied.bytes });
        },
      };
      if (!replace) {
        await produce(source, target, options);
        results.push({ source, target, status: 'done' });
      } else if (targetTrash) {
        const trashedTo = await replaceViaTrash(
          targetFs,
          target,
          (temp) => produce(source, temp, options),
          (temp) => rollback(source, temp),
        );
        if (trashedTo !== null) context.onReplaced?.(target, trashedTo);
        results.push({
          source,
          target,
          status: 'done',
          replaced: true,
          ...(trashedTo !== null ? { restorable: true } : {}),
        });
      } else {
        // No Trash: the engine swaps the complete new item in and deletes the old one after.
        await produce(source, target, { ...options, overwrite: true });
        results.push({ source, target, status: 'done', replaced: true });
      }
    } catch (error) {
      const failure = itemError(error);
      results.push({
        source,
        target: null,
        status: failure.code === 'aborted' ? 'cancelled' : 'failed',
        error: failure,
      });
    } finally {
      emit({ doneItems: Math.min(state.totalItems, index + 1) });
    }
  }
  emit({}, true);
  return { items: results, cancelled: signal.aborted || stopped };
}
