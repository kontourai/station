import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationForkProvenance as ForkProvenance } from '@kontourai/station-contracts/orchestration';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import { getAgentDisplayName } from '@kontourai/station-sdk';
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { copyToClipboard } from '../../lib/clipboard';
import { isComposingKeyEvent } from '../../lib/isComposingKeyEvent';
import { triggerHaptic } from '../../platform/native/haptics';
import type { EngineDescriptor } from '../../utils/engine';
import { EngineChip } from '../badges/EngineChip';
import { EditGlyph } from '../icons/Glyph';

interface Conversation {
  id: string;
  agentSlug: string;
  agentName?: string;
  agentType?: 'acp' | 'layout' | 'global';
  agentLabel?: string;
  agentContext?: string;
  agentIcon?: string;
  agentEngine?: EngineDescriptor | null;
  /** of archive#1302: the project this conversation was created in/for, if any. */
  projectSlug?: string;
  title?: string;
  updatedAt: string;
  mutable?: boolean;
  /** Absent (an older Station) means it cannot be renamed. */
  canRename?: boolean;
  metadata?: {
    titleSource?: string;
    stats?: {
      turns?: number;
      totalTokens?: number;
      contextWindowPercentage?: number;
    };
  };
  forkProvenance?: {
    forkedFrom?: ForkProvenance;
    forkedTo: ForkProvenance[];
  };
}

interface SessionConversationItemProps {
  conversation: Conversation;
  projectLabel?: string;
  isActive: boolean;
  hasActiveChat: boolean;
  isRenaming: boolean;
  newTitle: string;
  inputRef: RefObject<HTMLInputElement | null>;
  onSelect: () => void;
  onStartRename: () => void;
  onRename: () => void;
  onCancelRename: () => void;
  onDelete: () => void;
  onRegenerateTitle?: () => void;
  actionError?: string;
  onOpenForkSource?: (conversationId: string) => void;
  onOpenForkConversation?: (conversationId: string) => void;
  resolveConversationTitle?: (conversationId: string) => string | undefined;
  /**
   * Delete a side chat listed on this row: the History row's own delete, for
   * the side chat's conversation. A side chat has no row of its own to carry
   * it. Offered only for a side chat `canDeleteSideChat` accepts, as an
   * ordinary row offers Delete only for a conversation that is mutable.
   */
  onDeleteSideChat?: (conversationId: string) => void;
  canDeleteSideChat?: (conversationId: string) => boolean;
  /**
   * A listed side chat's title and its Open, resolved by the host from the same
   * scoped inventory it draws its rows from: a child that would have no row in
   * this scope has no entry here. They stand in for `resolveConversationTitle`
   * and `onOpenForkConversation`, which ordinary forks keep.
   */
  resolveSideChatTitle?: (conversationId: string) => string | undefined;
  onOpenSideChat?: (conversationId: string) => void;
  /**
   * The Side chats preview is on: this row lists its side chats apart from
   * its forks. Off, a side chat reads as any other fork.
   */
  sideChats?: boolean;
  onTitleChange: (value: string) => void;
}

// A 24-hour window makes a recent conversation easy to scan by time, while
// anything older needs a calendar date to stay unambiguous after a day away.
const RECENT_TIMESTAMP_WINDOW_MS = MS_PER_DAY;

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();

  if (diffMs < RECENT_TIMESTAMP_WINDOW_MS) {
    return new Intl.DateTimeFormat(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  }
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
  }).format(date);
}

function getShortId(conversationId: string): string {
  return conversationId.slice(-6);
}

/**
 * The one Delete of a History row: the conversation's own, and each side chat
 * listed on it. `label` names the conversation where the button is not on its
 * own row.
 */
function DeleteAction({
  onDelete,
  label,
}: {
  onDelete: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="session-item__action-btn session-item__action-btn--delete"
      onClick={(event) => {
        event.stopPropagation();
        onDelete();
      }}
      title="Delete"
      aria-label={label}
    >
      ×
    </button>
  );
}

