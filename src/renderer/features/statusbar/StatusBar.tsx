import { useShallow } from 'zustand/react/shallow';
import { findPane } from '@shared/layout';
import { useAppInfo } from '../../app/appInfo';
import { EditorStatus } from '../editor/EditorStatus';
import { isSameOrInside } from '@shared/explorer/paths';
import { capabilitiesFor } from '@shared/host/capabilities';
import { fileRootOf, type Workspace } from '@shared/state/schema';
import { t as translate, useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { userMessage } from '../../workbench/errors';
import { useExplorer } from '../explorer/store';
import { openMenus } from '../../workbench/contextMenus';
import { reportError } from '../../workbench/report';
import { GitBadge } from '../explorer/GitBadge';
import { AgentBadge } from '../agents/AgentBadge';
import { AttentionButton } from '../agents/AttentionList';
import { UsageStatusItem } from '../usage/UsageStatusItem';
import { useSessions } from '../../store/sessions';
import { SshStatusItem } from '../ssh/indicators';
import { activeTab, useWorkspaces } from '../../store/workspace';
import { tildify } from '../../workbench/paths';
import './statusbar.css';

/** A path that gives way in the middle: "~/…/parent/folder" keeps the folder readable. */
function MiddlePath({ path }: { readonly path: string }): React.JSX.Element {
  const cut = path.lastIndexOf('/', path.length - 2);
  if (cut <= 0) return <span className="status-bar__path-tail">{path}</span>;
  return (
    <>
      <span className="status-bar__path-head">{path.slice(0, cut)}</span>
      <span className="status-bar__path-tail">{path.slice(cut)}</span>
    </>
  );
}

function copyText(text: string): void {
  bridge.system.writeClipboard(text);
}

/** Right-click on the working directory: copy it, reveal it in Finder or in the explorer. */
function showCwdMenu(workspace: Workspace, cwd: string): void {
  // Finder only for folders main may reveal: inside a local workspace's root.
  const root = fileRootOf(workspace);
  const local =
    capabilitiesFor(workspace.kind).revealInFinder && root !== null && isSameOrInside(cwd, root);
  void openMenus().then(({ popupMenu }) =>
    popupMenu([
      { id: 'copy', label: translate('shell.statusBar.copyPath'), run: () => copyText(cwd) },
      ...(local
        ? [
            {
              id: 'finder',
              label: translate('shell.statusBar.revealInFinder'),
              run: () => {
                call(bridge.workspaces.revealInFinder(cwd)).catch((error: unknown) => {
                  reportError(
                    'notices.openFailed',
                    { target: cwd, message: userMessage(error) },
                    error,
                  );
                });
              },
            },
          ]
        : []),
      'explorer.revealCwd',
    ]),
  );
}

/**
 * Bottom bar: workspace and branch · cwd · the terminal's process (with a dot for its session
 * state) and agent | editor position · attention · last command status.
 */
export function StatusBar(): React.JSX.Element {
  const t = useT();
  const { userHome } = useAppInfo();
  // Shallow comparison: activeTab() builds a new wrapper object on every call.
  const location = useWorkspaces(useShallow((state) => activeTab(state)));
  const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  const sessionId = item?.type === 'terminal' ? item.props.sessionId : null;
  const info = useSessions((state) => (sessionId ? state.infos[sessionId] : undefined));
  const branch = useExplorer((state) =>
    location ? state.git[location.workspace.id]?.snapshot.branch : undefined,
  );
  const cwd = info?.cwd ?? (item?.type === 'terminal' ? item.props.cwd : null);
  const failed =
    info?.lastCommandExit !== null &&
    info?.lastCommandExit !== undefined &&
    info.lastCommandExit !== 0;
  // An SSH terminal's remote foreground is unknown (main reports null): show no process then.
  const process = info?.foreground ?? null;
  const running = info?.status === 'running';
  return (
    <footer className="status-bar" aria-label={t('shell.statusBar.label')}>
      {location && (
        <span className="status-bar__item status-bar__workspace">
          <span
            className="status-bar__dot"
            style={{ background: `var(--workspace-${location.workspace.color})` }}
            aria-hidden="true"
          />
          {location.workspace.name}
        </span>
      )}
      {location && branch && (
        <span
          className="status-bar__item status-bar__branch"
          onContextMenu={(event) => {
            event.preventDefault();
            void openMenus().then(({ popupMenu }) =>
              popupMenu([
                {
                  id: 'branch',
                  label: translate('shell.statusBar.copyBranch'),
                  run: () => {
                    copyText(branch);
                  },
                },
              ]),
            );
          }}
        >
          <GitBadge workspaceId={location.workspace.id} />
        </span>
      )}
      {cwd && location && (
        <span
          className="status-bar__item status-bar__cwd"
          title={cwd}
          onContextMenu={(event) => {
            event.preventDefault();
            showCwdMenu(location.workspace, cwd);
          }}
        >
          <MiddlePath path={tildify(cwd, userHome)} />
        </span>
      )}
      {info && process && (
        <span
          className="status-bar__item status-bar__process"
          data-session-status={info.status}
          title={
            running
              ? t('shell.statusBar.session.running', { process })
              : t('shell.statusBar.session.exited', { process })
          }
        >
          <span
            className={`status-bar__state status-bar__state--${running ? 'running' : 'exited'}`}
            aria-hidden="true"
          />
          {process}
          <span className="visually-hidden">
            {running
              ? t('shell.statusBar.session.runningShort')
              : t('shell.statusBar.session.exitedShort')}
          </span>
        </span>
      )}
      {sessionId && <AgentBadge sessionId={sessionId} variant="status" />}
      <span className="status-bar__spacer" />
      {location && <SshStatusItem workspace={location.workspace} />}
      {(item?.type === 'editor' || item?.type === 'preview') && <EditorStatus itemId={item.id} />}
      <UsageStatusItem />
      <AttentionButton placement="status" />
      {failed && (
        <span className="status-bar__item status-bar__item--danger">
          {t('terminal.lastCommandFailed', { code: info.lastCommandExit })}
        </span>
      )}
    </footer>
  );
}
