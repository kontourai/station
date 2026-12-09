import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { isCurrentInboxItem } from '../../views/home/conversation-read-state';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { Button } from '../Button';
import { SearchGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { NewChatAction } from '../NewChatAction';
import { useChatSidebarSlots } from '../project-sidebar/chat-sidebar-slots';
import { ErrorState, FilteredEmpty, SkeletonBlock } from '../state';
import { ChatWorkspaceScope } from './ChatWorkspaceScope';
import { useInboxGroups } from './useInboxGroups';
import {
  INBOX_STATUSES,
  type InboxPanelControllerOptions,
  useInboxPanelController,
} from './useInboxPanelController';
import {
  groupWorkspaceChats,
  WorkspaceChatRow,
  type WorkspaceSideChatInventory,
} from './WorkspaceChatRows';
import './ChatWorkspaceLists.css';

type InboxController = ReturnType<typeof useInboxPanelController>;
const SIDEBAR_PAGE_SIZE = 5;
const NO_ITEMS: HomeWorkItem[] = [];

const loadChatPalette = () =>
  import('./ChatPalette').then(({ ChatPalette }) => ({ default: ChatPalette }));

function SidebarRows({
  rows,
  controller,
  activeChatSessionId,
  workFacts,
}: {
  rows: ReturnType<typeof groupWorkspaceChats>[number]['rows'];
  controller: InboxController;
  activeChatSessionId: string | null;
  workFacts: InboxPanelControllerOptions['workFacts'];
}) {
  const [count, setCount] = useState(SIDEBAR_PAGE_SIZE);
  const visibleIds = new Set(rows.slice(0, count).map(({ item }) => item.id));
  const current = rows.find(({ item }) =>
    isCurrentInboxItem(item, activeChatSessionId),
  );
  if (current) {
    visibleIds.add(current.item.id);
    if (current.sideChatParent) visibleIds.add(current.sideChatParent.id);
  }
  const visible = rows.filter(
    ({ item, sideChatParent }) =>
      visibleIds.has(item.id) ||
      (sideChatParent && visibleIds.has(sideChatParent.id)),
  );
  return (
    <>
      {visible.map(({ item, snoozed, sideChatParent }) => (
        <WorkspaceChatRow
          key={item.id}
          item={item}
          snoozed={snoozed}
          sideChatParent={sideChatParent}
          activeChatSessionId={activeChatSessionId}
          now={controller.now}
          workFacts={workFacts}
          onActivate={controller.rowActions.onActivate}
        />
      ))}
      {rows.length > visible.length && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setCount(count + SIDEBAR_PAGE_SIZE)}
        >
          Show more
        </Button>
      )}
    </>
  );
}

