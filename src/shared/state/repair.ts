/**
 * Lenient validation of state.json and of the UI state the renderer saves. One out-of-range value
 * must never discard the whole layout (and with it every running session's place in it), so each
 * problem the schema reports is repaired where it occurs, as locally as possible:
 *
 *   - too long strings are truncated, out-of-range numbers clamped, too long lists shortened;
 *   - unknown properties are dropped;
 *   - an invalid optional field is removed, an invalid required scalar gets its default;
 *   - anything else removes the smallest unit that contains it: a pane item, a layout node, a
 *     tab, a workspace or a list entry.
 *
 * The schema (`appStateSchema`) stays the single source of truth for what is valid: repairs are
 * driven by the issues it reports, and the result is always re-validated.
 */
import * as v from '../schema';
import type { AppState } from './schema';

export interface StateRepair {
  /** What was changed, e.g. `workspaces[0].name` or a removed `workspaces[0].tabs[3]`. */
  readonly path: string;
  /** The issue that caused it, with its own path. */
  readonly problem: string;
  readonly fix: 'truncated' | 'clamped' | 'reset' | 'removed' | 'normalised';
}

type Segment = string | number;
type Json = Record<string, unknown>;

/** Lists whose entries can be dropped one by one. */
const REMOVABLE_LISTS = new Set([
  'workspaces',
  'tabs',
  'items',
  'children',
  'recentFiles',
  'paletteRecent',
]);
/** Optional fields that are simply removed when invalid. */
const OPTIONAL_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
  root: new Set(['explorer', 'paletteRecent']),
  workspace: new Set(['icon', 'sshTmux', 'recentFiles']),
  tab: new Set(['title', 'zoomedPaneId']),
};
/** Each round repairs every issue reported; nested problems may need a few rounds. */
const MAX_ROUNDS = 8;

/** Splits an issue path (`workspaces[0].tabs[1].title`) into keys and list indices. */
function parsePath(path: string): { readonly segments: Segment[]; readonly exact: boolean } {
  if (path === '(root)') return { segments: [], exact: true };
  const segments: Segment[] = [];
  for (const match of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
    segments.push(match[1] ?? Number(match[2]));
  }
  // Keys that contain '.' or brackets are split wrongly; only exact paths get in-place fixes.
  return { segments, exact: formatPath(segments) === path };
}

/** The inverse of parsePath, spelled like the schema module spells issue paths. */
function formatPath(segments: readonly Segment[]): string {
  return segments.reduce<string>(
    (path, key) => (typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key),
    '',
  );
}

function container(root: Json, segments: readonly Segment[]): unknown {
  let current: unknown = root;
  for (const segment of segments) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string | number, unknown>)[segment];
  }
  return current;
}

/** What kind of object `segments` (a path to an object) addresses in the state tree. */
function contextOf(segments: readonly Segment[]): 'root' | 'workspace' | 'tab' | 'other' {
  if (segments.length === 0) return 'root';
  if (segments.length === 2 && segments[0] === 'workspaces') return 'workspace';
  if (segments.length === 4 && segments[0] === 'workspaces' && segments[2] === 'tabs') return 'tab';
  return 'other';
}

