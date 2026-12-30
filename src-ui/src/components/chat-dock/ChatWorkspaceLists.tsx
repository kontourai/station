import { useState } from 'react';
import type { HomeWorkItem } from '../../views/home/home-view-model';
import { LazyBoundary } from '../LazyBoundary';
import { useFilteredInboxGroups } from './useFilteredInboxGroups';
import {
  type InboxPanelControllerOptions,
  useInboxPanelController,
} from './useInboxPanelController';
import {
  groupWorkspaceChats,
  type WorkspaceSideChatInventory,
} from './WorkspaceChatRows';
import './ChatWorkspaceLists.css';

const NO_ITEMS: HomeWorkItem[] = [];

const loadChatPalette = () =>
  import('./ChatPalette').then(({ ChatPalette }) => ({ default: ChatPalette }));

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
  onClosePalette: (restoreFocus: boolean) => void;
  onSelectChat: (item: HomeWorkItem) => boolean | void;
  onOpenInDock?: (item: HomeWorkItem) => boolean | void;
  onOpenDockConversation?: InboxPanelControllerOptions['onOpenConversation'];
  onNewChat: (
    project: { slug: string | null; name: string },
    trigger?: HTMLButtonElement,
  ) => void;
  onSearchMessages: (query: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [openError, setOpenError] = useState<string>();
  const controller = useInboxPanelController({
    ...options,
    items: paletteOpen ? options.items : NO_ITEMS,
    open: paletteOpen,
  });
  const search = useFilteredInboxGroups(
    paletteOpen && query.trim() ? controller.scope.items : NO_ITEMS,
    controller.now,
    options.workFacts,
    query,
  );
  const matchingGroups = paletteOpen
    ? groupWorkspaceChats(
        query.trim() ? search.groups : controller.unfilteredGroups,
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
        const focusesChat =
          dock && onOpenInDock ? onOpenInDock(item) : onSelectChat(item);
        close(!focusesChat);
      },
    });
  };
  if (!paletteOpen) return null;
  return (
    <LazyBoundary
      load={loadChatPalette}
      shareAcrossMounts
      opens={{ title: 'Chats', closeLabel: 'Close' }}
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
        workFacts: search.rowFacts,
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
        isMobile,
      }}
    />
  );
}
