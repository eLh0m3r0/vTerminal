import { useState } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import { findPane, listPanes } from '@shared/layout';
import { Button, IconButton } from '../../components/Button';
import { Icon, type IconName } from '../../components/Icon';
import { keybindingFor } from '../../commands/registry';
import { useT } from '../../i18n';
import { filesBridge } from '../../ipc';
import { runCommand } from '../../commands/registry';
import { activeWorkspace, useWorkspaces } from '../../store/workspace';
import { newTab, openFolderAsWorkspace, terminalHome } from '../../workbench/actions';
import { tildify } from '../../workbench/paths';
import { useAppInfo } from '../../app/appInfo';
import { openAddSshDialog } from '../ssh/store';
import { activeDrag } from './dnd';
import { LayoutView, PANE_MIN_HEIGHT, PANE_MIN_WIDTH, minSizeStyle } from './SplitView';
import { usePaneScroll } from './usePaneScroll';
import './panes.css';

interface EmptyAction {
  readonly label: string;
  readonly icon: IconName;
  readonly commandId: string;
  readonly onAction: () => void;
}

function shortcut(commandId: string): string | null {
  const binding = keybindingFor(commandId);
  return binding ? formatKeybinding(binding) : null;
}

/** Equal-width actions side by side, each with its shortcut, under a short explanation. */
function EmptyState({
  icon,
  title,
  body,
  actions,
  hint,
}: {
  readonly icon: IconName;
  readonly title: string;
  readonly body: string;
  readonly actions: readonly EmptyAction[];
  readonly hint?: string;
}): React.JSX.Element {
  return (
    <div className="empty-state">
      <Icon name={icon} size={24} className="empty-state__icon" />
      <h1 className="empty-state__title">{title}</h1>
      <p className="empty-state__body">{body}</p>
      <div className="empty-state__actions" data-count={actions.length}>
        {actions.map((action, index) => {
          const keys = shortcut(action.commandId);
          return (
            <Button
              key={action.commandId}
              // The accent marks the one primary choice of a screen with several; a single
              // action (an empty workspace) stays a quiet, still visible, secondary button.
              variant={index === 0 && actions.length > 1 ? 'primary' : 'secondary'}
              icon={action.icon}
              className="empty-state__action"
              onClick={action.onAction}
            >
              <span className="empty-state__label">{action.label}</span>
              {keys && (
                <kbd className="empty-state__keys" aria-hidden="true">
                  {keys}
                </kbd>
              )}
            </Button>
          );
        })}
      </div>
      {hint && <p className="empty-state__hint">{hint}</p>}
    </div>
  );
}

function isFolderDrag(event: React.DragEvent): boolean {
  return activeDrag() === null && event.dataTransfer.types.includes('Files');
}

