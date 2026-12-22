/**
 * One xterm.js instance bound to one daemon session. Lives outside React so a terminal survives
 * re-renders, moves between panes and tab switches without losing state; React only lends it a
 * host element.
 *
 * Data path: daemon → main → `sessions.data` event → write() → xterm parses → ack(bytes) → main →
 * daemon. Only parsed bytes are acknowledged, so a flood can never outrun the renderer.
 * Rendering: the WebGL addon is loaded only while visible and disposed when hidden or when the GPU
 * context is lost; the DOM renderer is the fallback.
 */
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type IDisposable, type IMarker, type ITerminalOptions } from '@xterm/xterm';
import type { SearchAddon } from '@xterm/addon-search';
import type { WebglAddon } from '@xterm/addon-webgl';
import type { OpenSessionArgs, OpenSessionResult } from '@shared/ipc/services/sessions';
import type { SessionRun } from '@shared/savedCommands/model';
import {
  markSeenLive,
  seenIds,
  type InputTarget,
  type ProcessIdentity,
  reaches,
} from './inputTarget';
import type { Settings } from '@shared/settings';
import { normalizePath } from '@shared/explorer/paths';
import { parseOsc133 } from '@shared/terminal/osc';
import { parseOsc52, sanitizePaste } from '@shared/terminal/paste';
import { replayInto } from '@shared/terminal/replay';
import type { Theme } from '@shared/themes';
import { t } from '../../i18n';
import { bridge, call } from '../../ipc';
import { logWarning, reportError } from '../../workbench/report';
import { markExited, markStarting, setAttachedSessionInfo } from '../../store/sessions';
import { xtermTheme } from '../../theme/applyTheme';
import { findPathCandidates, resolveCandidatePath } from './pathLinks';
import { multiCellClusters } from './clusters';
import { userMessage, errorDetail } from '../../workbench/errors';

export type TerminalPhase = 'attaching' | 'live' | 'failed';

export interface TerminalView {
  readonly phase: TerminalPhase;
  readonly error: string | null;
  /** Raw message behind `error` (secondary text). */
  readonly errorDetail: string | null;
  readonly exit: { readonly code: number | null; readonly signal: number | null } | null;
  readonly renderer: 'webgl' | 'dom';
  readonly origin: OpenSessionResult['origin'] | null;
  readonly find: { readonly index: number; readonly count: number } | null;
  /** Characters typed for a process that is gone and therefore not sent (shown as a note). */
  readonly droppedInput: number | null;
}

/** Characters (code points) in typed text, for the note. */
const characters = (text: string): number => [...text].length;

export interface FindOptions {
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regex: boolean;
}

export interface TerminalHooks {
  /** ⌘-click on a path printed in the terminal (the editor track opens it). */
  readonly openPath: (path: string, line: number | undefined, column: number | undefined) => void;
  /** The process exited with status 0 and the user wants such terminals closed. */
  readonly closeOnCleanExit: () => void;
  readonly home: () => string;
  readonly cwd: () => string;
  /** Which of the paths are existing files (checked when links are hovered). */
  readonly filesExist: (paths: readonly string[]) => Promise<boolean[]>;
  /** A native paste event (Edit › Paste): goes through the same confirmation as ⌘V. */
  readonly paste: (text: string) => void;
  /** OSC 52 from this (focused, visible) terminal. */
  readonly clipboardWrite: (text: string) => Promise<'written' | 'denied' | 'ignored'>;
  /**
   * A saved command to run when this attach starts the session (SPEC §4.2): the one launched
   * for a new terminal (asked once, on its first open) or, on Restart, the terminal's saved
   * command again. `cwd` replaces the terminal's own folder for that start.
   */
  readonly run: (mode: 'open' | 'restart') => Promise<SessionLaunch | null>;
  /** An attach succeeded: a launch asked for by `run('open')` is done (a failed one is retried). */
  readonly attached: () => void;
}

