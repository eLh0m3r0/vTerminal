/**
 * Usage of Claude Code and Codex from their local logs (Settings › Agents › Usage). A fixed,
 * read-only, main-only reader of two folders — `$CLAUDE_CONFIG_DIR/projects` (default
 * `~/.claude/projects`) and `$CODEX_HOME/sessions` (default `~/.codex/sessions`) — that never goes
 * through PathAccess, never makes a network request and only keeps numbers and timestamps.
 *
 * Nothing runs until the renderer says the status item is visible ({@link setVisible}). Then it
 * reads files changed in the last 8 days (only appended bytes after the first read, the first
 * read capped per file), watches both folders (FSEvents) while visible, refreshes at most every
 * `debounceMs`, and re-summarizes at the next time boundary (block end, window reset, midnight).
 */
import { existsSync, mkdirSync, watch, type FSWatcher } from 'node:fs';
import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import {
  summarizeClaude,
  summarizeCodex,
  unavailableClaude,
  unavailableCodex,
} from '@shared/usage/aggregate';
import { parseClaudeLine, type ClaudeEntry, type ClaudeLimitRecord } from '@shared/usage/claude';
import {
  LIMITS_MAX_AGE_MS,
  limitsAt,
  mergeClaudeLimits,
  type ClaudeLimits,
} from '@shared/usage/limits';
import { parseCodexLine, type CodexEvent } from '@shared/usage/codex';
import {
  DAY_MS,
  LOOKBACK_MS,
  startOfDay,
  type ClaudeUsage,
  type CodexUsage,
  type UsageStatus,
  type UsageSummary,
} from '@shared/usage/types';
import type { Logger } from '../../log';
import { readNewLines, type FileCursor } from './tail';

export interface UsageSettings {
  readonly enabled: boolean;
  readonly claude: boolean;
  readonly codex: boolean;
}

export interface UsageServiceOptions {
  readonly claudeDir: string;
  readonly codexDir: string;
  /** The file the opt-in status line hook writes (`<VTERM_HOME>/usage/claude-limits.json`). */
  readonly limitsFile?: string;
  readonly settings: () => UsageSettings;
  readonly emit: (summary: UsageSummary) => void;
  readonly logger: Logger;
  readonly now?: () => number;
  /** Minimum time between two refreshes caused by file changes. */
  readonly debounceMs?: number;
  readonly maxInitialBytes?: number;
}

/** The folders to read, from the environment (as the CLIs themselves resolve them). */
export function usageFolders(
  env: NodeJS.ProcessEnv,
  home = homedir(),
): {
  claudeDir: string;
  codexDir: string;
  claudeConfigDir: string;
} {
  const configured = (value: string | undefined, fallback: string): string =>
    value && isAbsolute(value) ? value : fallback;
  const claudeConfigDir = configured(env.CLAUDE_CONFIG_DIR, join(home, '.claude'));
  return {
    claudeConfigDir,
    claudeDir: join(claudeConfigDir, 'projects'),
    codexDir: join(configured(env.CODEX_HOME, join(home, '.codex')), 'sessions'),
  };
}

const CLAUDE_NEEDLES = ['"usage"', '"quotaLimits"', '"rate_limit_info"'].map((s) => Buffer.from(s));
const CODEX_NEEDLE = Buffer.from('"token_count"');
const MAX_LINE_BYTES = 8 << 20;
const MAX_DEPTH = 6;
/** Re-summarize at least this often while visible, even without a boundary (relative ages). */
const MAX_BOUNDARY_MS = 6 * 60 * 60 * 1000;

interface ClaudeFile {
  cursor: FileCursor | null;
  mtimeMs: number;
  size: number;
  entries: Map<string, ClaudeEntry>;
  loose: ClaudeEntry[];
  limits: ClaudeLimitRecord[];
  invalid: number;
}

interface CodexFile {
  cursor: FileCursor | null;
  mtimeMs: number;
  size: number;
  events: CodexEvent[];
  invalid: number;
}

type FolderState = 'missing' | 'unreadable' | 'ok';

