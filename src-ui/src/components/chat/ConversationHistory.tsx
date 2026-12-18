import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import { EXTERNAL_SESSION_HISTORY_PREVIEW } from '@kontourai/station-contracts/orchestration';
import {
  type ConversationListItem,
  useFeaturePreviewsQuery,
} from '@kontourai/station-sdk';
import { useEffect, useState } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useDeviceSettings } from '../../contexts/DeviceSettingsContext';
import { useSessionManagementMenu } from '../../hooks/useSessionManagementMenu';
import { useSessionManagementViewModel } from '../../hooks/useSessionManagementViewModel';
import { withoutListedSideChats } from '../../utils/side-chats';
import { STATION_FLEET_PREVIEW } from '../../views/station/station-sections';
import { Button } from '../Button';
import { workGroupLabelText } from '../inbox-row/work-group-label';
import { ConfirmModal } from '../modals/ConfirmModal';
import { SessionConversationItem } from '../session/SessionConversationItem';
import { Empty, SkeletonList } from '../state';
import { ExternalSessionHistory } from './ExternalSessionHistory';

import { LinkedConversationHistory } from './LinkedConversationHistory';
import { StationHistoryChooser } from './StationHistoryChooser';

interface Session {
  id: string;
  conversationId: string;
  agentSlug: string;
  agentName: string;
  title: string;
}

interface ConversationHistoryProps {
  sessions: Session[];
  activeSessionId: string | null;
  agents: Array<{
    slug: string;
    name: string;
    source?: string;
    connectionType?: string | null;
    connectionName?: string | null;
    engineDisplayName?: string | null;
    model?: string;
    engineId?: EngineId;
    execution?: { agentConnectionId?: string | null };
  }>;
  projects: Array<{ slug: string; name: string }>;
  /** Explicit dock scope. Null keeps History global. */
  projectScope?: { slug: string; name: string } | null;
  /**
   * The Side chats preview is on, as the dock read it: a side chat is listed
   * on its parent's row instead of as a row of its own.
   */
  sideChats?: boolean;
  onTitleUpdate: (sessionId: string, newTitle: string) => void;
  onDelete: (sessionId: string) => void;
  onSelect: (sessionId: string) => void;
  onOpenImportedSession?: (threadId: string) => void;
  onOpenConversation: (conversation: ConversationListItem) => Promise<boolean>;
  onClose: () => void;
}

