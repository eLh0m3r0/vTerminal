/**
 * One search session per search item, outside React (results survive switching items and
 * tabs). A new run cancels the previous one in main; late events of an old run are ignored.
 */
import type { SearchFileResult, SearchQuery, SearchSummary } from '@shared/ipc/services/search';
import { bridge, call } from '../../ipc';
import { newId } from '../../store/workspace';
import { userMessage } from '../../workbench/errors';

export interface SearchSnapshot {
  readonly status: 'idle' | 'searching' | 'done' | 'cancelled';
  readonly files: readonly SearchFileResult[];
  readonly summary: SearchSummary | null;
  /** Error starting the search (IPC); problems of a run are in `summary.problem`. */
  readonly error: string | null;
  readonly collapsed: ReadonlySet<string>;
  /** The query of the shown results (null: nothing searched yet). */
  readonly query: SearchQuery | null;
}

const EMPTY: SearchSnapshot = {
  status: 'idle',
  files: [],
  summary: null,
  error: null,
  collapsed: new Set(),
  query: null,
};

const byRun = new Map<string, SearchSession>();

export class SearchSession {
  private snapshot: SearchSnapshot = EMPTY;
  private readonly listeners = new Set<() => void>();
  private runId: string | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SearchSnapshot => this.snapshot;

  private set(patch: Partial<SearchSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  run(workspaceId: string, root: string, query: SearchQuery): void {
    this.stop(false);
    const runId = newId();
    this.runId = runId;
    byRun.set(runId, this);
    this.set({
      status: 'searching',
      files: [],
      summary: null,
      error: null,
      collapsed: new Set(),
      query,
    });
    call(bridge.search.start(runId, workspaceId, root, query)).catch((error: unknown) => {
      if (this.runId !== runId) return;
      byRun.delete(runId);
      this.runId = null;
      this.set({ status: 'done', error: userMessage(error) });
    });
  }

  /** Cancels a running search (`visible`: say so in the status line). */
  stop(visible = true): void {
    const runId = this.runId;
    if (runId === null) return;
    bridge.search.cancel(runId);
    byRun.delete(runId);
    this.runId = null;
    if (visible) this.set({ status: 'cancelled' });
  }

  clear(): void {
    this.stop(false);
    this.set(EMPTY);
  }

  toggle(path: string, collapsed?: boolean): void {
    const next = new Set(this.snapshot.collapsed);
    const collapse = collapsed ?? !next.has(path);
    if (collapse) next.add(path);
    else next.delete(path);
    this.set({ collapsed: next });
  }

  setAllCollapsed(collapsed: boolean): void {
    this.set({
      collapsed: collapsed ? new Set(this.snapshot.files.map((f) => f.path)) : new Set(),
    });
  }

  received(runId: string, files: SearchFileResult[]): void {
    if (runId !== this.runId) return;
    this.set({ files: [...this.snapshot.files, ...files] });
  }

  finished(runId: string, summary: SearchSummary): void {
    if (runId !== this.runId) return;
    byRun.delete(runId);
    this.runId = null;
    this.set({ status: 'done', summary });
  }

  dispose(): void {
    this.stop(false);
    this.listeners.clear();
  }
}

const sessions = new Map<string, SearchSession>();

export function searchSession(itemId: string): SearchSession {
  let session = sessions.get(itemId);
  if (!session) {
    session = new SearchSession();
    sessions.set(itemId, session);
  }
  return session;
}

export function disposeSearchSession(itemId: string): void {
  sessions.get(itemId)?.dispose();
  sessions.delete(itemId);
}

let installed = false;

/** Routes main's result events to the sessions (once). */
export function installSearchEvents(): void {
  if (installed) return;
  installed = true;
  bridge.search.on('results', (runId, files) => {
    byRun.get(runId)?.received(runId, files);
  });
  bridge.search.on('done', (runId, summary) => {
    byRun.get(runId)?.finished(runId, summary);
  });
}