/** `.jsonl` files under `root` modified since `since` (symlinks are not followed). */
async function recentFiles(
  root: string,
  since: number,
  accept: (name: string) => boolean,
): Promise<{ state: FolderState; files: Map<string, { mtimeMs: number; size: number }> }> {
  const files = new Map<string, { mtimeMs: number; size: number }>();
  try {
    const info = await stat(root);
    if (!info.isDirectory()) return { state: 'missing', files };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { state: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable', files };
  }
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(path, depth + 1);
      } else if (entry.isFile() && accept(entry.name)) {
        try {
          const info = await stat(path);
          if (info.mtimeMs >= since) files.set(path, { mtimeMs: info.mtimeMs, size: info.size });
        } catch {
          // Vanished meanwhile.
        }
      }
    }
  };
  await walk(root, 0);
  return { state: 'ok', files };
}

function nearestParent(dir: string): string {
  let parent = dirname(dir);
  while (parent !== dirname(parent) && !existsSync(parent)) parent = dirname(parent);
  return parent;
}

const hasAny = (line: Buffer, needles: readonly Buffer[]): boolean =>
  needles.some((needle) => line.includes(needle));

const LIMITS_DIR = 'claude-limits';
/** The hook's per-session file names: a sanitised id, never starting with a dot, max 80 chars. */
const SESSION_FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}\.json$/;
const MAX_LIMIT_FILES = 300;
const MAX_LIMIT_BYTES = 16 * 1024;
const LIMITS_PRUNE_MS = 8 * DAY_MS;

export class UsageService {
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly maxInitialBytes: number;
  private readonly claudeFiles = new Map<string, ClaudeFile>();
  private readonly codexFiles = new Map<string, CodexFile>();
  /** Per source file (legacy single file and `claude-limits/*.json`): text and signature. */
  private limits = new Map<string, { text: string; sig: string }>();
  private claudeFolder: FolderState | null = null;
  private codexFolder: FolderState | null = null;
  private visible = false;
  private watchers: FSWatcher[] = [];
  private changeTimer: NodeJS.Timeout | null = null;
  private boundaryTimer: NodeJS.Timeout | null = null;
  private loop: Promise<void> | null = null;
  private again = false;
  private lastRefresh = 0;
  private current: UsageSummary | null = null;
  private scans = 0;
  /** Counts hides: a scan that was running when the item got hidden must not keep its work. */
  private hiddenEpoch = 0;

  constructor(private readonly options: UsageServiceOptions) {
    this.now = options.now ?? Date.now;
    this.debounceMs = Math.max(0, options.debounceMs ?? 3000);
    this.maxInitialBytes = options.maxInitialBytes ?? 48 << 20;
  }

  /** The last summary (null before the first read). */
  summary(): UsageSummary | null {
    return this.current;
  }

  /** The renderer shows (true) or hides (false) the usage indicator. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (visible) {
      this.startWatching();
      void this.refresh();
    } else {
      this.hiddenEpoch += 1;
      this.again = false;
      this.stopWatching();
      this.clearParsed();
    }
  }

  private clearParsed(): void {
    this.claudeFiles.clear();
    this.codexFiles.clear();
    this.claudeFolder = null;
    this.codexFolder = null;
    this.limits.clear();
    this.current = null;
  }

  /** Settings › Agents › Usage changed. */
  settingsChanged(): void {
    if (!this.visible) return;
    this.stopWatching();
    this.startWatching();
    void this.refresh();
  }

  dispose(): void {
    this.visible = false;
    this.hiddenEpoch += 1;
    this.stopWatching();
    this.clearParsed();
  }

  /** Reads what changed and emits the new summary (also used by tests). */
  refresh(): Promise<UsageSummary> {
    if (this.loop) {
      // A read is running: read once more after it (files changed meanwhile).
      this.again = true;
    } else {
      this.loop = (async () => {
        const rerun = (): boolean => this.again;
        do {
          this.again = false;
          await this.scan();
        } while (rerun());
      })().finally(() => {
        this.loop = null;
      });
    }
    return this.loop.then(() => (this.visible ? this.current : null) ?? this.summarize());
  }

