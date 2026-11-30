import { useT } from '../../i18n';
import { useExplorer } from './store';
import './gitBadge.css';

/** "⎇ main •" — git branch and uncommitted-changes marker of a workspace (sidebar, status bar). */
export function GitBadge({
  workspaceId,
}: {
  readonly workspaceId: string;
}): React.JSX.Element | null {
  const t = useT();
  const snapshot = useExplorer((state) => state.git[workspaceId]?.snapshot);
  if (!snapshot?.repo || !snapshot.branch) return null;
  const label = [
    t('explorer.git.branch', { branch: snapshot.branch }),
    snapshot.dirty ? t('explorer.git.dirty') : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <span
      className="git-badge"
      title={label}
      aria-label={label}
      data-dirty={snapshot.dirty || undefined}
    >
      <svg
        className="git-badge__icon"
        width={11}
        height={11}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M5 3v7.5 M5 10.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M11 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4z M11 7c0 2.5-6 1.25-6 3.5" />
      </svg>
      <span className="git-badge__branch">{snapshot.branch}</span>
      {snapshot.dirty && <span className="git-badge__dirty" aria-hidden="true" />}
    </span>
  );
}