/** Shortens `text` to at most `max` UTF-16 units without splitting a surrogate pair. */
export function clipText(text: string, max: number): string {
  let cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

function basenameOf(path: unknown): string {
  if (typeof path !== 'string') return '';
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

class Repairer {
  readonly repairs: StateRepair[] = [];

  constructor(
    private readonly doc: Json,
    private readonly defaults: Json,
  ) {}

  /**
   * Applies one fix for `issue` and returns the path of what was changed (everything under it
   * is now new or gone), or null when nothing could be repaired.
   */
  fix(issue: v.Issue): string | null {
    const { segments, exact } = parsePath(issue.path);
    if (segments.length === 0) return null;
    if (exact && this.fixInPlace(segments, issue)) return issue.path;
    return this.fixEnclosing(segments, issue);
  }

  /** Truncation, clamping and dropping unknown properties: the value itself is repaired. */
  private fixInPlace(segments: readonly Segment[], issue: v.Issue): boolean {
    const parent = container(this.doc, segments.slice(0, -1));
    if (typeof parent !== 'object' || parent === null) return false;
    const holder = parent as Record<string | number, unknown>;
    const key = segments[segments.length - 1] as Segment;
    const value = holder[key];
    const { message } = issue;
    let match = /^must be at most (\d+) characters$/.exec(message);
    if (match && typeof value === 'string') {
      holder[key] = clipText(value, Number(match[1]));
      return this.note(issue, 'truncated');
    }
    match = /^must have at most (\d+) items$/.exec(message);
    if (match && Array.isArray(value)) {
      value.length = Number(match[1]);
      return this.note(issue, 'truncated');
    }
    match = /^must be (<=|>=) (\S+)$/.exec(message);
    if (match && typeof value === 'number') {
      const limit = Number(match[2]);
      holder[key] = match[1] === '<=' ? Math.min(value, limit) : Math.max(value, limit);
      return this.note(issue, 'clamped');
    }
    if (message === 'expected an integer' && typeof value === 'number') {
      holder[key] = Math.round(value);
      return this.note(issue, 'clamped');
    }
    if (message === 'unknown property' && typeof key === 'string' && !Array.isArray(parent)) {
      Reflect.deleteProperty(holder, key);
      return this.note(issue, 'removed');
    }
    return false;
  }

  /**
   * Walks from the problem outwards and repairs the first thing that can be repaired on its
   * own: an entry of a removable list is dropped, an optional field removed, a required field
   * with a sensible default reset.
   */
  private fixEnclosing(segments: readonly Segment[], issue: v.Issue): string | null {
    for (let depth = segments.length; depth >= 1; depth -= 1) {
      const key = segments[depth - 1] as Segment;
      const ownerPath = segments.slice(0, depth - 1);
      const owner = container(this.doc, ownerPath);
      if (typeof owner !== 'object' || owner === null) return null;
      const at = formatPath(segments.slice(0, depth));
      if (typeof key === 'number') {
        const list = ownerPath[ownerPath.length - 1];
        if (typeof list === 'string' && REMOVABLE_LISTS.has(list) && Array.isArray(owner)) {
          if (key >= owner.length) return null;
          owner.splice(key, 1);
          this.note(issue, 'removed', at);
          return at;
        }
        continue;
      }
      if (Array.isArray(owner)) continue;
      const record = owner as Json;
      const context = contextOf(ownerPath);
      if (OPTIONAL_FIELDS[context]?.has(key) === true) {
        Reflect.deleteProperty(record, key);
        this.note(issue, 'removed', at);
        return at;
      }
      const fallback = this.defaultFor(context, key, record);
      if (fallback !== undefined) {
        record[key] = fallback;
        this.note(issue, 'reset', at);
        return at;
      }
    }
    return null;
  }

  private defaultFor(
    context: 'root' | 'workspace' | 'tab' | 'other',
    key: string,
    record: Json,
  ): unknown {
    switch (context) {
      case 'root':
        return key in this.defaults ? structuredClone(this.defaults[key]) : undefined;
      case 'workspace':
        if (key === 'name') return basenameOf(record.root) || 'Workspace';
        if (key === 'color') return 'blue';
        if (key === 'collapsed') return false;
        if (key === 'activeTabId') return null;
        if (key === 'tabs') return [];
        return undefined;
      case 'tab':
        // repairAppState points a dangling active pane at the tab's first pane.
        return key === 'activePaneId' ? '_' : undefined;
      case 'other':
        // Layout nodes: normalize() picks the first item and recomputes sizes.
        if (key === 'activeItemId') return '_';
        if (key === 'sizes') return [];
        if (key === 'direction') return 'row';
        return undefined;
    }
  }

  private note(issue: v.Issue, fix: StateRepair['fix'], at = issue.path): true {
    this.repairs.push({ path: at, problem: `${issue.path}: ${issue.message}`, fix });
    return true;
  }
}

const isWithin = (path: string, ancestor: string): boolean =>
  path === ancestor || path.startsWith(`${ancestor}.`) || path.startsWith(`${ancestor}[`);

/** Sorts issues so that removals of later list entries happen before earlier ones. */
function compareIssues(a: v.Issue, b: v.Issue): number {
  return b.path.localeCompare(a.path, 'en', { numeric: true });
}

/**
 * Validates `value` against `schema`, repairing it as described above. Null when the value is not
 * an object or cannot be repaired.
 */
export function repairDocument<T>(
  schema: v.Schema<T>,
  value: unknown,
  defaults: AppState,
): { readonly value: T; readonly repairs: readonly StateRepair[] } | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const doc = structuredClone(value) as Json;
  const repairer = new Repairer(doc, defaults);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const parsed = v.parse(schema, doc);
    if (parsed.ok) return { value: parsed.value, repairs: repairer.repairs };
    // Paths replaced or removed in this round: issues under them are stale (indices shifted).
    const touched: string[] = [];
    for (const issue of [...parsed.issues].sort(compareIssues)) {
      if (touched.some((path) => isWithin(issue.path, path))) continue;
      const at = repairer.fix(issue);
      if (at !== null) touched.push(at);
    }
    if (touched.length === 0) return null;
  }
  return null;
}