  private async scan(): Promise<void> {
    const settings = this.options.settings();
    const started = performance.now();
    const epoch = this.hiddenEpoch;
    let bytes = 0;
    try {
      if (settings.enabled && settings.claude) {
        bytes += await this.scanLimits();
        bytes += await this.scanClaude();
      }
      if (settings.enabled && settings.codex) bytes += await this.scanCodex();
    } catch (error) {
      this.options.logger.warn('usage scan failed', { message: (error as Error).message });
    }
    if (epoch !== this.hiddenEpoch) {
      // Hidden while reading: nothing to publish, nothing to keep.
      if (!this.visible) this.clearParsed();
      return;
    }
    this.lastRefresh = this.now();
    this.scans += 1;
    if (this.scans === 1 || bytes > 1 << 20) {
      // Sizes and timings only — never anything read from the files.
      this.options.logger.info('usage scan', {
        claudeFiles: this.claudeFiles.size,
        codexFiles: this.codexFiles.size,
        mb: Math.round((bytes / (1 << 20)) * 10) / 10,
        ms: Math.round(performance.now() - started),
      });
    }
    if (this.visible) this.publish();
  }

  /**
   * The small files the status line hook writes: one per Claude Code session in
   * `claude-limits/` plus the legacy single `claude-limits.json`. Bounded in size and count;
   * session files untouched for 8 days are pruned; a file is re-read only when it changed.
   */
  private async scanLimits(): Promise<number> {
    const legacy = this.options.limitsFile;
    if (!legacy) return 0;
    const dir = join(dirname(legacy), LIMITS_DIR);
    const now = this.now();
    const sources: { path: string; session: boolean }[] = [{ path: legacy, session: false }];
    try {
      const names = (await readdir(dir)).filter((name) => SESSION_FILE.test(name)).sort();
      for (const name of names.slice(0, MAX_LIMIT_FILES))
        sources.push({ path: join(dir, name), session: true });
    } catch {
      // No folder yet.
    }
    const seen = new Set<string>();
    let bytes = 0;
    for (const { path, session } of sources) {
      try {
        const info = await stat(path);
        if (!info.isFile() || info.size > MAX_LIMIT_BYTES) continue;
        if (session && now - info.mtimeMs > LIMITS_PRUNE_MS) {
          await rm(path, { force: true });
          continue;
        }
        const sig = `${info.mtimeMs}:${info.size}`;
        if (this.limits.get(path)?.sig !== sig) {
          this.limits.set(path, { text: await readFile(path, 'utf8'), sig });
          bytes += info.size;
        }
        seen.add(path);
      } catch {
        // Gone or unreadable: not a source.
      }
    }
    for (const path of [...this.limits.keys()]) if (!seen.has(path)) this.limits.delete(path);
    return bytes;
  }

  private claudeLimits(now: number): ClaudeLimits | null {
    return limitsAt(
      mergeClaudeLimits(
        [...this.limits.values()].map((entry) => entry.text),
        now,
      ),
      now,
    );
  }

  private async scanClaude(): Promise<number> {
    const since = this.now() - LOOKBACK_MS;
    const listing = await recentFiles(this.options.claudeDir, since, (name) =>
      name.endsWith('.jsonl'),
    );
    this.claudeFolder = listing.state;
    for (const path of this.claudeFiles.keys())
      if (!listing.files.has(path)) this.claudeFiles.delete(path);
    let bytes = 0;
    const queue = [...listing.files];
    const retried = new Set<string>();
    for (let index = 0; index < queue.length; index += 1) {
      const queued = queue[index];
      if (!queued) break;
      const [path, info] = queued;
      let file = this.claudeFiles.get(path);
      if (file && file.mtimeMs === info.mtimeMs && file.size === info.size) continue;
      if (!file) {
        file = {
          cursor: null,
          mtimeMs: 0,
          size: 0,
          entries: new Map(),
          loose: [],
          limits: [],
          invalid: 0,
        };
        this.claudeFiles.set(path, file);
      }
      const target = file;
      try {
        const result = await readNewLines(
          path,
          target.cursor,
          { maxInitialBytes: this.maxInitialBytes, maxLineBytes: MAX_LINE_BYTES },
          (line) => {
            if (!hasAny(line, CLAUDE_NEEDLES)) return;
            const parsed = parseClaudeLine(line.toString('utf8'));
            if (parsed === null) return;
            if (parsed === 'invalid') target.invalid += 1;
            else if (parsed.kind === 'limit') target.limits.push(parsed);
            else if (parsed.key === null) target.loose.push(parsed);
            else target.entries.set(parsed.key, parsed);
          },
        );
        if (result.reset) {
          // Replaced or truncated: start over with this file, once, right now.
          this.claudeFiles.delete(path);
          if (!retried.has(path)) {
            retried.add(path);
            queue.push([path, info]);
          }
          continue;
        }
        target.cursor = result.cursor;
        target.mtimeMs = info.mtimeMs;
        target.size = info.size;
        bytes += result.bytesRead;
      } catch {
        this.claudeFiles.delete(path);
      }
    }
    return bytes;
  }

