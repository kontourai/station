import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import {
  useConversationDeletionPreviews,
  useDeleteChatMutation,
  useDeleteConversationMutation,
} from '@kontourai/station-sdk';
import { type ComponentType, useId, useState } from 'react';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { describeStationFailure } from '../../utils/stationFailure';
import { AgentIcon } from '../icons/AgentIcon';
import {
  AgentGlyph,
  BrainGlyph,
  CalendarGlyph,
  ChecklistGlyph,
  EngineGlyph,
  FolderGlyph,
  HandGlyph,
  LinkGlyph,
  MessageGlyph,
  MonitorGlyph,
  TimeGlyph,
} from '../icons/Glyph';
import { ConfirmModal } from '../modals/ConfirmModal';
import { LastingState } from '../state/LastingState';
import {
  type ChatDeletionIcon,
  type ChatDeletionLine,
  describeChatDeletion,
  namedList,
} from './chat-deletion-lines';
import './ChatDeleteConfirm.css';

const ICONS: Record<ChatDeletionIcon, ComponentType> = {
  message: MessageGlyph,
  agent: AgentGlyph,
  waiting: TimeGlyph,
  engine: EngineGlyph,
  link: LinkGlyph,
  automation: CalendarGlyph,
  folder: FolderGlyph,
  task: ChecklistGlyph,
  memory: BrainGlyph,
  station: MonitorGlyph,
  stays: HandGlyph,
};

/** A chat somebody asks to delete. */
export type ChatToDelete = { rowId: string; title: string } & (
  | {
      kind: 'kept';
      threadId: string;
      engine?: string;
      engineId?: EngineId;
    }
  /** An older chat that is only a file of messages. */
  | { kind: 'file'; agentSlug: string; conversationId: string }
  /** Selected with others, and no chat Station can delete. */
  | { kind: 'other'; reason: string }
);

