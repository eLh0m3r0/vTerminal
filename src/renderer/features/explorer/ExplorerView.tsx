import { useEffect } from 'react';
import { basename } from '@shared/explorer/paths';
import type { TransferProgress } from '@shared/explorer/types';
import type { MessageKey } from '@shared/i18n';
import { isFileWorkspace, type FileWorkspace, type Workspace } from '@shared/state/schema';
import { useAppInfo, userHome } from '../../app/appInfo';
import { Button, IconButton } from '../../components/Button';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import { useSettings } from '../../store/settings';
import { activeWorkspace, flushState, useWorkspaces } from '../../store/workspace';
import { closeWorkspace, openFolderAsWorkspace } from '../../workbench/actions';
import { adoptLooseTerminal } from '../../workbench/looseTerminals';
import { runCommand } from '../../commands/registry';
import { tildify } from '../../workbench/paths';
import { logWarning } from '../../workbench/report';
import { startCreate } from './commands';
import { GitBadge } from './GitBadge';
import { ExplorerIcon } from './icons';
import { openTree } from './model';
import { cancelJob } from './operations';
import { useRows } from './rows';
import {
  setFilter,
  setGit,
  setRootStatus,
  useExplorer,
  useView,
  type DropHint,
  type WorkspaceTree,
} from './store';
import { Tree } from './Tree';
import {
  activeTerminalKey,
  syncTerminalFolder,
  useTerminalFolders,
  type TerminalFolder,
} from './terminalFolder';