/** No workspace yet: open a folder (button, ⌘O or a folder dropped from Finder) or an SSH host. */
function NoWorkspaces(): React.JSX.Element {
  const t = useT();
  const [dropping, setDropping] = useState(false);
  return (
    <main
      className={`pane-area pane-area--empty${dropping ? ' pane-area--drop' : ''}`}
      aria-label={t('panes.areaLabel')}
      onDragOver={(event) => {
        if (!isFolderDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (!isFolderDrag(event)) return;
        event.preventDefault();
        setDropping(false);
        for (const file of event.dataTransfer.files) {
          const path = filesBridge.pathForFile(file);
          if (path) void openFolderAsWorkspace(path);
        }
      }}
    >
      <EmptyState
        icon="terminal"
        title={t('workspaces.empty.title')}
        body={t('workspaces.empty.body')}
        actions={[
          {
            label: t('workspaces.terminals.new'),
            icon: 'terminal',
            commandId: 'terminal.newLoose',
            onAction: () => {
              runCommand('terminal.newLoose');
            },
          },
          {
            label: t('workspaces.empty.action'),
            icon: 'folder',
            commandId: 'workspace.openFolder',
            onAction: () => {
              void openFolderAsWorkspace();
            },
          },
          {
            label: t('workspaces.empty.ssh'),
            icon: 'layers',
            commandId: 'workspace.addSsh',
            onAction: openAddSshDialog,
          },
        ]}
        hint={t('workspaces.empty.dropHint')}
      />
      {dropping && (
        <div className="drop-zone pane-area__drop" aria-hidden="true">
          <span className="drop-zone__label">{t('workspaces.empty.dropLabel')}</span>
        </div>
      )}
    </main>
  );
}

export function PaneArea(): React.JSX.Element {
  const t = useT();
  const home = useAppInfo().userHome;
  const workspace = useWorkspaces((state) => activeWorkspace(state));
  const tab = workspace?.tabs.find((candidate) => candidate.id === workspace.activeTabId) ?? null;

  if (!workspace) return <NoWorkspaces />;
  if (!tab) {
    return (
      <main className="pane-area pane-area--empty" aria-label={t('panes.areaLabel')}>
        <EmptyState
          icon="terminal"
          title={t('workspaces.noTabs.title', { name: workspace.name })}
          body={t('workspaces.noTabs.body', { path: tildify(terminalHome(workspace, home), home) })}
          actions={[
            {
              label: t('workspaces.noTabs.action'),
              icon: 'plus',
              commandId: 'tab.new',
              onAction: () => {
                newTab(workspace.id);
              },
            },
          ]}
        />
      </main>
    );
  }
  const zoomed = tab.zoomedPaneId !== undefined ? findPane(tab.layout, tab.zoomedPaneId) : null;
  const root = zoomed ?? tab.layout;
  const multiplePanes = listPanes(tab.layout).length > 1;
  return (
    <main className="pane-area" aria-label={t('panes.areaLabel')} data-tab={tab.id}>
      <PaneScroller layoutKey={root} activePaneId={tab.activePaneId}>
        {/* Panes never shrink below their minimum: past it the pane area scrolls. */}
        <div className="pane-area__canvas" style={minSizeStyle(root)}>
          <LayoutView
            key={tab.id}
            node={root}
            tabId={tab.id}
            workspace={workspace}
            activePaneId={tab.activePaneId}
            multiplePanes={multiplePanes && zoomed === null}
          />
        </div>
      </PaneScroller>
    </main>
  );
}

/**
 * The scrolling part of the pane area (QA Q3): the active pane is always fully in view; while
 * panes are hidden past an edge, that edge has a shadow and a button that scrolls to them.
 */
function PaneScroller({
  layoutKey,
  activePaneId,
  children,
}: {
  readonly layoutKey: unknown;
  readonly activePaneId: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const t = useT();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const edges = usePaneScroll(scroller, activePaneId, layoutKey);
  const scrollBy = (dx: number, dy: number): void => {
    scroller?.scrollBy({ left: dx, top: dy, behavior: 'smooth' });
  };
  const step = (): number => Math.max(PANE_MIN_WIDTH, (scroller?.clientWidth ?? 0) * 0.6);
  const stepY = (): number => Math.max(PANE_MIN_HEIGHT, (scroller?.clientHeight ?? 0) * 0.6);
  return (
    <>
      <div
        ref={setScroller}
        className="pane-area__scroller"
        data-hidden-left={edges.left || undefined}
        data-hidden-right={edges.right || undefined}
        data-hidden-top={edges.top || undefined}
        data-hidden-bottom={edges.bottom || undefined}
      >
        {children}
      </div>
      {edges.left && <div className="pane-area__shadow pane-area__shadow--left" />}
      {edges.right && <div className="pane-area__shadow pane-area__shadow--right" />}
      {edges.top && <div className="pane-area__shadow pane-area__shadow--top" />}
      {edges.bottom && <div className="pane-area__shadow pane-area__shadow--bottom" />}
      {edges.left && (
        <IconButton
          size="sm"
          icon="chevronLeft"
          className="pane-area__more pane-area__more--left"
          label={t('panes.morePanes.left')}
          onClick={() => {
            scrollBy(-step(), 0);
          }}
        />
      )}
      {edges.right && (
        <IconButton
          size="sm"
          icon="chevronRight"
          className="pane-area__more pane-area__more--right"
          label={t('panes.morePanes.right')}
          onClick={() => {
            scrollBy(step(), 0);
          }}
        />
      )}
      {edges.top && (
        <IconButton
          size="sm"
          icon="chevronUp"
          className="pane-area__more pane-area__more--top"
          label={t('panes.morePanes.up')}
          onClick={() => {
            scrollBy(0, -stepY());
          }}
        />
      )}
      {edges.bottom && (
        <IconButton
          size="sm"
          icon="chevronDown"
          className="pane-area__more pane-area__more--bottom"
          label={t('panes.morePanes.down')}
          onClick={() => {
            scrollBy(0, stepY());
          }}
        />
      )}
    </>
  );
}