  private async scanCodex(): Promise<number> {
    const since = this.now() - LOOKBACK_MS;
    const listing = await recentFiles(
      this.options.codexDir,
      since,
      (name) => name.startsWith('rollout-') && name.endsWith('.jsonl'),
    );
    this.codexFolder = listing.state;
    for (const path of this.codexFiles.keys())
      if (!listing.files.has(path)) this.codexFiles.delete(path);
    let bytes = 0;
    const queue = [...listing.files];
    const retried = new Set<string>();
    for (let index = 0; index < queue.length; index += 1) {
      const queued = queue[index];
      if (!queued) break;
      const [path, info] = queued;
      let file = this.codexFiles.get(path);
      if (file && file.mtimeMs === info.mtimeMs && file.size === info.size) continue;
      if (!file) {
        file = { cursor: null, mtimeMs: 0, size: 0, events: [], invalid: 0 };
        this.codexFiles.set(path, file);
      }
      const target = file;
      try {
        const result = await readNewLines(
          path,
          target.cursor,
          { maxInitialBytes: this.maxInitialBytes, maxLineBytes: MAX_LINE_BYTES },
          (line) => {
            if (!line.includes(CODEX_NEEDLE)) return;
            const parsed = parseCodexLine(line.toString('utf8'));
            if (parsed === null) return;
            if (parsed === 'invalid') target.invalid += 1;
            else target.events.push(parsed);
          },
        );
        if (result.reset) {
          this.codexFiles.delete(path);
          if (!retried.has(path)) {
            retried.add(path);
            queue.push([path, info]);
          }
          continue;
        }
        target.cursor = result.cursor;
        target.mtimeMs = info.mtimeMs;
        target.size = info.size;
        bytes += result.bytesRead;
      } catch {
        this.codexFiles.delete(path);
      }
    }
    return bytes;
  }

  private claudeUsage(settings: UsageSettings, now: number): ClaudeUsage {
    if (!settings.enabled || !settings.claude) return unavailableClaude('off');
    const folder = this.claudeFolder;
    const rate = this.claudeLimits(now);
    if (folder === null) return unavailableClaude('loading', rate);
    if (folder === 'missing')
      // Limits from the hook are real even before any log exists.
      return rate
        ? summarizeClaude(
            { entries: [], limits: [], invalid: 0, partial: false, rateLimits: rate },
            now,
          )
        : unavailableClaude('missing');
    if (folder === 'unreadable') return unavailableClaude('unavailable', rate);
    const since = now - LOOKBACK_MS;
    const entries: ClaudeEntry[] = [];
    const limits: ClaudeLimitRecord[] = [];
    let invalid = 0;
    let partial = false;
    for (const file of this.claudeFiles.values()) {
      for (const entry of file.entries.values()) if (entry.at >= since) entries.push(entry);
      for (const entry of file.loose) if (entry.at >= since) entries.push(entry);
      limits.push(...file.limits);
      invalid += file.invalid;
      partial ||= file.cursor?.partial ?? false;
    }
    return summarizeClaude(
      { entries, limits, invalid, partial, rateLimits: this.claudeLimits(now) },
      now,
    );
  }

  private codexUsage(settings: UsageSettings, now: number): CodexUsage {
    if (!settings.enabled || !settings.codex) return unavailableCodex('off');
    const folder = this.codexFolder;
    if (folder === null) return unavailableCodex('loading');
    if (folder === 'missing') return unavailableCodex('missing');
    if (folder === 'unreadable') return unavailableCodex('unavailable');
    const files = [...this.codexFiles.values()];
    const sessions = files.map((file) => file.events);
    const headMissing = files.map((file) => file.cursor?.partial ?? false);
    const invalid = files.reduce((sum, file) => sum + file.invalid, 0);
    return summarizeCodex({ sessions, headMissing, invalid }, now);
  }

