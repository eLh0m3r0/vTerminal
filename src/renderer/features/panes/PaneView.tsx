import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import type { PaneItem } from '@shared/items';
import type { DropZone, PaneNode } from '@shared/layout';
import type { Workspace } from '@shared/state/schema';
import { IconButton } from '../../components/Button';
import { ErrorBoundary } from '../../components/ErrorBoundary';
import { RegionFailed } from '../../components/Region';
import { Icon } from '../../components/Icon';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { definitionFor } from '../../items/registry';
import { recordPaneFocus } from '../../store/ui';
import {
  activateItem,
  focusPane,
  moveItemTo,
  movePaneTo,
  useWorkspaces,
} from '../../store/workspace';
import { closeItem } from '../../workbench/actions';
import { openMenus } from '../../workbench/contextMenus';
import '../../components/toolbar.css';
import { filesBridge } from '../../ipc';
import {
  activeDrag,
  dropFiles,
  endDrag,
  isExternalFileDrag,
  startDrag,
  type DragPayload,
} from './dnd';
import { useSshDropHint } from '../ssh/terminalDrop';
import { AgentBadge } from '../agents/AgentBadge';
import { useSessionAgent } from '../agents/store';
import { useSettings } from '../../store/settings';
import { paneHeaderHidden, useTabBarShown } from '../tabs/tabBarShown';
import { dropZoneAt, zoneRect } from './dropZone';
import { ItemControls } from './PaneActions';
import { splitTitle } from './titles';

export interface PaneViewProps {
  readonly pane: PaneNode;
  readonly tabId: string;
  readonly workspace: Workspace;
  readonly active: boolean;
  readonly multiplePanes: boolean;
}

function shortcut(commandId: string): string | undefined {
  const binding = keybindingFor(commandId);
  return binding ? formatKeybinding(binding) : undefined;
}

/** Dot after the title of an item with unsaved changes. */
function ModifiedMark({ item }: { readonly item: PaneItem }): React.JSX.Element | null {
  const t = useT();
  const useModified = definitionFor(item).useModified ?? noModified;
  if (!useModified(item)) return null;
  return <span className="pane-header__modified" role="img" aria-label={t('panes.modified')} />;
}
const noModified = (): boolean => false;

function TruncatedTitle({
  title,
  className,
}: {
  readonly title: string;
  readonly className: string;
}): React.JSX.Element {
  const { stem, extension, suffix } = splitTitle(title);
  return (
    <span className={className} title={title}>
      {/* A stem of a character or two never truncates (no "b  .txt" gap, QA B5). */}
      <span className={`pane-title__stem${stem.length <= 2 ? ' pane-title__stem--short' : ''}`}>
        {stem}
      </span>
      {extension && <span className="pane-title__extension">{extension}</span>}
      {suffix && <span className="pane-title__suffix">{suffix}</span>}
    </span>
  );
}

function ItemTitle({ item }: { readonly item: PaneItem }): React.JSX.Element {
  const definition = definitionFor(item);
  const title = definition.useTitle(item);
  const preview = definition.isPreview?.(item) ?? false;
  return (
    <>
      <Icon name={definition.icon} size={14} className="pane-header__icon" />
      <TruncatedTitle
        title={title}
        className={`pane-header__title${preview ? ' pane-header__title--preview' : ''}`}
      />
      <ModifiedMark item={item} />
    </>
  );
}

interface Fade {
  readonly start: boolean;
  readonly end: boolean;
}

/** Which edges of the item-tab strip have more tabs behind them. */
function measureFade(
  element: HTMLElement | null,
  set: (update: (current: Fade) => Fade) => void,
): void {
  if (!element) return;
  const start = element.scrollLeft > 1;
  const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
  set((current) => (current.start === start && current.end === end ? current : { start, end }));
}

function revealSelected(
  element: HTMLElement | null,
  set: (update: (current: Fade) => Fade) => void,
): void {
  element
    ?.querySelector<HTMLElement>('[aria-selected="true"]')
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  measureFade(element, set);
}

/**
 * The item tabs of a pane: they keep a readable minimum width and the strip scrolls sideways,
 * fading out at an edge with more tabs behind it; the selected tab is scrolled into view.
 */