function formatBytes(bytes: number, locale: string): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${units[unit] ?? ''}`;
}

const PROGRESS_KEYS = {
  copy: 'explorer.progress.copy',
  move: 'explorer.progress.move',
  duplicate: 'explorer.progress.duplicate',
  import: 'explorer.progress.import',
  export: 'explorer.progress.download',
} as const satisfies Record<TransferProgress['kind'], MessageKey>;

function Job({
  job,
  remote,
}: {
  readonly job: TransferProgress;
  /** SSH workspace: an import is an upload. */
  readonly remote: boolean;
}): React.JSX.Element {
  const t = useT();
  const titleKey =
    remote && job.kind === 'import' ? 'explorer.progress.upload' : PROGRESS_KEYS[job.kind];
  const locale = useSettings((state) => state.translator.locale);
  const fraction =
    job.totalBytes > 0
      ? job.doneBytes / job.totalBytes
      : job.totalItems > 0
        ? job.doneItems / job.totalItems
        : 0;
  const done = Math.min(job.totalItems, job.doneItems + 1);
  return (
    <div className="explorer-job" role="status">
      <div className="explorer-job__text">
        <span className="explorer-job__title">{t(titleKey, { done, total: job.totalItems })}</span>
        <span className="explorer-job__detail">
          {job.totalBytes > 0
            ? t('explorer.progress.bytes', {
                done: formatBytes(job.doneBytes, locale),
                total: formatBytes(job.totalBytes, locale),
              })
            : job.current || t('explorer.progress.preparing')}
        </span>
      </div>
      <div
        className="explorer-job__bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
      >
        <span style={{ transform: `scaleX(${Math.round(fraction * 1000) / 1000})` }} />
      </div>
      <Button
        variant="ghost"
        className="explorer-job__cancel"
        onClick={() => {
          cancelJob(job.jobId);
        }}
      >
        {t('explorer.progress.cancel')}
      </Button>
    </div>
  );
}

function DropBar({
  hint,
  rootPath,
  rootName,
}: {
  readonly hint: DropHint;
  readonly rootPath: string;
  readonly rootName: string;
}): React.JSX.Element {
  const t = useT();
  const target = hint.target === rootPath ? rootName : basename(hint.target);
  let text: string;
  if (hint.problem === 'intoItself') text = t('explorer.drop.intoItself');
  else if (hint.problem === 'sameFolder') text = t('explorer.drop.sameFolder', { target });
  else if (hint.upload) text = t('explorer.drop.uploadExternal', { target });
  else if (hint.external)
    text = t(
      hint.operation === 'move' ? 'explorer.drop.moveExternal' : 'explorer.drop.copyExternal',
      { target },
    );
  else if (hint.count === 1)
    text = t(hint.operation === 'move' ? 'explorer.drop.moveOne' : 'explorer.drop.copyOne', {
      name: hint.firstName,
      target,
    });
  else
    text = t(hint.operation === 'move' ? 'explorer.drop.move' : 'explorer.drop.copy', {
      count: hint.count,
      target,
    });
  // An upload is a copy whatever is held: no modifier to offer.
  const modifier =
    hint.problem !== null || hint.upload
      ? null
      : hint.external
        ? hint.operation === 'copy'
          ? t('explorer.drop.modifierMove')
          : null
        : hint.operation === 'move'
          ? t('explorer.drop.modifierCopy')
          : t('explorer.drop.modifierMove');
  return (
    <div
      className={`explorer-dropbar${hint.problem === 'intoItself' ? ' explorer-dropbar--invalid' : hint.problem ? ' explorer-dropbar--muted' : ''}`}
      role="status"
    >
      <ExplorerIcon
        name={
          hint.problem === 'intoItself' ? 'blocked' : hint.operation === 'copy' ? 'copy' : 'move'
        }
        size={14}
      />
      <span className="explorer-dropbar__text">{text}</span>
      {modifier && <kbd className="explorer-dropbar__key">{modifier}</kbd>}
    </div>
  );
}

function relocate(workspace: FileWorkspace, root: string): void {
  useWorkspaces.setState((state) => ({
    workspaces: state.workspaces.map((candidate) =>
      candidate.id === workspace.id
        ? {
            ...candidate,
            root,
            // A name that simply mirrored the folder follows the rename.
            name:
              candidate.name === basename(candidate.root ?? workspace.root)
                ? basename(root)
                : candidate.name,
          }
        : candidate,
    ),
  }));
  flushState();
}

function RootBanner({
  workspace,
  tree,
  terminal,
}: {
  readonly workspace: FileWorkspace;
  readonly tree: WorkspaceTree;
  /** A terminal folder: the folder is the shell's, so nothing to relocate or close. */
  readonly terminal: boolean;
}): React.JSX.Element | null {
  const t = useT();
  const home = useAppInfo().userHome;
  const { status } = tree;
  if (status.kind === 'ok') return null;
  const message =
    status.kind === 'missing'
      ? t('explorer.root.missing', { path: tildify(tree.root, home) })
      : status.kind === 'moved'
        ? t('explorer.root.moved', { path: tildify(status.path, home) })
        : t('explorer.root.unavailable', { message: status.message });
  return (
    <div className="explorer-banner" role="alert">
      <ExplorerIcon name="warning" size={16} className="explorer-banner__icon" />
      <p className="explorer-banner__text">{message}</p>
      <div className="explorer-banner__actions">
        {status.kind === 'moved' && !terminal && (
          <Button
            variant="primary"
            onClick={() => {
              relocate(workspace, status.path);
            }}
          >
            {t('explorer.root.follow')}
          </Button>
        )}
        {status.kind === 'missing' && !terminal && (
          <Button
            variant="primary"
            onClick={() => {
              call(bridge.workspaces.pickFolder())
                .then((picked) => {
                  if (picked) relocate(workspace, picked);
                })
                .catch((error: unknown) => {
                  logWarning('picking a folder failed', error);
                });
            }}
          >
            {t('explorer.root.locate')}
          </Button>
        )}
        {status.kind === 'error' && (
          <Button
            variant="primary"
            onClick={() => {
              void openTree(workspace);
            }}
          >
            {t('explorer.root.retry')}
          </Button>
        )}
        {!terminal && (
          <Button
            onClick={() => {
              void closeWorkspace(workspace.id);
            }}
          >
            {t('explorer.root.close')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Splits `path` below `root` into its folder names (empty for the root itself). */
function crumbsOf(root: string, path: string): string[] {
  if (path === root || !path.startsWith(`${root}/`)) return [];
  return path.slice(root.length + 1).split('/');
}

/**
 * The explorer's foot (docs/DESIGN.md › Explorer): where the cursor is, as crumbs below the
 * workspace folder, and how many items its folder holds — or how many are selected.
 */
function ExplorerFooter({
  workspace,
  tree,
}: {
  readonly workspace: FileWorkspace;
  readonly tree: WorkspaceTree;
}): React.JSX.Element {
  const t = useT();
  const cursor = useView(workspace.id, (view) => view.cursor);
  const selected = useView(workspace.id, (view) => view.selection.length);
  const path = cursor ?? workspace.root;
  const crumbs = crumbsOf(workspace.root, path);
  const listing = tree.listings.get(path)?.entries ? path : path.slice(0, path.lastIndexOf('/'));
  const count = tree.listings.get(listing)?.entries?.length ?? null;
  return (
    <div className="explorer-footer" role="status" aria-label={t('explorer.footer.label')}>
      <span className="explorer-footer__path" title={path}>
        <span className={crumbs.length === 0 ? 'explorer-footer__crumb--last' : undefined}>
          {basename(workspace.root)}
        </span>
        {crumbs.map((crumb, index) => (
          <span
            key={`${index}:${crumb}`}
            className={index === crumbs.length - 1 ? 'explorer-footer__crumb--last' : undefined}
          >
            <span className="explorer-footer__sep" aria-hidden="true">
              ›
            </span>
            {crumb}
          </span>
        ))}
      </span>
      <span className="explorer-footer__count">
        {selected > 1
          ? t('explorer.footer.selected', { count: selected })
          : count !== null
            ? t('explorer.footer.items', { count })
            : ''}
      </span>
    </div>
  );
}

function WorkspaceExplorer({
  workspace,
  terminal = false,
  note,
}: {
  readonly workspace: FileWorkspace;
  /** The folder of a terminal-only workspace's terminal (TerminalExplorer). */
  readonly terminal?: boolean;
  /** Shown below the folder's name. */
  readonly note?: React.ReactNode;
}): React.JSX.Element {
  const t = useT();
  const tree = useExplorer((state) => state.trees[workspace.id]);
  const filter = useView(workspace.id, (view) => view.filter);
  const jobs = useExplorer((state) => state.jobs);
  const dropHint = useExplorer((state) => state.drop);
  const gitMissing = useExplorer((state) => state.git[workspace.id]?.snapshot.gitMissing === true);
  const rows = useRows(workspace.id);

  const { kind } = workspace;
  useEffect(() => {
    let alive = true;
    void openTree({ id: workspace.id, root: workspace.root, kind });
    call(bridge.explorer.watch(workspace.id))
      .then((status) => {
        if (alive && status.kind !== 'ok') setRootStatus(workspace.id, status);
      })
      .catch((error: unknown) => {
        logWarning('watching the workspace failed', error);
      });
    call(bridge.explorer.git(workspace.id))
      .then((snapshot) => {
        if (alive) setGit(workspace.id, snapshot);
      })
      .catch((error: unknown) => {
        logWarning('git status failed', error);
      });
    return () => {
      alive = false;
      bridge.explorer.unwatch(workspace.id);
    };
  }, [workspace.id, workspace.root, kind]);

  const rootListing = tree?.listings.get(workspace.root);
  const loaded = rootListing?.entries !== undefined;
  const healthy = tree?.status.kind === 'ok';
  return (
    <>
      <div className="explorer-filter">
        <ExplorerIcon name="filter" size={13} className="explorer-filter__icon" />
        <input
          className="explorer-filter__input"
          type="search"
          value={filter}
          placeholder={t('explorer.filter.placeholder')}
          aria-label={t('explorer.filter.label')}
          spellCheck={false}
          onChange={(event) => {
            setFilter(workspace.id, event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              if (filter) setFilter(workspace.id, '');
              else document.querySelector<HTMLElement>('[data-explorer] .explorer-tree')?.focus();
            } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
              event.preventDefault();
              document.querySelector<HTMLElement>('[data-explorer] .explorer-tree')?.focus();
            }
          }}
        />
        {filter && (
          <IconButton
            size="sm"
            icon="close"
            label={t('explorer.filter.clear')}
            onClick={() => {
              setFilter(workspace.id, '');
            }}
          />
        )}
      </div>
      <div className="explorer-root" title={workspace.root}>
        <span className="explorer-root__name">{basename(workspace.root)}</span>
        <GitBadge workspaceId={workspace.id} />
      </div>
      {gitMissing && workspace.kind === 'ssh' && (
        <p className="explorer-note" data-explorer-note="git-missing">
          {t('ssh.remote.gitMissing', { host: workspace.sshHost ?? workspace.name })}
        </p>
      )}
      {note}
      {tree && <RootBanner workspace={workspace} tree={tree} terminal={terminal} />}
      {tree && healthy && (
        <div className="explorer-body">
          <Tree workspace={workspace} tree={tree} />
          {loaded && rows.length === 0 && (
            <div className="explorer-empty">
              {filter ? (
                <p>{t('explorer.filter.noMatches', { text: filter })}</p>
              ) : (
                <>
                  <p>{t('explorer.empty.folder')}</p>
                  <Button
                    icon="plus"
                    onClick={() => {
                      startCreate('file');
                    }}
                  >
                    {t('explorer.empty.newFile')}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {/*
        Running copies and moves get a row of their own below the tree: they never cover the
        filter or the rows (and the rows above never move when one starts).
      */}
      {Object.keys(jobs).length > 0 && (
        <div className="explorer-jobs">
          {Object.values(jobs).map((job) => (
            <Job key={job.jobId} job={job} remote={workspace.kind === 'ssh'} />
          ))}
        </div>
      )}
      {tree && healthy && <ExplorerFooter workspace={workspace} tree={tree} />}
      {/* The drop hint floats above the filter: the rows under the pointer never shift. */}
      {dropHint !== null && (
        <div className="explorer-overlays">
          <DropBar hint={dropHint} rootPath={workspace.root} rootName={workspace.name} />
        </div>
      )}
    </>
  );
}

export function ExplorerView(): React.JSX.Element {
  const t = useT();
  const workspace = useWorkspaces((state) => activeWorkspace(state));
  if (!workspace) {
    return (
      <div className="explorer-empty explorer-empty--page">
        <ExplorerIcon name="folder" size={22} />
        <p>{t('explorer.empty.noWorkspace')}</p>
        <Button
          onClick={() => {
            void openFolderAsWorkspace();
          }}
        >
          {t('explorer.empty.openFolder')}
        </Button>
      </div>
    );
  }
  if (!isFileWorkspace(workspace))
    return <TerminalExplorer key={workspace.id} workspace={workspace} />;
  return <WorkspaceExplorer key={workspace.id} workspace={workspace} />;
}

/**
 * A terminal-only workspace (loose terminals, recovered sessions) has no folder of its own: its
 * explorer shows the folder of the active terminal once main has confirmed the shell is there
 * (./terminalFolder), and otherwise says why it shows none.
 */
function TerminalExplorer({ workspace }: { readonly workspace: Workspace }): React.JSX.Element {
  const t = useT();
  const key = useSessions(() => activeTerminalKey(workspace));
  const folder = useTerminalFolders((state) => state.folders[workspace.id]);
  useEffect(() => {
    void syncTerminalFolder(workspace.id);
  }, [workspace.id, workspace.sshHost, key]);
  const root = folder?.kind === 'ok' ? folder.root : null;
  // Shown like a local workspace rooted there; every action still names the real workspace.
  const view: FileWorkspace | null =
    root === null ? null : { ...workspace, kind: 'local', root, name: basename(root) };
  if (view === null) return <TerminalFolderNote workspace={workspace} folder={folder} />;
  return (
    <WorkspaceExplorer
      workspace={view}
      terminal
      note={
        <div className="explorer-terminal-note" data-explorer-terminal="ok">
          <span className="explorer-terminal-note__text">{t('explorer.terminal.following')}</span>
          {workspace.kind === 'terminals' && workspace.activeTabId !== null && (
            <Button
              variant="ghost"
              className="explorer-terminal-note__action"
              onClick={() => {
                if (workspace.activeTabId !== null) void adoptLooseTerminal(workspace.activeTabId);
              }}
            >
              {t('explorer.empty.looseAction')}
            </Button>
          )}
        </div>
      }
    />
  );
}

/** Why a terminal-only workspace's explorer shows no files, and what can be done about it. */
function TerminalFolderNote({
  workspace,
  folder,
}: {
  readonly workspace: Workspace;
  readonly folder: TerminalFolder | undefined;
}): React.JSX.Element {
  const t = useT();
  const kind = folder?.kind ?? 'pending';
  const path = folder && 'target' in folder ? tildify(folder.target.cwd, userHome()) : null;
  let message: string;
  let action: { label: string; run: () => void } | null = null;
  const retry = {
    label: t('explorer.root.retry'),
    run: () => {
      void syncTerminalFolder(workspace.id, { force: true });
    },
  };
  switch (folder?.kind) {
    case undefined:
    case 'pending':
    case 'ok':
      message = t('explorer.loading');
      break;
    case 'none':
      message = t('explorer.terminal.unknown');
      break;
    case 'remote':
      message = t('explorer.terminal.remote', { host: workspace.sshHost ?? workspace.name });
      action = {
        label: t('explorer.terminal.remoteAction'),
        run: () => {
          runCommand('workspace.addSsh');
        },
      };
      break;
    case 'broad':
      message = t(`explorer.terminal.broad.${folder.reason}`);
      action = {
        label: t('explorer.terminal.broadAction'),
        run: () => {
          void syncTerminalFolder(workspace.id, { force: true, allowBroad: true });
        },
      };
      break;
    case 'unavailable':
      message =
        folder.reason === 'error'
          ? t('explorer.terminal.error', { message: folder.message ?? '' })
          : t(`explorer.terminal.${folder.reason}`);
      action = folder.reason === 'ended' ? null : retry;
      break;
  }
  return (
    <div className="explorer-empty explorer-empty--page" data-explorer-terminal={kind}>
      <ExplorerIcon name="folder" size={22} />
      <p>{message}</p>
      {folder?.kind === 'broad' && <p>{t('explorer.terminal.broadDetail')}</p>}
      {path !== null && folder?.kind !== 'pending' && (
        <p className="explorer-empty__path" title={path}>
          {path}
        </p>
      )}
      {action && <Button onClick={action.run}>{action.label}</Button>}
    </div>
  );
}