function Lines({
  title,
  lines,
}: {
  title: string;
  lines: readonly ChatDeletionLine[];
}) {
  const id = useId();
  if (!lines.length) return null;
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="chat-deletion__title">
        {title}
      </h3>
      <ul className="chat-deletion__lines">
        {lines.map(({ icon, engineId, label, note, caution }, index) => {
          const Icon = ICONS[icon];
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two chats may share a name
              key={index}
              className={
                caution
                  ? 'chat-deletion__line chat-deletion__line--caution'
                  : 'chat-deletion__line'
              }
            >
              <span className="chat-deletion__icon" aria-hidden="true">
                {engineId ? (
                  <AgentIcon agent={{ name: label, engineId }} size={16} />
                ) : (
                  <Icon />
                )}
              </span>
              <span>
                {label}
                <LastingState>
                  {note && <span className="chat-deletion__note">{note}</span>}
                </LastingState>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The question before chats are deleted: one, or all that are selected. */
export function ChatDeleteConfirm({
  chats,
  stillSelected,
  returnFocusTarget,
  onClose,
  onDeleted,
}: {
  chats: readonly ChatToDelete[];
  /** A phone selection can shrink while a previous deletion is pending. */
  stillSelected?: (rowId: string) => boolean;
  returnFocusTarget?: HTMLElement;
  onClose: () => void;
  /** Which are still there. Several: also when some could not be deleted. */
  onDeleted: (failed: ReadonlySet<string>) => void;
}) {
  const kept = chats.flatMap((chat) => (chat.kind === 'kept' ? [chat] : []));
  const previews = useConversationDeletionPreviews(
    kept.map(({ threadId }) => threadId),
  );
  const removeKept = useDeleteChatMutation();
  const removeFile = useDeleteConversationMutation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Deleted, but not everywhere: what is left and what helps. */
  const [left, setLeft] = useState<{
    reason: string;
    failed: ReadonlySet<string>;
  } | null>(null);

  const files = chats.filter(({ kind }) => kind === 'file');
  const described = kept.map((chat, index) => ({
    ...chat,
    preview: previews[index]?.data,
    gone: previews[index]?.gone === true,
  }));
  const known = described.every(({ preview, gone }) => preview || gone);
  const going = described.flatMap(({ preview, ...chat }) =>
    preview && !preview.refusal ? [{ ...chat, preview }] : [],
  );
  const total = going.length + files.length;
  const staying: ChatDeletionLine[] = [
    ...described.flatMap(({ title, preview, gone }) =>
      gone || preview?.refusal
        ? [
            {
              label: title,
              note: preview?.refusal?.message ?? 'This chat is gone already.',
            },
          ]
        : [],
    ),
    ...chats.flatMap((chat) =>
      chat.kind === 'other' ? [{ label: chat.title, note: chat.reason }] : [],
    ),
  ].map((line) => ({ icon: 'stays', ...line }));

  const [only] = chats.length === 1 ? chats : [];
  const facts = known && total > 0 && describeChatDeletion(going, files.length);
  const lines = facts
    ? facts.gone.length + facts.stops.length + facts.stays.length
    : 0;
  // Two columns only where much hangs on them.
  const wide = lines > 0 && lines + (only ? 0 : staying.length) > 4;
  const nothingGoes = known && total === 0;

  async function deleteAll() {
    setPending(true);
    setError(null);
    const failed = new Set<string>();
    let reason: unknown;
    let notGone: string | undefined;
    const wanted = new Set(going.map(({ rowId }) => rowId));
    for (const chat of chats) {
      if (stillSelected && !stillSelected(chat.rowId)) continue;
      try {
        if (chat.kind === 'file') {
          await removeFile.mutateAsync(chat);
          chatDraftsStore.clearChat(chat.conversationId);
        } else if (chat.kind === 'kept' && wanted.has(chat.rowId)) {
          const outcome = await removeKept.mutateAsync(chat.threadId);
          chatDraftsStore.clearChat(chat.threadId);
          notGone ??= outcome?.left;
        }
      } catch (failure) {
        failed.add(chat.rowId);
        reason = failure;
      }
    }
    setPending(false);
    if (only && failed.size) setError(describeStationFailure(reason).body);
    else if (notGone) setLeft({ reason: notGone, failed });
    else onDeleted(failed);
  }

  if (left)
    return (
      <ConfirmModal
        isOpen
        size="sm"
        overlayClassName="responsive-sheet"
        title={only ? `“${only.title}” is deleted` : 'Deleted'}
        message={left.reason}
        cancelLabel="Close"
        returnFocusTarget={returnFocusTarget}
        onCancel={() => onDeleted(left.failed)}
      />
    );

  const title = nothingGoes
    ? only
      ? `“${only.title}” can’t be deleted now`
      : 'None of these can be deleted now'
    : only
      ? `Delete “${only.title}”?`
      : `Delete ${known ? `${total} ${total === 1 ? 'chat' : 'chats'}` : 'these chats'}?`;
  const names = only
    ? ''
    : `${namedList([...going, ...files].map((chat) => chat.title))}. `;
  return (
    <ConfirmModal
      isOpen
      variant="danger"
      size={wide ? 'lg' : 'sm'}
      overlayClassName="responsive-sheet"
      title={title}
      message={
        nothingGoes
          ? ((only && staying[0]?.note) ?? '')
          : `${known ? names : ''}This can’t be undone.`
      }
      details={
        !known ? (
          <p className="chat-deletion__status" role="status">
            {previews.some(({ isError }) => isError)
              ? 'Station couldn’t check what goes with it. It’s trying again.'
              : 'Checking what goes with it…'}
          </p>
        ) : (
          !(nothingGoes && only) && (
            <div
              className={
                wide ? 'chat-deletion chat-deletion--wide' : 'chat-deletion'
              }
            >
              <div className="chat-deletion__side">
                {facts && (
                  <Lines
                    title={
                      facts.forGood ? 'Gone for good' : 'Gone from Station'
                    }
                    lines={facts.gone}
                  />
                )}
                {facts && <Lines title="Stops" lines={facts.stops} />}
              </div>
              <div className="chat-deletion__side">
                {!only && (
                  <Lines title="Can’t be deleted now" lines={staying} />
                )}
                {facts && <Lines title="Stays" lines={facts.stays} />}
              </div>
            </div>
          )
        )
      }
      confirmLabel={total > 1 ? 'Delete chats' : 'Delete chat'}
      confirmDisabled={!known}
      cancelLabel={nothingGoes ? 'Close' : 'Cancel'}
      pending={pending}
      error={error}
      returnFocusTarget={returnFocusTarget}
      onConfirm={nothingGoes ? undefined : () => void deleteAll()}
      onCancel={onClose}
    />
  );
}