export interface SessionLaunch {
  readonly run: SessionRun;
  readonly cwd?: string;
}

export interface TerminalBinding {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly cwd: string;
  /** False for a recovered SSH session of unknown host: it is never started again. */
  readonly restartable: boolean;
}

const ACK_FLUSH_BYTES = 128 * 1024;
/**
 * Input held while the terminal is being created, attached, restarted or re-attached (keys,
 * pastes, dropped paths). Generous for a paste, small next to what a session buffers.
 */
export const MAX_PENDING_INPUT = 1024 * 1024;
/** How long the "typed input was not sent" note stays (it also goes with the next key). */
const DROPPED_NOTE_MS = 15_000;

export function terminalOptions(settings: Settings, theme: Theme, zoom: number): ITerminalOptions {
  return {
    fontFamily: settings['terminal.fontFamily'],
    fontSize: Math.max(6, settings['terminal.fontSize'] + zoom),
    fontWeight: settings['terminal.fontWeight'],
    fontWeightBold: settings['terminal.fontWeightBold'],
    lineHeight: settings['terminal.lineHeight'],
    letterSpacing: settings['terminal.letterSpacing'],
    cursorStyle: settings['terminal.cursorStyle'],
    cursorBlink: settings['terminal.cursorBlink'],
    scrollback: settings['terminal.scrollback'],
    macOptionIsMeta: settings['terminal.optionAsMeta'],
    minimumContrastRatio: settings['terminal.minimumContrastRatio'],
    theme: xtermTheme(theme),
  };
}

