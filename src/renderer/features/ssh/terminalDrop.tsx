/**
 * SPEC §14: a local file dropped on an SSH terminal must not paste a local path (it means
 * nothing on the remote host), and dropping one on another pane of an SSH workspace cannot open
 * it either (that workspace's files live on the remote host). While such a drag hovers a pane, a
 * hint explains where to drop instead (the explorer uploads) and the drop is refused. Used by
 * `PaneView` before its own file-drop handling, so the hint always takes precedence.
 */
import { useState } from 'react';
import type { Workspace } from '@shared/state/schema';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { activeDrag } from '../panes/dnd';

interface DropHint {
  readonly handlers: Pick<
    React.DOMAttributes<HTMLElement>,
    'onDragOver' | 'onDragLeave' | 'onDrop'
  >;
  readonly overlay: React.JSX.Element | null;
}

const isLocalFileDrag = (event: React.DragEvent): boolean =>
  activeDrag() === null && event.dataTransfer.types.includes('Files');

export function useSshDropHint(workspace: Workspace, terminal: boolean): DropHint {
  const t = useT();
  const [shown, setShown] = useState(false);
  if (workspace.kind !== 'ssh') return { handlers: {}, overlay: null };
  return {
    handlers: {
      onDragOver: (event) => {
        if (!isLocalFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'none';
        if (!shown) setShown(true);
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setShown(false);
      },
      onDrop: (event) => {
        if (!isLocalFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setShown(false);
      },
    },
    overlay: shown ? (
      <div className="ssh-drop-hint" role="status">
        <Icon name="info" size={16} />
        <span>
          {t(terminal ? 'ssh.terminal.dropHint' : 'ssh.paneDropHint', {
            host: workspace.sshHost ?? '',
          })}
        </span>
      </div>
    ) : null,
  };
}