function ItemTabs({
  pane,
  tabId,
}: {
  readonly pane: PaneNode;
  readonly tabId: string;
}): React.JSX.Element {
  const strip = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState<Fade>({ start: false, end: false });
  const update = (): void => {
    measureFade(strip.current, setFade);
  };
  useLayoutEffect(() => {
    revealSelected(strip.current, setFade);
  }, [pane.activeItemId, pane.items.length]);
  useEffect(() => {
    const element = strip.current;
    if (!element) return undefined;
    // The pane got narrower or wider: keep the selected tab in view.
    const observer = new ResizeObserver(() => {
      revealSelected(element, setFade);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div
      ref={strip}
      className="pane-header__tabs"
      role="tablist"
      data-fade-start={fade.start ? 'true' : undefined}
      data-fade-end={fade.end ? 'true' : undefined}
      onScroll={update}
      onWheel={(event) => {
        // A vertical wheel scrolls the strip sideways.
        if (event.deltaX === 0 && strip.current) strip.current.scrollLeft += event.deltaY;
      }}
    >
      {pane.items.map((item) => (
        <ItemTab key={item.id} item={item} pane={pane} tabId={tabId} />
      ))}
    </div>
  );
}

function ItemTab({
  item,
  pane,
  tabId,
}: {
  readonly item: PaneItem;
  readonly pane: PaneNode;
  readonly tabId: string;
}): React.JSX.Element {
  const t = useT();
  const definition = definitionFor(item);
  const title = definition.useTitle(item);
  const selected = item.id === pane.activeItemId;
  return (
    <div
      className="pane-tab"
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      draggable
      onDragStart={(event) => {
        event.stopPropagation();
        startDrag(event, { kind: 'item', tabId, itemId: item.id, single: pane.items.length === 1 });
      }}
      onDragEnd={endDrag}
      onClick={() => {
        activateItem(tabId, pane.id, item.id);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) void closeItem(item.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void openMenus().then((menus) => menus.showItemMenu(tabId, pane.id, item.id));
      }}
    >
      <Icon name={definition.icon} size={13} className="pane-header__icon" />
      <TruncatedTitle
        title={title}
        className={`pane-tab__title${definition.isPreview?.(item) ? ' pane-header__title--preview' : ''}`}
      />
      <ModifiedMark item={item} />
      <IconButton
        size="sm"
        icon="close"
        className="pane-tab__close"
        label={t('panes.closeItem', { title })}
        onClick={(event) => {
          event.stopPropagation();
          void closeItem(item.id);
        }}
      />
    </div>
  );
}

function canDrop(
  payload: DragPayload | null,
  tabId: string,
  paneId: string,
  zone: DropZone,
  externalFiles = false,
): boolean {
  if (externalFiles || payload?.kind === 'files') return true;
  if (!payload || !('tabId' in payload) || payload.tabId !== tabId) return false;
  if (payload.kind === 'item') return true;
  if (payload.kind === 'pane') return payload.paneId !== paneId || zone !== 'center';
  return false;
}

export function PaneView({
  pane,
  tabId,
  workspace,
  active,
  multiplePanes,
}: PaneViewProps): React.JSX.Element {
  const t = useT();
  const [zone, setZone] = useState<DropZone | null>(null);
  const zoomed = useWorkspaces((state) => {
    const tab = state.workspaces
      .find((w) => w.id === workspace.id)
      ?.tabs.find((candidate) => candidate.id === tabId);
    return tab?.zoomedPaneId === pane.id;
  });
  const activeItem = pane.items.find((item) => item.id === pane.activeItemId) ?? pane.items[0];
  const definition = activeItem ? definitionFor(activeItem) : null;
  const View = definition?.component;
  const sessionId = activeItem?.type === 'terminal' ? activeItem.props.sessionId : null;
  const agentState = useSessionAgent(sessionId)?.state;
  const waitingHighlight = useSettings((state) => state.values['agents.paneHighlight']);
  const headerMode = useSettings((state) => state.values['appearance.paneHeader']);
  const tabBarShown = useTabBarShown();
  // Alone in its tab with one item: the tab names it and the tab bar holds its controls.
  const headerless = paneHeaderHidden({
    mode: headerMode,
    tabBarShown,
    panes: multiplePanes ? 2 : 1,
    items: pane.items.length,
    zoomed,
  });

  const focus = (): void => {
    focusPane(tabId, pane.id);
    recordPaneFocus(tabId, pane.id);
  };

  // SSH workspaces: local files dropped from Finder cannot be used here (hint, upload via the
  // explorer); this comes before the pane's own file drops so it always takes precedence.
  const sshHint = useSshDropHint(workspace, activeItem?.type === 'terminal');

  const onDragOver = (event: React.DragEvent<HTMLElement>): void => {
    if (workspace.kind === 'ssh' && isExternalFileDrag(event)) {
      sshHint.handlers.onDragOver?.(event);
      return;
    }
    const payload = activeDrag();
    const rect = event.currentTarget.getBoundingClientRect();
    const next = dropZoneAt(rect, event.clientX, event.clientY);
    const external = isExternalFileDrag(event);
    if (!canDrop(payload, tabId, pane.id, next, external)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = external || payload?.kind === 'files' ? 'copy' : 'move';
    if (next !== zone) setZone(next);
  };

  const onDrop = (event: React.DragEvent<HTMLElement>): void => {
    if (workspace.kind === 'ssh' && isExternalFileDrag(event)) {
      setZone(null);
      sshHint.handlers.onDrop?.(event);
      return;
    }
    const payload = activeDrag();
    const target = zone;
    const external = isExternalFileDrag(event);
    setZone(null);
    endDrag();
    if (target === null || !canDrop(payload, tabId, pane.id, target, external)) return;
    event.preventDefault();
    event.stopPropagation();
    if (external || payload?.kind === 'files') {
      dropFiles({
        tabId,
        paneId: pane.id,
        zone: target,
        paths:
          payload?.kind === 'files'
            ? payload.paths
            : [...event.dataTransfer.files]
                .map((file) => filesBridge.pathForFile(file))
                .filter((path) => path !== ''),
        source: payload?.kind === 'files' ? { workspaceId: payload.workspaceId } : null,
      });
    } else if (payload?.kind === 'item')
      moveItemTo(tabId, payload.itemId, { paneId: pane.id, zone: target });
    else if (payload?.kind === 'pane')
      movePaneTo(tabId, payload.paneId, { paneId: pane.id, zone: target });
  };

  const filesDrag = zone !== null && (activeDrag() === null || activeDrag()?.kind === 'files');
  const zoneLabels: Record<DropZone, string> = {
    center: !filesDrag
      ? t('panes.dropCenter')
      : activeItem?.type === 'terminal'
        ? t('panes.dropInsertPath')
        : t('panes.dropOpenHere'),
    left: t('panes.dropLeft'),
    right: t('panes.dropRight'),
    top: t('panes.dropTop'),
    bottom: t('panes.dropBottom'),
  };

  return (
    <section
      className={`pane${active && multiplePanes ? ' pane--active' : ''}`}
      data-pane={pane.id}
      data-active={active ? 'true' : undefined}
      data-agent-state={agentState}
      data-agent-highlight={
        agentState === 'waiting' && waitingHighlight !== 'none' ? waitingHighlight : undefined
      }
      data-solo={!multiplePanes && pane.items.length <= 1 ? 'true' : undefined}
      data-header={headerless ? 'none' : undefined}
      aria-label={activeItem ? undefined : t('panes.areaLabel')}
      onPointerDownCapture={focus}
      onFocusCapture={focus}
      onDragOverCapture={onDragOver}
      onDragLeave={(event) => {
        sshHint.handlers.onDragLeave?.(event);
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setZone(null);
      }}
      onDropCapture={onDrop}
    >
      {!headerless && (
        <header
          className="pane-header"
          draggable
          onDragStart={(event) => {
            startDrag(event, { kind: 'pane', tabId, paneId: pane.id });
          }}
          onDragEnd={endDrag}
          onDoubleClick={() => {
            runCommand('pane.toggleZoom');
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            if (activeItem)
              void openMenus().then((menus) => menus.showItemMenu(tabId, pane.id, activeItem.id));
          }}
        >
          {pane.items.length > 1 ? (
            <ItemTabs pane={pane} tabId={tabId} />
          ) : (
            activeItem && (
              <div className="pane-header__single">
                <ItemTitle key={activeItem.id} item={activeItem} />
              </div>
            )
          )}
          {sessionId && <AgentBadge sessionId={sessionId} />}
          {activeItem && <ItemControls item={activeItem} />}
          {zoomed && <span className="pane-header__badge">{t('panes.zoomed')}</span>}
          {/* Split and zoom live at the end of the tab bar; a pane keeps its menu and close. */}
          <div className="pane-header__actions">
            {activeItem && (
              <IconButton
                size="sm"
                icon="more"
                label={t('panes.actions')}
                onClick={() => {
                  void openMenus().then((menus) =>
                    menus.showItemMenu(tabId, pane.id, activeItem.id),
                  );
                }}
              />
            )}
            {activeItem && (
              <IconButton
                size="sm"
                icon="close"
                label={t('commands.item.close')}
                {...(shortcut('item.close') ? { shortcut: shortcut('item.close') } : {})}
                onClick={() => {
                  void closeItem(activeItem.id);
                }}
              />
            )}
          </div>
        </header>
      )}
      <div className="pane__body">
        {activeItem && View && (
          <ErrorBoundary
            key={activeItem.id}
            name="item view"
            fallback={(retry) => <RegionFailed retry={retry} message={t('panes.itemFailed')} />}
          >
            <Suspense fallback={<div className="pane__message">{t('panes.itemLoading')}</div>}>
              <View
                item={activeItem}
                workspace={workspace}
                tabId={tabId}
                paneId={pane.id}
                visible
                focused={active}
              />
            </Suspense>
          </ErrorBoundary>
        )}
      </div>
      {sshHint.overlay}
      {zone && (
        <div className="drop-zone" style={zoneRect(zone)} aria-hidden="true">
          <span className="drop-zone__label">{zoneLabels[zone]}</span>
        </div>
      )}
    </section>
  );
}