  private summarize(): UsageSummary {
    const settings = this.options.settings();
    const now = this.now();
    return {
      generatedAt: now,
      claude: this.claudeUsage(settings, now),
      codex: this.codexUsage(settings, now),
    };
  }

  private publish(): void {
    this.current = this.summarize();
    this.options.emit(this.current);
    this.scheduleBoundary(this.current);
  }

  /** One timer for the next moment the summary changes without any file changing. */
  private scheduleBoundary(summary: UsageSummary): void {
    if (this.boundaryTimer) clearTimeout(this.boundaryTimer);
    this.boundaryTimer = null;
    if (!this.visible) return;
    const now = this.now();
    const candidates = [
      summary.claude.block?.end,
      summary.claude.limit?.resetsAt,
      summary.codex.primary && !summary.codex.primary.reset
        ? summary.codex.primary.resetsAt
        : undefined,
      summary.codex.secondary && !summary.codex.secondary.reset
        ? summary.codex.secondary.resetsAt
        : undefined,
      ...(summary.claude.limits
        ? [
            summary.claude.limits.asOf + LIMITS_MAX_AGE_MS,
            ...summary.claude.limits.windows.map((w) => w.resetsAt ?? 0),
          ]
        : []),
      startOfDay(now) + DAY_MS + 1000,
    ].filter((time): time is number => time !== undefined && time > now);
    const delay = Math.min(MAX_BOUNDARY_MS, ...candidates.map((time) => time - now + 250));
    this.boundaryTimer = setTimeout(() => {
      this.boundaryTimer = null;
      if (this.visible) this.publish();
    }, delay);
    this.boundaryTimer.unref();
  }

  private onChange = (): void => {
    if (!this.visible || this.changeTimer) return;
    // Throttled, not debounced: a running agent writes constantly and must not starve it.
    const wait = Math.max(this.debounceMs, this.lastRefresh + this.debounceMs - this.now());
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      if (this.visible) void this.refresh();
    }, wait);
  };

  private limitsDir(): string | null {
    return this.options.limitsFile ? dirname(this.options.limitsFile) : null;
  }

  private startWatching(): void {
    const settings = this.options.settings();
    if (!settings.enabled) return;
    const dirs = [
      settings.claude ? this.options.claudeDir : null,
      settings.codex ? this.options.codexDir : null,
      settings.claude && this.options.limitsFile ? dirname(this.options.limitsFile) : null,
    ];
    for (const dir of dirs) {
      if (dir === null) continue;
      // Our own folder: create it so that the watcher never falls back to watching the whole
      // app data folder (which changes constantly).
      if (dir === this.limitsDir())
        try {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
        } catch {
          // Watched through its parent then.
        }
      this.watchFolder(dir);
    }
  }

  private addWatcher(watcher: FSWatcher): void {
    watcher.on('error', () => {
      watcher.close();
    });
    this.watchers.push(watcher);
  }

  private dropWatcher(watcher: FSWatcher): void {
    watcher.close();
    this.watchers = this.watchers.filter((other) => other !== watcher);
  }

  /**
   * Watches `dir`; while it does not exist yet (a first-time Claude Code / Codex user), watches
   * its nearest existing parent for the folder's creation and moves in once it appears.
   */
  private watchFolder(dir: string): void {
    try {
      this.addWatcher(watch(dir, { recursive: true, persistent: false }, this.onChange));
      return;
    } catch {
      // Missing: look at the nearest parent that exists.
    }
    const parent = nearestParent(dir);
    try {
      const watcher = watch(parent, { persistent: false }, () => {
        if (!this.visible || (!existsSync(dir) && nearestParent(dir) === parent)) return;
        this.dropWatcher(watcher);
        this.watchFolder(dir);
        this.onChange();
      });
      this.addWatcher(watcher);
    } catch {
      // Nothing to watch: looked for again the next time the item shows.
    }
  }

  private stopWatching(): void {
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    if (this.changeTimer) clearTimeout(this.changeTimer);
    if (this.boundaryTimer) clearTimeout(this.boundaryTimer);
    this.changeTimer = null;
    this.boundaryTimer = null;
  }

  /** For tests: whether folders are being watched. */
  get watching(): number {
    return this.watchers.length;
  }
}

export type { UsageStatus };