export class TerminalController {
  readonly element: HTMLDivElement;
  readonly sessionId: string;
  private readonly term: Terminal;
  private readonly fit = new FitAddon();
  private search: SearchAddon | null = null;
  private searchLoad: Promise<SearchAddon> | null = null;
  private webgl: WebglAddon | null = null;
  private webglLoading = false;
  /** WebGL could not be created at all on this machine; stay on DOM. */
  private webglUnsupported = false;
  /** Character joiner that keeps multi-cell clusters in their cells (DOM renderer only). */
  private clusterJoiner: number | null = null;
  private opened = false;
  private visible = false;
  private disposed = false;
  /** Increases with every attach, so a replay of an older one stops. */
  private attachGeneration = 0;
  /** The process ended while it was being attached: newer than the info the attach returns. */
  private exitWhileAttaching: TerminalView['exit'] = null;
  private queue: Uint8Array[] = [];
  /**
   * Input typed before the session was live: sent in order, exactly once, when it is — but only
   * to the process it was typed for (see {@link InputTarget}); otherwise dropped and said so.
   */
  private pendingInput: { data: string; encoding: 'utf8' | 'binary'; target: InputTarget }[] = [];
  private pendingInputLength = 0;
  /** Who input typed now is for (set when an attach starts). */
  private inputTarget: InputTarget = { kind: 'first', seenBefore: false };
  /** The process this terminal last showed live (pid and start time), null before. */
  private liveProcess: ProcessIdentity | null = null;
  private droppedNoteTimer: number | null = null;
  private pendingAck = 0;
  private ackTimer: number | null = null;
  private readonly prompts: IMarker[] = [];
  private readonly disposables: IDisposable[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private fitFrame: number | null = null;
  private view: TerminalView = {
    phase: 'attaching',
    error: null,
    errorDetail: null,
    exit: null,
    renderer: 'dom',
    origin: null,
    find: null,
    droppedInput: null,
  };
  private readonly listeners = new Set<() => void>();
  /** The target of the hovered link (created on first hover). */
  private linkTip: { root: HTMLDivElement; target: HTMLSpanElement; hint: HTMLSpanElement } | null =
    null;
  private gpu: 'auto' | 'off';
  private binding: TerminalBinding;
  /** The user denied this terminal's clipboard write; quiet until they type here again. */
  private clipboardDenied = false;

  constructor(
    binding: TerminalBinding,
    options: ITerminalOptions,
    gpu: 'auto' | 'off',
    private readonly hooks: TerminalHooks,
  ) {
    this.binding = binding;
    this.sessionId = binding.sessionId;
    this.gpu = gpu;
    this.element = document.createElement('div');
    this.element.className = 'terminal-surface';
    this.element.dataset.terminal = binding.sessionId;
    this.element.dataset.renderer = 'dom';
    // Capture phase: before xterm's own textarea handler pastes the raw clipboard text.
    this.element.addEventListener('paste', this.onPasteEvent, true);
    this.term = new Terminal({
      ...options,
      allowProposedApi: true,
      allowTransparency: false,
      drawBoldTextInBrightColors: false,
      rescaleOverlappingGlyphs: true,
      scrollOnUserInput: true,
      // OSC 8 hyperlinks: the visible text may say anything, so hovering shows the real target.
      linkHandler: {
        allowNonHttpProtocols: false,
        activate: (event, uri) => {
          if (event.metaKey) this.openUrl(uri);
        },
        hover: (event, uri) => {
          this.showLinkTarget(event, uri);
        },
        leave: () => {
          this.hideLinkTarget();
        },
      },
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = '11';
    this.term.loadAddon(
      new WebLinksAddon(
        (event, uri) => {
          if (event.metaKey) this.openUrl(uri);
        },
        {
          hover: (event, uri) => {
            this.showLinkTarget(event, uri);
          },
          leave: () => {
            this.hideLinkTarget();
          },
        },
      ),
    );
    this.disposables.push(
      this.term.onData((data) => {
        this.input(data, 'utf8');
      }),
      this.term.onBinary((data) => {
        this.input(data, 'binary');
      }),
      this.term.parser.registerOscHandler(133, (data) => {
        if (parseOsc133(data)?.kind === 'prompt-start')
          this.prompts.push(this.term.registerMarker(0));
        return true;
      }),
      // OSC 52: programs may write the clipboard (policy in ./paste.ts); reading it is always
      // denied (SPEC §4).
      this.term.parser.registerOscHandler(52, (data) => {
        this.handleOsc52(data);
        return true;
      }),
      this.term.registerLinkProvider({
        provideLinks: (lineNumber, callback) => {
          this.pathLinks(lineNumber).then(callback, () => {
            callback(undefined);
          });
        },
      }),
    );
  }

  // --- view store (useSyncExternalStore) ---

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getView = (): TerminalView => this.view;

  private update(patch: Partial<TerminalView>): void {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  // --- mounting ---

  /** Moves the terminal into `host` (first call opens xterm and attaches the session). */
  mount(host: HTMLElement): void {
    if (this.disposed) return;
    host.appendChild(this.element);
    if (!this.opened) {
      this.opened = true;
      this.term.open(this.element);
      this.joinClusters(this.view.renderer === 'dom');
      this.term.textarea?.setAttribute(
        'aria-label',
        t('terminal.ariaLabel', { title: this.binding.cwd }),
      );
      void this.attach('open');
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => {
      this.scheduleFit();
    });
    this.resizeObserver.observe(host);
    this.scheduleFit();
  }

  unmount(host: HTMLElement): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.element.parentElement === host) host.removeChild(this.element);
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) {
      this.enableWebgl();
      this.scheduleFit();
    } else {
      this.disposeWebgl();
    }
  }

  focus(): void {
    this.term.focus();
  }

  // --- session ---

  private async openArgs(mode: 'open' | 'restart'): Promise<OpenSessionArgs> {
    const launch = await this.hooks.run(mode);
    const size = this.proposeSize();
    return {
      id: this.binding.sessionId,
      workspaceId: this.binding.workspaceId,
      // OSC 7 comes from any program (also remote ones); IPC paths are canonical.
      cwd: normalizePath(launch?.cwd ?? this.hooks.cwd()),
      cols: size.cols,
      rows: size.rows,
      ...(launch ? { run: launch.run } : {}),
    };
  }

  private proposeSize(): { cols: number; rows: number } {
    const proposed = this.opened ? this.fit.proposeDimensions() : undefined;
    if (proposed && Number.isFinite(proposed.cols) && Number.isFinite(proposed.rows)) {
      return { cols: Math.max(2, proposed.cols), rows: Math.max(1, proposed.rows) };
    }
    return { cols: this.term.cols, rows: this.term.rows };
  }

  /** Attaches (or re-attaches after a connection loss / restart) and replays the snapshot. */
  async attach(mode: 'open' | 'restart'): Promise<void> {
    // A restart may still be ending the old process; that exit is not the new one's.
    const oldMayEnd = mode === 'restart' && this.view.exit === null;
    this.exitWhileAttaching = null;
    this.update({
      phase: 'attaching',
      error: null,
      errorDetail: null,
      ...(mode === 'restart' ? { exit: null } : {}),
    });
    if (mode === 'restart') markStarting(this.binding.sessionId);
    this.inputTarget =
      mode === 'restart'
        ? { kind: 'new' }
        : this.liveProcess
          ? { kind: 'process', process: this.liveProcess }
          : { kind: 'first', seenBefore: seenIds().includes(this.binding.sessionId) };
    this.queue = [];
    const generation = (this.attachGeneration += 1);
    const current = (): boolean => !this.disposed && generation === this.attachGeneration;
    try {
      const args = await this.openArgs(mode);
      if (!current()) return;
      const result = await call(
        mode === 'restart' ? bridge.sessions.restart(args) : bridge.sessions.open(args),
      );
      if (!current()) return;
      if (oldMayEnd) this.exitWhileAttaching = null;
      const { attach } = result;
      this.term.reset();
      this.prompts.splice(0).forEach((marker) => {
        marker.dispose();
      });
      this.term.resize(attach.cols, attach.rows);
      // Piece by piece, each after the previous was parsed: a long session's snapshot is larger
      // than what xterm.js keeps pending (it would drop the rest). Live output waits meanwhile.
      if (!(await replayInto(this.term, attach.snapshot, current))) return;
      setAttachedSessionInfo(attach.info);
      markSeenLive(this.binding.sessionId);
      this.hooks.attached();
      const queued = this.queue;
      this.queue = [];
      const exit =
        this.newerExit() ??
        (attach.info.status === 'exited'
          ? { code: attach.info.exitCode, signal: attach.info.exitSignal }
          : null);
      if (exit) markExited(this.binding.sessionId, exit.code, exit.signal);
      this.update({ phase: 'live', origin: result.origin, exit });
      for (const chunk of queued) this.write(chunk);
      this.liveProcess = { pid: attach.info.pid, createdAt: attach.info.createdAt };
      this.flushInput(result);
      this.scheduleFit();
    } catch (error) {
      if (this.disposed) return;
      // The session did not start: what was typed for it has nowhere to go.
      this.dropInput();
      this.update({ phase: 'failed', error: userMessage(error), errorDetail: errorDetail(error) });
    }
  }

  /** The end of the process reported while it was being attached, if it ended meanwhile. */
  private newerExit(): TerminalView['exit'] {
    return this.exitWhileAttaching;
  }

  /** A new process in place of the ended one (never for a recovered SSH session). */
  restart(): void {
    // One start at a time: a second one (Enter pressed again) would find the first's session.
    if (this.binding.restartable && this.view.phase !== 'attaching') void this.attach('restart');
  }

  get restartable(): boolean {
    return this.binding.restartable;
  }

  /** PTY output for this session. */
  receive(data: Uint8Array): void {
    if (this.disposed) return;
    if (this.view.phase !== 'live') {
      this.queue.push(data);
      return;
    }
    this.write(data);
  }

  private write(data: Uint8Array): void {
    const bytes = data.byteLength;
    this.term.write(data, () => {
      this.ack(bytes);
    });
  }

  private ack(bytes: number): void {
    this.pendingAck += bytes;
    if (this.pendingAck >= ACK_FLUSH_BYTES) {
      this.flushAck();
      return;
    }
    this.ackTimer ??= window.setTimeout(() => {
      this.flushAck();
    }, 0);
  }

  private flushAck(): void {
    if (this.ackTimer !== null) {
      window.clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    if (this.pendingAck === 0 || this.disposed) return;
    bridge.sessions.ack(this.binding.sessionId, this.pendingAck);
    this.pendingAck = 0;
  }

  exited(code: number | null, signal: number | null): void {
    markExited(this.binding.sessionId, code, signal);
    if (this.view.phase === 'attaching') this.exitWhileAttaching = { code, signal };
    this.update({ exit: { code, signal } });
    if (code === 0 && signal === null) this.hooks.closeOnCleanExit();
  }

  /**
   * Everything typed, pasted or dropped into the terminal. While it is being created, attached,
   * restarted or re-attached the input is held and sent once it is live — in order, once, and
   * only to the process it was typed for; never lost because a key came a moment early. An
   * ended process (or a failed start) gets nothing.
   */
  private input(data: string, encoding: 'utf8' | 'binary'): void {
    if (this.disposed || this.view.phase === 'failed') return;
    this.clipboardDenied = false;
    if (this.view.droppedInput !== null) this.clearDroppedNote();
    if (this.view.phase === 'attaching') {
      if (this.pendingInputLength + data.length > MAX_PENDING_INPUT) {
        logWarning('terminal input while starting over the limit dropped');
        this.noteDropped(encoding === 'binary' ? data.length : characters(data));
        return;
      }
      this.pendingInput.push({ data, encoding, target: this.inputTarget });
      this.pendingInputLength += data.length;
      return;
    }
    if (this.view.exit) {
      this.noteDropped(encoding === 'binary' ? data.length : characters(data));
      return;
    }
    bridge.sessions.write(this.binding.sessionId, data, encoding);
  }

  /** Text typed into the terminal as if from the keyboard (a saved command, SPEC §4.2). */
  type(text: string): void {
    this.input(text, 'utf8');
  }

  /** Input refused right now (over the limit while starting, or the process ended): said so. */
  private noteDropped(count: number): void {
    this.showDroppedNote(count);
  }

  private flushInput(result: OpenSessionResult): void {
    const pending = this.pendingInput;
    this.dropInput();
    let dropped = result.droppedInput ?? 0;
    for (const { data, encoding, target } of pending) {
      if (this.view.exit) continue;
      if (reaches(target, result)) bridge.sessions.write(this.binding.sessionId, data, encoding);
      else dropped += encoding === 'binary' ? data.length : characters(data);
    }
    if (dropped > 0) this.showDroppedNote(dropped);
  }

  /** Says (in the terminal) how much typed input did not reach the new session. */
  private showDroppedNote(count: number): void {
    this.update({ droppedInput: count });
    if (this.droppedNoteTimer !== null) window.clearTimeout(this.droppedNoteTimer);
    this.droppedNoteTimer = window.setTimeout(() => {
      this.clearDroppedNote();
    }, DROPPED_NOTE_MS);
  }

  private clearDroppedNote(): void {
    if (this.droppedNoteTimer !== null) window.clearTimeout(this.droppedNoteTimer);
    this.droppedNoteTimer = null;
    if (this.view.droppedInput !== null) this.update({ droppedInput: null });
  }

  private dropInput(): void {
    this.pendingInput = [];
    this.pendingInputLength = 0;
  }

  rebind(binding: TerminalBinding): void {
    this.binding = binding;
  }

  // --- sizing ---

  private scheduleFit(): void {
    if (this.fitFrame !== null || this.disposed) return;
    this.fitFrame = window.requestAnimationFrame(() => {
      this.fitFrame = null;
      this.fitNow();
    });
  }

  private fitNow(): void {
    if (!this.opened || this.disposed || !this.element.isConnected) return;
    const proposed = this.fit.proposeDimensions();
    if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
    const cols = Math.max(2, proposed.cols);
    const rows = Math.max(1, proposed.rows);
    if (cols === this.term.cols && rows === this.term.rows) return;
    this.term.resize(cols, rows);
    if (this.view.phase === 'live') bridge.sessions.resize(this.binding.sessionId, cols, rows);
  }

  // --- options / rendering ---

  applyOptions(options: ITerminalOptions, gpu: 'auto' | 'off'): void {
    this.term.options = options;
    if (gpu !== this.gpu) {
      this.gpu = gpu;
      if (gpu === 'off') this.disposeWebgl();
      else if (this.visible) this.enableWebgl();
    }
    this.scheduleFit();
  }

  private enableWebgl(): void {
    if (
      this.gpu === 'off' ||
      this.webgl ||
      this.webglLoading ||
      this.webglUnsupported ||
      !this.opened
    )
      return;
    this.webglLoading = true;
    import('@xterm/addon-webgl')
      .then(({ WebglAddon }) => {
        if (!this.visible || this.disposed || this.webgl || this.gpu === 'off') return;
        const addon = new WebglAddon();
        addon.onContextLoss(() => {
          // GPU reset or too many contexts: fall back to the DOM renderer until shown again.
          this.disposeWebgl();
        });
        this.term.loadAddon(addon);
        this.webgl = addon;
        this.setRenderer('webgl');
      })
      .catch((error: unknown) => {
        this.webglUnsupported = true;
        this.setRenderer('dom');
        logWarning('WebGL renderer unavailable, using DOM renderer', error);
      })
      .finally(() => {
        this.webglLoading = false;
      });
  }

  private disposeWebgl(): void {
    if (!this.webgl) return;
    const addon = this.webgl;
    this.webgl = null;
    const contexts = [...this.element.querySelectorAll('canvas')].flatMap((canvas) => {
      const gl = canvas.getContext('webgl2');
      return gl ? [gl] : [];
    });
    addon.dispose();
    // Disposing the addon leaves its GL context to garbage collection; release the GPU memory
    // now (hidden terminals must not hold GPU memory).
    for (const gl of contexts) gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.setRenderer('dom');
  }

  private setRenderer(renderer: 'webgl' | 'dom'): void {
    this.element.dataset.renderer = renderer;
    this.joinClusters(renderer === 'dom');
    this.update({ renderer });
  }

  /**
   * The DOM renderer needs emoji sequences and flags joined (see ./clusters.ts); WebGL draws every
   * cell on its own and stays as it is.
   */
  private joinClusters(on: boolean): void {
    if (on && this.clusterJoiner === null) {
      this.clusterJoiner = this.term.registerCharacterJoiner(multiCellClusters);
    } else if (!on && this.clusterJoiner !== null) {
      this.term.deregisterCharacterJoiner(this.clusterJoiner);
      this.clusterJoiner = null;
    }
  }

  // --- commands ---

  copySelection(): boolean {
    const text = this.term.getSelection();
    if (!text) return false;
    bridge.system.writeClipboard(text);
    return true;
  }

  /** Last non-empty line on screen (e.g. ssh's message after a dropped connection). */
  lastOutputLine(): string {
    const buffer = this.term.buffer.active;
    for (let y = buffer.length - 1; y >= 0; y--) {
      const text = buffer.getLine(y)?.translateToString(true).trim() ?? '';
      if (text !== '') return text.slice(0, 300);
    }
    return '';
  }

  get hasSelection(): boolean {
    return this.term.hasSelection();
  }

  get selection(): string {
    return this.term.getSelection();
  }

  onSelectionChange(listener: () => void): IDisposable {
    return this.term.onSelectionChange(listener);
  }

  /** Pastes as typed input (bracketed when the program asked for it); always sanitised. */
  paste(text: string): void {
    this.term.paste(sanitizePaste(text));
  }

  /** The program asked for bracketed paste (pasted line breaks do not run commands). */
  get bracketedPasteMode(): boolean {
    return this.term.modes.bracketedPasteMode;
  }

  private readonly onPasteEvent = (event: ClipboardEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const text = event.clipboardData?.getData('text/plain') ?? '';
    if (text !== '') this.hooks.paste(text);
  };

  /** Keyboard focus is in this terminal and the window is the active one. */
  private hasFocus(): boolean {
    return (
      document.hasFocus() &&
      this.term.textarea !== undefined &&
      document.activeElement === this.term.textarea
    );
  }

  selectAll(): void {
    this.term.selectAll();
  }

  clear(): void {
    this.term.clear();
    bridge.sessions.clear(this.binding.sessionId).catch((error: unknown) => {
      logWarning('clearing the session scrollback failed', error);
    });
  }

  scrollToPrompt(direction: 'previous' | 'next'): void {
    const buffer = this.term.buffer.active;
    const top = buffer.viewportY;
    const lines = this.prompts
      .filter((marker) => !marker.isDisposed && marker.line >= 0)
      .map((marker) => marker.line);
    if (direction === 'previous') {
      const target = [...lines].reverse().find((line) => line < top);
      if (target !== undefined) this.term.scrollToLine(target);
    } else {
      const target = lines.find((line) => line > top);
      if (target !== undefined) this.term.scrollToLine(target);
      else this.term.scrollToBottom();
    }
  }

  // --- find ---

  /** Loaded once; concurrent finds while typing share the same pending load. */
  private searchAddon(): Promise<SearchAddon> {
    this.searchLoad ??= import('@xterm/addon-search').then(
      ({ SearchAddon }) => {
        const addon = new SearchAddon({ highlightLimit: 1000 });
        this.term.loadAddon(addon);
        addon.onDidChangeResults(({ resultIndex, resultCount }) => {
          this.update({ find: { index: resultIndex, count: resultCount } });
        });
        this.search = addon;
        return addon;
      },
      (error: unknown) => {
        // Not remembered: the next find loads the chunk again.
        this.searchLoad = null;
        throw error;
      },
    );
    return this.searchLoad;
  }

  async find(
    query: string,
    options: FindOptions,
    direction: 'next' | 'previous',
    incremental: boolean,
    colors: FindColors,
  ): Promise<void> {
    const addon = await this.searchAddon();
    if (!query) {
      addon.clearDecorations();
      this.update({ find: null });
      return;
    }
    const searchOptions = {
      ...options,
      incremental: incremental && direction === 'next',
      decorations: {
        matchBackground: colors.match,
        matchOverviewRuler: colors.match,
        activeMatchBackground: colors.active,
        activeMatchColorOverviewRuler: colors.active,
      },
    };
    try {
      const found =
        direction === 'next'
          ? addon.findNext(query, searchOptions)
          : addon.findPrevious(query, searchOptions);
      if (!found) this.update({ find: { index: -1, count: 0 } });
    } catch {
      // An invalid regular expression while typing: show "no results" instead of failing.
      this.update({ find: { index: -1, count: 0 } });
    }
  }

  closeFind(): void {
    this.search?.clearDecorations();
    this.update({ find: null });
    this.term.focus();
  }

  // --- links ---

  private openUrl(uri: string): void {
    call(bridge.system.openExternal(uri)).catch((error: unknown) => {
      reportError('notices.openFailed', { target: uri, message: userMessage(error) }, error);
    });
  }

  /** Path links of a line: only candidates that exist as files are linked (checked lazily). */
  private async pathLinks(lineNumber: number): Promise<
    | {
        range: { start: { x: number; y: number }; end: { x: number; y: number } };
        text: string;
        activate: (event: MouseEvent) => void;
      }[]
    | undefined
  > {
    const line = this.term.buffer.active.getLine(lineNumber - 1);
    if (!line) return undefined;
    const text = line.translateToString(true);
    const found = findPathCandidates(text);
    if (found.length === 0) return undefined;
    const exists = await this.hooks.filesExist(
      found.map((candidate) =>
        resolveCandidatePath(candidate.path, this.hooks.cwd(), this.hooks.home()),
      ),
    );
    const candidates = found.filter((_candidate, index) => exists[index]);
    if (candidates.length === 0) return undefined;
    return candidates.map((candidate) => ({
      range: {
        start: { x: candidate.start + 1, y: lineNumber },
        end: { x: candidate.end, y: lineNumber },
      },
      text: text.slice(candidate.start, candidate.end),
      activate: (event: MouseEvent) => {
        if (!event.metaKey) return;
        const path = resolveCandidatePath(candidate.path, this.hooks.cwd(), this.hooks.home());
        this.hooks.openPath(path, candidate.line, candidate.column);
      },
      hover: (event: MouseEvent) => {
        this.showLinkTarget(
          event,
          resolveCandidatePath(candidate.path, this.hooks.cwd(), this.hooks.home()),
        );
      },
      leave: () => {
        this.hideLinkTarget();
      },
    }));
  }

  /** Shows where the hovered link really goes, next to the pointer (kept inside the pane). */
  private showLinkTarget(event: MouseEvent, target: string): void {
    if (!this.linkTip) {
      const root = document.createElement('div');
      root.className = 'terminal-link-target';
      root.setAttribute('role', 'tooltip');
      const targetText = document.createElement('span');
      targetText.className = 'terminal-link-target__url';
      const hint = document.createElement('span');
      hint.className = 'terminal-link-target__hint';
      root.append(targetText, hint);
      this.linkTip = { root, target: targetText, hint };
    }
    const tip = this.linkTip;
    tip.target.textContent = target;
    tip.hint.textContent = t('terminal.link.hint');
    if (tip.root.parentElement !== this.element) this.element.append(tip.root);
    tip.root.hidden = false;
    const bounds = this.element.getBoundingClientRect();
    const size = tip.root.getBoundingClientRect();
    const gap = 14;
    const left = Math.max(
      0,
      Math.min(event.clientX - bounds.left + gap, bounds.width - size.width),
    );
    const below = event.clientY - bounds.top + gap;
    const top =
      below + size.height > bounds.height ? event.clientY - bounds.top - gap - size.height : below;
    tip.root.style.transform = `translate(${Math.round(left)}px, ${Math.round(Math.max(0, top))}px)`;
  }

  private hideLinkTarget(): void {
    if (this.linkTip) this.linkTip.root.hidden = true;
  }

  /**
   * Only the terminal the user is looking at and typing into may set the clipboard: output of a
   * hidden tab, a background pane or an unfocused window is dropped, as are reads, invalid
   * payloads and texts over MAX_OSC52_TEXT.
   */
  private handleOsc52(data: string): void {
    const request = parseOsc52(data);
    if (request.kind !== 'write') {
      if (request.kind === 'too-large')
        logWarning('OSC 52: clipboard text over the size limit dropped');
      return;
    }
    if (!this.visible || !this.hasFocus() || this.clipboardDenied) return;
    void this.hooks.clipboardWrite(request.text).then((outcome) => {
      if (outcome === 'denied') this.clipboardDenied = true;
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.droppedNoteTimer !== null) window.clearTimeout(this.droppedNoteTimer);
    this.element.removeEventListener('paste', this.onPasteEvent, true);
    this.flushAck();
    this.resizeObserver?.disconnect();
    if (this.fitFrame !== null) window.cancelAnimationFrame(this.fitFrame);
    if (this.ackTimer !== null) window.clearTimeout(this.ackTimer);
    for (const disposable of this.disposables) disposable.dispose();
    this.disposeWebgl();
    this.term.dispose();
    this.element.remove();
    this.listeners.clear();
  }
}

export interface FindColors {
  readonly match: string;
  readonly active: string;
}
