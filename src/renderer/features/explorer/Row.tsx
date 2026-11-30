import { memo } from 'react';
import { GIT_LETTERS, type EntryDecoration } from '@shared/explorer/git';
import type { MessageKey } from '@shared/i18n';
import type { ExplorerEntry, GitCode } from '@shared/explorer/types';
import { useT } from '../../i18n';
import { ExplorerIcon } from './icons';

export type DropRole = 'target' | 'inside' | 'invalid' | null;

export interface RowProps {
  readonly id: string;
  readonly entry: ExplorerEntry;
  readonly depth: number;
  readonly expandable: boolean;
  readonly expanded: boolean;
  readonly selected: boolean;
  readonly cursor: boolean;
  readonly cut: boolean;
  readonly dragging: boolean;
  readonly drop: DropRole;
  readonly cwd: boolean;
  readonly decoration: EntryDecoration | null;
  readonly top: number;
  readonly setSize: number;
  readonly position: number;
  /** Replaces the name while renaming. */
  readonly editor?: React.ReactNode;
}

const GIT_KEYS: Readonly<Record<GitCode, MessageKey>> = {
  modified: 'explorer.git.modified',
  added: 'explorer.git.added',
  untracked: 'explorer.git.untracked',
  deleted: 'explorer.git.deleted',
  conflicted: 'explorer.git.conflicted',
  renamed: 'explorer.git.renamed',
};

function tooltip(entry: ExplorerEntry, t: ReturnType<typeof useT>, cwd: boolean): string {
  const lines = [entry.path];
  const link = entry.link;
  if (link) {
    if (link.state === 'broken') lines.push(t('explorer.row.brokenLink', { target: link.target }));
    else if (link.state === 'cycle') lines.push(t('explorer.row.cycle', { target: link.target }));
    else if (link.outside) lines.push(t('explorer.row.linkOutside', { target: link.target }));
    else lines.push(t('explorer.row.link', { target: link.target }));
  }
  if (cwd) lines.push(t('explorer.row.cwd'));
  return lines.join('\n');
}

/** One explorer row (absolutely positioned inside the virtual list). */
export const Row = memo(function Row({
  id,
  entry,
  depth,
  expandable,
  expanded,
  selected,
  cursor,
  cut,
  dragging,
  drop,
  cwd,
  decoration,
  top,
  setSize,
  position,
  editor,
}: RowProps): React.JSX.Element {
  const t = useT();
  const link = entry.link;
  const folder = entry.kind === 'directory';
  const git = decoration?.code ?? null;
  const classes = ['explorer-row'];
  if (selected) classes.push('explorer-row--selected');
  if (cursor) classes.push('explorer-row--cursor');
  if (cut || dragging) classes.push('explorer-row--faded');
  if (drop) classes.push(`explorer-row--drop-${drop}`);
  if (cwd) classes.push('explorer-row--cwd');
  if (editor !== undefined) classes.push('explorer-row--editing');
  if (decoration?.ignored) classes.push('explorer-row--ignored');
  if (link?.state === 'broken') classes.push('explorer-row--broken');
  const gitLabel =
    git !== null ? (decoration?.nested ? t('explorer.git.contains') : t(GIT_KEYS[git])) : null;
  const label = [entry.name, gitLabel, decoration?.ignored ? t('explorer.git.ignored') : null]
    .filter(Boolean)
    .join(', ');
  return (
    <div
      id={id}
      className={classes.join(' ')}
      role="treeitem"
      aria-level={depth + 1}
      aria-setsize={setSize}
      aria-posinset={position}
      aria-selected={selected}
      aria-label={label}
      {...(expandable ? { 'aria-expanded': expanded } : {})}
      data-path={entry.path}
      data-kind={expandable ? 'folder' : 'file'}
      data-git={git ?? undefined}
      draggable={editor === undefined}
      title={tooltip(entry, t, cwd)}
      style={{ transform: `translateY(${top}px)`, '--depth': depth } as React.CSSProperties}
    >
      <span className="explorer-row__twisty" aria-hidden="true">
        {expandable && <ExplorerIcon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />}
      </span>
      <ExplorerIcon
        name={folder ? (expanded ? 'folderOpen' : 'folder') : 'file'}
        size={15}
        className={`explorer-row__icon${folder ? ' explorer-row__icon--folder' : ''}`}
      />
      {editor ?? <span className="explorer-row__name">{entry.name}</span>}
      {link && (
        <ExplorerIcon
          name={link.state === 'cycle' || link.state === 'broken' ? 'blocked' : 'link'}
          size={12}
          className={`explorer-row__link explorer-row__link--${link.state}`}
        />
      )}
      {cwd && editor === undefined && (
        <ExplorerIcon name="terminal" size={12} className="explorer-row__cwd" />
      )}
      {git !== null && editor === undefined && (
        <span
          className={`explorer-row__git${decoration?.nested ? ' explorer-row__git--nested' : ''}`}
          aria-hidden="true"
        >
          {decoration?.nested ? '' : GIT_LETTERS[git]}
        </span>
      )}
    </div>
  );
});