export function ChatWorkspaceLists({
  paletteId,
  paletteOpen,
  anchor,
  isMobile,
  pending,
  loadError,
  retry,
  project,
  activeChatSessionId,
  sideChatInventory,
  onShowPalette,
  onClosePalette,
  onSelectChat,
  onOpenInDock,
  onOpenDockConversation,
  onNewChat,
  onSearchMessages,
  ...options
}: Omit<InboxPanelControllerOptions, 'open' | 'panelRef'> & {
  paletteId: string;
  paletteOpen: boolean;
  anchor: () => HTMLElement | null;
  isMobile: boolean;
  pending: boolean;
  loadError: boolean;
  retry?: () => void;
  project: { slug: string; name: string } | undefined;
  activeChatSessionId: string | null;
  sideChatInventory?: WorkspaceSideChatInventory;
  onShowPalette: (opener: HTMLElement) => void;
  onClosePalette: (restoreFocus: boolean) => void;
  onSelectChat: (item: HomeWorkItem) => void;
  onOpenInDock?: (item: HomeWorkItem) => void;
  onOpenDockConversation?: InboxPanelControllerOptions['onOpenConversation'];
  onNewChat: (
    project: { slug: string | null; name: string },
    trigger?: HTMLButtonElement,
  ) => void;
  onSearchMessages: (query: string) => void;
}) {
  const slots = useChatSidebarSlots();
  const [query, setQuery] = useState('');
  const [openError, setOpenError] = useState<string>();
  const showRows = !isMobile || paletteOpen;
  const controller = useInboxPanelController({
    ...options,
    items: showRows ? options.items : NO_ITEMS,
    open: showRows,
  });
  const groups = useMemo(
    () =>
      groupWorkspaceChats(
        controller.groups,
        controller.scope.projectNames,
        options.workFacts,
        sideChatInventory,
      ),
    [
      controller.groups,
      controller.scope.projectNames,
      options.workFacts,
      sideChatInventory,
    ],
  );
  const search = useInboxGroups(
    paletteOpen && query.trim() ? controller.scope.items : NO_ITEMS,
    controller.now,
    options.workFacts,
    query,
  );
  const matchingGroups = paletteOpen
    ? groupWorkspaceChats(
        query.trim() ? search : controller.unfilteredGroups,
        controller.scope.projectNames,
        options.workFacts,
        sideChatInventory,
      )
    : [];
  const clear = () => {
    controller.cancelActivation();
    setQuery('');
    setOpenError(undefined);
  };
  const close = (restoreFocus: boolean) => {
    clear();
    onClosePalette(restoreFocus);
  };
  const paletteNewChat = () => {
    onNewChat(project ?? { slug: null, name: 'No project' });
    close(false);
  };
  const searchMessages = () => {
    onClosePalette(true);
    onSearchMessages(query.trim());
    clear();
  };
  const activate = (item: HomeWorkItem, dock: boolean) => {
    setOpenError(undefined);
    void controller.activate(item, 'overview', {
      onOpenConversation: dock ? onOpenDockConversation : undefined,
      onOpenFailed: setOpenError,
      onActivated: () => {
        if (dock && onOpenInDock) onOpenInDock(item);
        else onSelectChat(item);
        close(false);
      },
    });
  };
  const rowsProps = {
    controller,
    activeChatSessionId,
    workFacts: options.workFacts,
  };
  const byLocalProject = new Map(
    groups.flatMap((group) =>
      group.localProject ? [[group.localProject, group] as const] : [],
    ),
  );
  const projectSlots = new Set(slots.map(({ name }) => name));
  const ungrouped = groups.filter(
    (group) =>
      !group.localProject || !projectSlots.has(`project:${group.localProject}`),
  );

  return (
    <>
      {!isMobile &&
        slots.map(({ name, element }) => {
          if (name === 'tools') {
            return createPortal(
              <div className="chat-sidebar-toolbar">
                <Button
                  variant="ghost"
                  className="chat-sidebar-toolbar__search"
                  aria-haspopup="dialog"
                  aria-expanded={paletteOpen}
                  aria-controls={paletteOpen ? paletteId : undefined}
                  onClick={(event) => onShowPalette(event.currentTarget)}
                >
                  <SearchGlyph />
                  Search chats
                </Button>
                <div className="chat-sidebar-toolbar__filters">
                  <ChatWorkspaceScope {...controller.scope} />
                  <select
                    className="choice-trigger"
                    aria-label="Chat status"
                    value={controller.statusFilter}
                    onChange={(event) => {
                      const status = INBOX_STATUSES.find(
                        (value) => value === event.target.value,
                      );
                      if (status) controller.setStatusFilter(status);
                    }}
                  >
                    {INBOX_STATUSES.map((status) => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                </div>
                {pending && <SkeletonBlock count={1} label="Loading chats" />}
                {!pending &&
                  !loadError &&
                  groups.length === 0 &&
                  controller.statusFilter !== 'All statuses' && (
                    <FilteredEmpty
                      query=""
                      title="Nothing matches this status"
                      description=""
                      onClear={() => controller.setStatusFilter('All statuses')}
                    />
                  )}
                {loadError && (
                  <ErrorState
                    variant="compact"
                    title="Unable to load chats"
                    action={
                      retry && (
                        <Button size="sm" onClick={retry}>
                          Retry
                        </Button>
                      )
                    }
                  />
                )}
              </div>,
              element,
              name,
            );
          }
          if (name === 'ungrouped') {
            return createPortal(
              ungrouped.map((group) => (
                <section
                  key={group.key}
                  className="chat-sidebar-group"
                  aria-label={group.label}
                >
                  <div className="chat-sidebar-group__heading">
                    {group.label}
                  </div>
                  <SidebarRows {...rowsProps} rows={group.rows} />
                </section>
              )),
              element,
              name,
            );
          }
          if (name.startsWith('start:')) {
            const slug = name.slice('start:'.length);
            const projectName = controller.scope.projectNames.get(slug) ?? slug;
            return createPortal(
              <NewChatAction
                iconOnly
                size="sm"
                className="chat-sidebar-group__new"
                title={`New chat in ${projectName}`}
                aria-label={`New chat in ${projectName}`}
                onClick={(event) =>
                  onNewChat({ slug, name: projectName }, event.currentTarget)
                }
              />,
              element,
              name,
            );
          }
          const group = byLocalProject.get(name.slice('project:'.length));
          return group
            ? createPortal(
                <div className="chat-sidebar-group">
                  <SidebarRows {...rowsProps} rows={group.rows} />
                </div>,
                element,
                name,
              )
            : null;
        })}
      {paletteOpen && (
        <LazyBoundary
          load={loadChatPalette}
          shareAcrossMounts
          pending={null}
          componentProps={{
            id: paletteId,
            anchor,
            groups: matchingGroups,
            scope: controller.scope,
            query,
            onQuery: (value) => {
              controller.cancelActivation();
              setQuery(value);
              setOpenError(undefined);
            },
            now: controller.now,
            workFacts: options.workFacts,
            activeChatSessionId,
            onOpen: activate,
            onClose: () => close(true),
            onNewChat: paletteNewChat,
            onSearchMessages: searchMessages,
            newChatLabel: project ? `New chat in ${project.name}` : 'New chat',
            pending,
            loadError,
            retry,
            openError,
          }}
        />
      )}
    </>
  );
}
