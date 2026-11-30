/**
 * Markdown views in place (owner feedback 5, QA): a Markdown file is one editor item whose view
 * is Source, Preview or Side by Side — switched in its pane header or with ⇧⌘V (Source ⇄
 * Preview) and ⌥⌘V (Side by Side), never by opening a second item. The mode is remembered per
 * file (across relaunches too) and new files open as set in
 * Settings › Editor › Open Markdown files as. Saving, the unsaved dot, the external-change
 * banner and hot exit are the editor item's own in every mode. This module is in the main chunk
 * (the header switch); the views are in the editor chunk.
 */
import { fileKind } from '@shared/documents/files';
import type { PaneItemOf } from '@shared/items';
import type { MarkdownView } from '@shared/items/editor';
import { Icon, type IconName } from '../../components/Icon';
import { formatKeybinding } from '@shared/commands/keybinding';
import { keybindingFor } from '../../commands/registry';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { replaceItemProps } from '../../store/workspace';

export const MARKDOWN_VIEWS: readonly MarkdownView[] = ['source', 'preview', 'split'];

/**
 * Last view per file path. Kept across relaunches in the window's local storage (most recent
 * {@link REMEMBERED_MAX} files), so a file closed before quitting reopens as it was left.
 */
const STORAGE_KEY = 'vterminal.markdownViews';
const REMEMBERED_MAX = 200;
const remembered = loadRemembered();

function loadRemembered(): Map<string, MarkdownView> {
  const map = new Map<string, MarkdownView>();
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (Array.isArray(stored))
      for (const entry of stored as unknown[]) {
        if (!Array.isArray(entry)) continue;
        const [path, view] = entry as unknown[];
        if (typeof path === 'string' && MARKDOWN_VIEWS.includes(view as MarkdownView))
          map.set(path, view as MarkdownView);
      }
  } catch {
    // No storage (or unreadable): remembered for this run only.
  }
  return map;
}

function remember(path: string, view: MarkdownView): void {
  remembered.delete(path);
  remembered.set(path, view);
  while (remembered.size > REMEMBERED_MAX) {
    const oldest = remembered.keys().next().value;
    if (oldest === undefined) break;
    remembered.delete(oldest);
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...remembered]));
  } catch {
    // Not persisted; still remembered for this run.
  }
}

export function isMarkdown(path: string): boolean {
  return fileKind(path) === 'markdown';
}

/** The view a Markdown file opens in: as it was last shown, else the setting. */
export function initialMarkdownView(path: string): MarkdownView {
  return remembered.get(path) ?? useSettings.getState().values['editor.markdownView'];
}

/** The view an editor item shows (Source for anything that is not Markdown). */
export function markdownViewOf(item: PaneItemOf<'editor'>): MarkdownView {
  return isMarkdown(item.props.path) ? (item.props.view ?? 'source') : 'source';
}

export function setMarkdownView(item: PaneItemOf<'editor'>, view: MarkdownView): void {
  remember(item.props.path, view);
  replaceItemProps(item.id, (current) =>
    current.type === 'editor'
      ? { ...current, props: { ...current.props, view, preview: false } }
      : current,
  );
}

/** ⇧⌘V: Source ⇄ Preview (from Side by Side: Preview). */
export function togglePreview(item: PaneItemOf<'editor'>): void {
  setMarkdownView(item, markdownViewOf(item) === 'preview' ? 'source' : 'preview');
}

const ICONS: Readonly<Record<MarkdownView, IconName>> = {
  source: 'code',
  preview: 'preview',
  split: 'splitRight',
};
const COMMANDS: Readonly<Partial<Record<MarkdownView, string>>> = {
  preview: 'editor.openPreview',
  split: 'editor.previewSideBySide',
};

/** The Source / Preview / Side by Side switch in a Markdown item's pane header. */
export function MarkdownViewSwitch({
  item,
}: {
  readonly item: PaneItemOf<'editor'>;
}): React.JSX.Element | null {
  const t = useT();
  if (!isMarkdown(item.props.path)) return null;
  const current = markdownViewOf(item);
  return (
    <div
      className="markdown-switch"
      role="radiogroup"
      aria-label={t('preview.mode.label')}
      onDoubleClick={(event) => {
        // Not the header's double-click (zoom).
        event.stopPropagation();
      }}
    >
      {MARKDOWN_VIEWS.map((view) => {
        const command = COMMANDS[view];
        const binding = command ? keybindingFor(command) : undefined;
        const label = t(`preview.mode.${view}`);
        return (
          <button
            key={view}
            type="button"
            role="radio"
            aria-checked={view === current}
            aria-label={label}
            title={binding ? `${label} (${formatKeybinding(binding)})` : label}
            className="markdown-switch__option"
            data-view={view}
            onClick={(event) => {
              event.stopPropagation();
              setMarkdownView(item, view);
            }}
            onKeyDown={(event) => {
              // Arrow keys move within the radio group, as in a segmented control.
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              if (step === 0) return;
              event.preventDefault();
              const index = MARKDOWN_VIEWS.indexOf(current);
              const next = MARKDOWN_VIEWS[(index + step + MARKDOWN_VIEWS.length) % 3] ?? current;
              setMarkdownView(item, next);
              const group = event.currentTarget.parentElement;
              window.requestAnimationFrame(() => {
                group?.querySelector<HTMLElement>(`[data-view="${next}"]`)?.focus();
              });
            }}
            tabIndex={view === current ? 0 : -1}
          >
            <Icon name={ICONS[view]} size={13} />
            <span className="markdown-switch__label">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