export function ConversationHistory({
  sessions,
  activeSessionId,
  agents,
  projects,
  projectScope,
  sideChats: sideChatsEnabled = false,
  onTitleUpdate,
  onDelete,
  onSelect,
  onOpenImportedSession,
  onOpenConversation,
  onClose,
}: ConversationHistoryProps) {
  const [openedAuthority, setOpenedAuthority] = useState<string>();
  const archiveScope = useHostRequestAuthorityScope();
  const previews = useFeaturePreviewsQuery(
    archiveScope?.apiBase,
    { enabled: !!archiveScope && !projectScope },
    archiveScope,
  );
  const showArchive =
    onOpenImportedSession !== undefined &&
    !projectScope &&
    !!archiveScope &&
    previews.data?.some(
      ({ id, enabled }) => id === EXTERNAL_SESSION_HISTORY_PREVIEW && enabled,
    );
  const menu = useSessionManagementMenu({
    sessions,
    agents,
    onTitleUpdate,
    onDelete,
  });
  /**
   * #2144 slice 6 item E: `confirmConversationDelete` decides whether a
   * requested delete parks in the modal below or resolves immediately.
   *
   * The gate is HERE rather than in `useSessionManagementMenu.handleDelete`
   * on purpose: the modal is this component's, and the hook's
   * `confirmDelete` is the one path that performs the deletion, so routing
   * through it keeps a single delete implementation — an "immediate" branch
   * that called the mutation itself would be a second one, free to drift.
   *
   * Scope is one action. "Clear all conversations" and every other confirm
   * in this component keep asking; this setting is named for conversation
   * delete and must not widen past it.
   */
  const { confirmConversationDelete } = useDeviceSettings();
  const pendingDelete = menu.deleteConfirm;
  const confirmDelete = menu.confirmDelete;
  useEffect(() => {
    if (!confirmConversationDelete && pendingDelete) void confirmDelete();
  }, [confirmConversationDelete, pendingDelete, confirmDelete]);

  const {
    conversations,
    loading,
    hasMore,
    loadingMore,
    loadMoreError,
    loadMore,
  } = useSessionManagementViewModel(agents, true);
  // Preserve project-less legacy history under an explicit Project scope so
  // older conversations never disappear behind a filter they predate.
  const scopedConversations = projectScope
    ? conversations.filter(
        (conversation) =>
          !conversation.projectSlug ||
          conversation.projectSlug === projectScope.slug,
      )
    : conversations;
  // A side chat is listed on its parent's row, not as a row of its own.
  const visibleConversations = sideChatsEnabled
    ? withoutListedSideChats(scopedConversations)
    : scopedConversations;
  // Clear all works from the scoped inventory, before any side chat is folded
  // under its chat: an unsent side chat is an editable conversation, exactly as
  // its row would be with the preview off.
  const mutableConversations = scopedConversations.filter(
    (conversation) => conversation.mutable !== false,
  );
  const conversationsById = new Map(
    conversations.map((conversation) => [conversation.id, conversation]),
  );
  // A side chat's entry (its title, Open and Delete) is drawn from the scoped
  // inventory the rows are: a child that would have no row in this scope has
  // no entry, and so no Delete.
  const scopedById = new Map(
    scopedConversations.map((conversation) => [conversation.id, conversation]),
  );

  const handleSelectConversation = async (
    conversation: ConversationListItem,
  ) => {
    const existing = sessions.find(
      (session) => session.conversationId === conversation.id,
    );
    if (existing) {
      onSelect(existing.id);
      onClose();
    } else if (await onOpenConversation(conversation)) {
      onClose();
    }
  };

  return (
    <div className="conversation-history">
      <div className="conversation-history__header">
        <span className="conversation-history__title">
          {workGroupLabelText('History', visibleConversations.length)}
        </span>
        <div className="conversation-history__actions">
          {showArchive && (
            <button
              type="button"
              className="conversation-history__clear-btn"
              onClick={() => setOpenedAuthority(archiveScope?.authorityKey)}
            >
              Third-party history
            </button>
          )}
          {mutableConversations.length > 0 && (
            <button
              type="button"
              className="conversation-history__clear-btn"
              onClick={() => menu.setShowClearAllConfirm(true)}
            >
              Clear all
            </button>
          )}
          <button
            type="button"
            className="conversation-history__close-btn"
            onClick={onClose}
            aria-label="Close history"
          >
            ×
          </button>
        </div>
      </div>

      {!projectScope &&
        archiveScope &&
        previews.data?.some(
          ({ id, enabled }) => id === STATION_FLEET_PREVIEW && enabled,
        ) && (
          <StationHistoryChooser
            key={archiveScope.authorityKey}
            sourceIsCurrent={archiveScope.isCurrent}
            onOpened={onClose}
          />
        )}

      {!projectScope &&
        previews.data?.some(
          ({ id, enabled }) => id === 'linked-conversation-history' && enabled,
        ) && <LinkedConversationHistory />}

      {showArchive && openedAuthority === archiveScope?.authorityKey && (
        <ExternalSessionHistory
          key={archiveScope?.authorityKey}
          settingServed={previews.data?.some(
            ({ id, graduated }) =>
              id === EXTERNAL_SESSION_HISTORY_PREVIEW && graduated === true,
          )}
          onClose={() => setOpenedAuthority(undefined)}
          onOpenSaved={(threadId) => {
            onClose();
            onOpenImportedSession?.(threadId);
          }}
        />
      )}

      {projectScope && (
        <div className="conversation-history__scope">
          Project: <strong>{projectScope.name}</strong>
        </div>
      )}

      <div className="conversation-history__list">
        {loading ? (
          <SkeletonList />
        ) : visibleConversations.length === 0 ? (
          <Empty
            variant="compact"
            label="No chats yet"
            action={
              <Button
                className="conversation-history__load-more tap-target"
                onClick={onClose}
              >
                Start a chat
              </Button>
            }
          />
        ) : (
          visibleConversations.map((conv) => (
            <SessionConversationItem
              key={conv.id}
              conversation={conv}
              projectLabel={
                projects.find((project) => project.slug === conv.projectSlug)
                  ?.name ?? conv.projectSlug
              }
              isActive={sessions.some(
                (s) => s.conversationId === conv.id && s.id === activeSessionId,
              )}
              hasActiveChat={sessions.some((s) => s.conversationId === conv.id)}
              isRenaming={menu.renamingId === conv.id}
              newTitle={menu.newTitle}
              inputRef={menu.inputRef}
              onSelect={() => handleSelectConversation(conv)}
              onStartRename={() => menu.startRename(conv)}
              onRename={() => menu.handleRename(conv)}
              onCancelRename={menu.cancelRename}
              onDelete={() => menu.handleDelete(conv)}
              onRegenerateTitle={() => void menu.handleRegenerateTitle(conv)}
              actionError={
                menu.actionError?.id === conv.id
                  ? menu.actionError.message
                  : undefined
              }
              onOpenForkSource={(conversationId) => {
                const source = conversationsById.get(conversationId);
                if (source) handleSelectConversation(source);
              }}
              onOpenForkConversation={(conversationId) => {
                const fork = conversationsById.get(conversationId);
                if (fork) handleSelectConversation(fork);
              }}
              resolveConversationTitle={(conversationId) =>
                conversationsById.get(conversationId)?.title
              }
              sideChats={sideChatsEnabled}
              resolveSideChatTitle={(conversationId) =>
                scopedById.get(conversationId)?.title
              }
              onOpenSideChat={(conversationId) => {
                const sideChat = scopedById.get(conversationId);
                if (sideChat) handleSelectConversation(sideChat);
              }}
              onDeleteSideChat={(conversationId) => {
                const sideChat = scopedById.get(conversationId);
                if (sideChat) menu.handleDelete(sideChat);
              }}
              canDeleteSideChat={(conversationId) =>
                scopedById.get(conversationId)?.mutable !== false
              }
              onTitleChange={menu.setNewTitle}
            />
          ))
        )}
        {loadingMore ? (
          <SkeletonList
            count={2}
            withIcon={false}
            label="Loading older messages"
          />
        ) : loadMoreError ? (
          <>
            <p className="conversation-history__pagination-status" role="alert">
              Could not load older messages. Try again.
            </p>
            <Button
              className="conversation-history__load-more tap-target"
              onClick={() => void loadMore()}
            >
              Retry
            </Button>
          </>
        ) : hasMore ? (
          <Button
            className="conversation-history__load-more tap-target"
            onClick={() => void loadMore()}
          >
            Load more
          </Button>
        ) : visibleConversations.length > 0 ? (
          <p className="conversation-history__pagination-status">
            No more messages
          </p>
        ) : null}
      </div>

      <ConfirmModal
        isOpen={confirmConversationDelete && !!menu.deleteConfirm}
        title="Delete conversation"
        message={`Delete "${menu.deleteConfirm?.conv.title || 'this conversation'}"? This cannot be undone.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={menu.confirmDelete}
        onCancel={menu.cancelDelete}
      />

      <ConfirmModal
        isOpen={!!menu.regenerateConfirm}
        title="Replace manual title?"
        message={`Regenerate and replace your title "${menu.regenerateConfirm?.conv.title || 'Untitled'}"?`}
        confirmLabel="Replace title"
        cancelLabel="Keep title"
        onConfirm={() => void menu.confirmRegenerateTitle()}
        onCancel={menu.cancelRegenerateTitle}
      />

      <ConfirmModal
        isOpen={menu.showClearAllConfirm}
        title="Clear all conversations"
        message={`Delete all ${mutableConversations.length} editable conversations? History kept by an external engine stays available.`}
        confirmLabel="Clear all"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={() => menu.clearAll(mutableConversations)}
        onCancel={() => menu.setShowClearAllConfirm(false)}
      />
    </div>
  );
}