export function SessionConversationItem({
  conversation: conv,
  projectLabel,
  isActive,
  hasActiveChat,
  isRenaming,
  newTitle,
  inputRef,
  onSelect,
  onStartRename,
  onRename,
  onCancelRename,
  onDelete,
  onRegenerateTitle,
  actionError,
  onOpenForkSource,
  onOpenForkConversation,
  resolveConversationTitle,
  onDeleteSideChat,
  canDeleteSideChat,
  resolveSideChatTitle,
  onOpenSideChat,
  sideChats = false,
  onTitleChange,
}: SessionConversationItemProps) {
  const contextPct = conv.metadata?.stats?.contextWindowPercentage;
  const forkedFrom = conv.forkProvenance?.forkedFrom;
  const everyFork = conv.forkProvenance?.forkedTo ?? [];
  const isSideChat = (fork: ForkProvenance) =>
    sideChats && fork.relation === 'side-chat';
  const forkedTo = everyFork.filter((fork) => !isSideChat(fork));
  // Only the side chats that still exist: one closed before it was sent is
  // gone, and its recorded fork fact names nothing to open.
  const openSideChats = everyFork.flatMap((fork) => {
    const title = isSideChat(fork)
      ? (resolveSideChatTitle ?? resolveConversationTitle)?.(
          fork.targetConversationId,
        )
      : undefined;
    return title ? [{ id: fork.targetConversationId, title }] : [];
  });
  const sourceTitle = forkedFrom
    ? resolveConversationTitle?.(forkedFrom.sourceConversationId)
    : undefined;
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  const copyResetRef = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (copyResetRef.current !== undefined) {
        window.clearTimeout(copyResetRef.current);
      }
    },
    [],
  );
  const hasDraft = useSyncExternalStore(
    chatDraftsStore.subscribe,
    () => chatDraftsStore.hasDraft(conv.id),
    () => false,
  );
  const copyConversationId = useCallback(async () => {
    const copied = await copyToClipboard(conv.id);
    if (copied) triggerHaptic('light');
    setCopyState(copied ? 'copied' : 'failed');
    if (copyResetRef.current !== undefined) {
      window.clearTimeout(copyResetRef.current);
    }
    copyResetRef.current = window.setTimeout(() => setCopyState('idle'), 1500);
  }, [conv.id]);

  if (isRenaming) {
    return (
      <div className={`session-item ${isActive ? 'is-active' : ''}`}>
        <input
          ref={inputRef}
          type="text"
          className="session-item__rename-input"
          value={newTitle}
          onChange={(e) => onTitleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposingKeyEvent(e)) onRename();
            if (e.key === 'Escape') onCancelRename();
          }}
          onBlur={onRename}
        />
      </div>
    );
  }

  const agentText =
    conv.agentLabel ||
    conv.agentName ||
    getAgentDisplayName(agentId(conv.agentSlug));

  return (
    <div className={`session-item ${isActive ? 'is-active' : ''}`}>
      {/* biome-ignore lint/a11y/useSemanticElements: composite conversation row contains an independent provenance action, so it cannot be a native button. */}
      <div
        className="session-item__content"
        onClick={onSelect}
        role="button"
        aria-label={`Open conversation ${(typeof conv.title === 'string' ? conv.title : 'Untitled') || 'Untitled'}`}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.currentTarget.click();
          }
        }}
      >
        <div className="session-item__title-row">
          {hasActiveChat && <span className="session-item__active-dot">●</span>}
          <span>
            {(typeof conv.title === 'string' ? conv.title : 'Untitled') ||
              'Untitled'}{' '}
            <span className="session-item__id">{getShortId(conv.id)}</span>
          </span>
        </div>
        <div className="session-item__meta">
          {/* Every resolved agent's conversation gets an engine
              chip now (not just ACP ones) — the Layout/Global badge below
              is a different axis (workspace scope, not engine identity) and
              stays alongside it unchanged. */}
          <EngineChip engine={conv.agentEngine ?? null} />
          {hasDraft && (
            <span className="session-item__badge session-item__badge--draft">
              Draft
            </span>
          )}
          {conv.agentType === 'layout' ? (
            <span className="session-item__badge session-item__badge--workspace">
              Layout
            </span>
          ) : conv.agentType === 'global' ? (
            <span className="session-item__badge session-item__badge--global">
              Global
            </span>
          ) : null}
          {conv.agentContext && <span>{conv.agentContext}</span>}
          {projectLabel && (
            <span
              className="session-item__badge session-item__badge--project"
              title={projectLabel}
            >
              {projectLabel}
            </span>
          )}
          {/* An ACP engine's own chat has one name for both. */}
          {agentText !== conv.agentEngine?.name && <span>{agentText}</span>}
          {conv.metadata?.stats?.turns && (
            <>
              <span>•</span>
              <span>{conv.metadata.stats.turns} messages</span>
            </>
          )}
        </div>
        {contextPct !== undefined && (
          <div className="session-item__context">
            <span>Context:</span>
            <div className="session-item__context-bar">
              <div
                className="session-item__context-fill"
                style={{
                  width: `${Math.min(contextPct, 100)}%`,
                  background:
                    contextPct > 80
                      ? 'var(--meter-high)'
                      : contextPct > 50
                        ? 'var(--meter-mid)'
                        : 'var(--meter-low)',
                }}
              />
            </div>
            <span>{contextPct.toFixed(1)}%</span>
          </div>
        )}
        {forkedFrom && (
          <div className="session-item__provenance">
            {sourceTitle ? (
              <button
                type="button"
                className="session-item__provenance-link"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenForkSource?.(forkedFrom.sourceConversationId);
                }}
              >
                {isSideChat(forkedFrom) ? 'Side chat of' : 'Forked from'}{' '}
                {sourceTitle}
              </button>
            ) : (
              <span>Forked from earlier conversation (unavailable)</span>
            )}
            <span>
              Agent: {forkedFrom.targetAgent} · {forkedFrom.forkedAt}
              {forkedFrom.branchPointTurnId
                ? ` · from turn ${forkedFrom.branchPointTurnId}`
                : ''}
            </span>
          </div>
        )}
        {openSideChats.length > 0 && (
          <div className="session-item__provenance">
            <span>Side chats</span>
            <ul>
              {openSideChats.map((sideChat) => (
                <li key={sideChat.id} className="session-item__side-chat">
                  {(onOpenSideChat ?? onOpenForkConversation) ? (
                    <button
                      type="button"
                      className="session-item__provenance-link"
                      onClick={(event) => {
                        event.stopPropagation();
                        (onOpenSideChat ?? onOpenForkConversation)?.(
                          sideChat.id,
                        );
                      }}
                    >
                      {sideChat.title}
                    </button>
                  ) : (
                    sideChat.title
                  )}
                  {onDeleteSideChat && canDeleteSideChat?.(sideChat.id) && (
                    <DeleteAction
                      label={`Delete ${sideChat.title}`}
                      onDelete={() => onDeleteSideChat(sideChat.id)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {forkedTo.length > 0 && (
          <div className="session-item__provenance">
            <span>Forked to</span>
            <ul>
              {forkedTo.map((fork) => {
                const targetTitle = resolveConversationTitle?.(
                  fork.targetConversationId,
                );
                return (
                  <li key={fork.targetConversationId}>
                    {onOpenForkConversation && targetTitle ? (
                      <button
                        type="button"
                        className="session-item__provenance-link"
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenForkConversation(fork.targetConversationId);
                        }}
                      >
                        {targetTitle}
                      </button>
                    ) : (
                      (targetTitle ?? 'earlier conversation (unavailable)')
                    )}
                    {' · '}Agent: {fork.targetAgent} · {fork.forkedAt}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <div className="session-item__date">{formatDate(conv.updatedAt)}</div>
      {actionError && (
        <div className="session-item__action-error" role="alert">
          {actionError}
        </div>
      )}
      <div className="session-item__actions">
        <button
          type="button"
          className={`session-item__action-btn${
            copyState === 'failed' ? ' copy-affordance--failed' : ''
          }`}
          onClick={(event) => {
            event.stopPropagation();
            void copyConversationId();
          }}
          title={
            copyState === 'failed'
              ? `${currentDeviceNoun().sentenceStart} refused clipboard access — the thread ID was not copied.`
              : 'Copy thread ID'
          }
          aria-label="Copy thread ID"
        >
          {copyState === 'copied'
            ? 'Copied'
            : copyState === 'failed'
              ? "Can't copy"
              : 'ID'}
        </button>
        {/* The button's own name is fixed, so its label change is never
            announced; this sibling carries the outcome. */}
        <span role="status" className="copy-status-sr">
          {copyState === 'copied'
            ? 'Thread ID copied.'
            : copyState === 'failed'
              ? `${currentDeviceNoun().sentenceStart} refused clipboard access. The thread ID was not copied.`
              : ''}
        </span>
        {conv.canRename && (
          <button
            type="button"
            className="session-item__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              onStartRename();
            }}
            title="Rename"
            aria-label="Rename conversation"
          >
            <EditGlyph />
          </button>
        )}
        {conv.mutable !== false && (
          <>
            {onRegenerateTitle && (
              <button
                type="button"
                className="session-item__action-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  onRegenerateTitle();
                }}
                title="Regenerate title"
                aria-label="Regenerate conversation title"
              >
                ↻
              </button>
            )}
            <DeleteAction onDelete={onDelete} />
          </>
        )}
      </div>
    </div>
  );
}
