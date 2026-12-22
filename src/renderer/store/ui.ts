import { create } from 'zustand';
import type { MessageKey, MessageParams } from '@shared/i18n';

export interface Toast {
  readonly id: string;
  readonly level: 'info' | 'warning' | 'error';
  /** Either a message key (localised at render time) or an already final text. */
  readonly key?: MessageKey;
  readonly params?: MessageParams;
  readonly text?: string;
  /** Secondary, technical detail (the raw error message) under the text. */
  readonly detail?: string;
  /** Optional button (e.g. "Undo"); clicking it runs `run` and dismisses the toast. */
  readonly action?: { readonly key: MessageKey; readonly run: () => void };
  /** How many notices of this kind were coalesced into this toast (shown from 2 on). */
  readonly count?: number;
  /** Stays until dismissed, like errors. */
  readonly sticky?: boolean;
}

/** Transient UI state (never persisted). */
interface UiState {
  readonly fullscreen: boolean;
  readonly toasts: readonly Toast[];
  /**
   * What is being renamed inline, and where: a tab is shown both in the tab bar ('tab') and in
   * the sidebar ('sidebar-tab'); only one rename field may exist at a time.
   */
  readonly renaming: { readonly kind: RenameSurface; readonly id: string } | null;
  /** Find bar state per terminal item id (absent = closed). */
  readonly finds: Readonly<Record<string, FindState>>;
  /** Pane ids per tab, most recently focused first (for "open in last non-terminal pane"). */
  readonly paneHistory: Readonly<Record<string, readonly string[]>>;
  /**
   * Item that should take keyboard focus once it is shown (a file opened *pinned* from the
   * explorer). Without it, items opened from the explorer leave the focus in the explorer.
   */
  readonly focusItem: string | null;
  /**
   * The Settings sheet (an app-level modal, independent of workspaces): closed, or open at a
   * section and optionally a setting. `request` changes with every deep link, so an open sheet
   * follows a new one.
   */
  readonly settings: false | SettingsRequest;
  /** A sidebar shown above the pane area because the window is too narrow for it. */
  readonly sidebarOverlay: 'left' | 'right' | null;
}

export const useUi = create<UiState>(() => ({
  fullscreen: false,
  toasts: [],
  renaming: null,
  finds: {},
  paneHistory: {},
  focusItem: null,
  settings: false,
  sidebarOverlay: null,
}));

export interface SettingsRequest {
  readonly section?: string;
  /** A setting to scroll to and highlight (e.g. `usage.claude`). */
  readonly key?: string;
  readonly request: number;
}

export function setSidebarOverlay(side: 'left' | 'right' | null): void {
  useUi.setState({ sidebarOverlay: side });
}

let settingsRequests = 0;

/** Opens the Settings sheet (or moves an open one) at `section` / `key`. */
export function showSettings(section?: string, key?: string): void {
  settingsRequests += 1;
  useUi.setState({
    settings: {
      ...(section !== undefined ? { section } : {}),
      ...(key !== undefined ? { key } : {}),
      request: settingsRequests,
    },
  });
}

export function closeSettings(): void {
  useUi.setState({ settings: false });
}

export function requestItemFocus(itemId: string): void {
  useUi.setState({ focusItem: itemId });
}

/** True (once) when `itemId` was asked to take the focus. */
export function takeItemFocus(itemId: string): boolean {
  if (useUi.getState().focusItem !== itemId) return false;
  useUi.setState({ focusItem: null });
  return true;
}

/** At most this many toasts are on screen; older ones give way (they are logged anyway). */
export const MAX_TOASTS = 2;

/** Same parameters (key order does not matter). */
function sameParams(a: MessageParams | undefined, b: MessageParams | undefined): boolean {
  const left = Object.entries(a ?? {});
  const right = b ?? {};
  return (
    left.length === Object.keys(right).length &&
    left.every(([name, value]) => Object.is(value, right[name]))
  );
}

/**
 * Notices that say exactly the same (message key and parameters, or text) coalesce into one
 * toast: "Could not save a.txt" and "Could not save b.txt" are two notices. A toast with an
 * action (Undo, Show) coalesces only with one of the same action, and then simply replaces it —
 * never with a count, as its action belongs to the newest occurrence only.
 */
function sameKind(a: Toast, b: Omit<Toast, 'id'>): boolean {
  if (a.level !== b.level || a.action?.key !== b.action?.key) return false;
  if (a.key !== undefined) return a.key === b.key && sameParams(a.params, b.params);
  return b.key === undefined && a.text === b.text;
}

/**
 * Shows a toast (UX review 2, U5): a notice of a kind already on screen replaces it (with a
 * count); at most MAX_TOASTS are visible. Every toast keeps its own action (review round 3,
 * N21): an Undo undoes exactly the operation its toast reports, whatever came after.
 */
export function pushToast(toast: Omit<Toast, 'id'> & { readonly id?: string }): void {
  useUi.setState((state) => {
    const same = state.toasts.find(
      (existing) =>
        existing.id === toast.id || (toast.id === undefined && sameKind(existing, toast)),
    );
    const count = same && !toast.action ? (same.count ?? 1) + 1 : 1;
    const full: Toast = {
      ...toast,
      id: toast.id ?? crypto.randomUUID(),
      ...(count > 1 && toast.id === undefined ? { count } : {}),
    };
    const others = state.toasts.filter((existing) => existing !== same && existing.id !== full.id);
    return { toasts: [...others, full].slice(-MAX_TOASTS) };
  });
}

export function dismissToast(id: string): void {
  useUi.setState((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }));
}

export type RenameSurface = 'tab' | 'sidebar-tab' | 'workspace';

export function startRename(kind: RenameSurface, id: string): void {
  useUi.setState({ renaming: { kind, id } });
}

export function stopRename(): void {
  useUi.setState({ renaming: null });
}

export interface FindState {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regex: boolean;
  /** Incremented to ask the find bar to (re)focus its input. */
  readonly focusRequest: number;
}

const EMPTY_FIND: FindState = {
  query: '',
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  focusRequest: 0,
};

/** Opens (or refocuses) the find bar of a terminal item. */
export function openFind(itemId: string): void {
  useUi.setState((state) => {
    const current = state.finds[itemId] ?? EMPTY_FIND;
    return {
      finds: { ...state.finds, [itemId]: { ...current, focusRequest: current.focusRequest + 1 } },
    };
  });
}

export function updateFind(itemId: string, patch: Partial<Omit<FindState, 'focusRequest'>>): void {
  useUi.setState((state) => {
    const current = state.finds[itemId];
    return current ? { finds: { ...state.finds, [itemId]: { ...current, ...patch } } } : state;
  });
}

export function closeFind(itemId: string): void {
  useUi.setState((state) => {
    const { [itemId]: _closed, ...rest } = state.finds;
    return { finds: rest };
  });
}

export function recordPaneFocus(tabId: string, paneId: string): void {
  const history = useUi.getState().paneHistory[tabId] ?? [];
  if (history[0] === paneId) return;
  useUi.setState((state) => ({
    paneHistory: {
      ...state.paneHistory,
      [tabId]: [paneId, ...history.filter((id) => id !== paneId)].slice(0, 32),
    },
  }));
}

export function setFullscreen(fullscreen: boolean): void {
  useUi.setState({ fullscreen });
}
