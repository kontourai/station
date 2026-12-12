import {
  CHAT_MEMORY_MODES,
  type ChatMemoryMode,
} from '@kontourai/station-contracts/knowledge-memory';
import {
  createPrivateMemoryClient,
  PrivateMemoryRequestError,
  useApiMutation,
  useApiQuery,
} from '@kontourai/station-sdk';
import { useId, useState } from 'react';
import { useNavigationOptional } from '../../contexts/NavigationContext';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { BrainGlyph, DocumentGlyph, PauseGlyph } from '../icons/Glyph';
import { ErrorState, SkeletonBlock } from '../state';
import type { ChatMemoryAuthority } from './useChatMemoryAction';
import './ChatMemoryDialog.css';

const choices = {
  normal: {
    label: 'Normal',
    detail: 'Use memories and suggest new ones.',
    icon: BrainGlyph,
  },
  'read-only': {
    label: 'Don’t remember this chat',
    detail: 'Only use saved memories.',
    icon: DocumentGlyph,
  },
  temporary: {
    label: 'Temporary',
    detail: 'Skip reading and saving memories.',
    icon: PauseGlyph,
  },
} satisfies Record<
  ChatMemoryMode,
  { label: string; detail: string; icon: typeof BrainGlyph }
>;

export default function ChatMemoryDialog({
  conversationId,
  draft,
  authority,
  returnFocusTarget,
  onClose,
}: {
  authority: ChatMemoryAuthority;
  returnFocusTarget: HTMLElement;
  onClose: () => void;
} & (
  | { conversationId: string; draft?: never }
  | {
      conversationId?: never;
      draft: { mode: ChatMemoryMode; onPick: (mode: ChatMemoryMode) => void };
    }
)) {
  const group = useId();
  const navigate = useNavigationOptional()?.navigate;
  const [choice, setChoice] = useState<ChatMemoryMode>();
  const client = createPrivateMemoryClient({
    apiBase: authority.apiBase,
    requestScope: authority,
  });
  const read = useApiQuery(
    [
      'memory',
      'chat',
      authority.apiBase,
      authority.authorityKey,
      conversationId ?? { draft: draft?.mode ?? 'normal' },
    ],
    async (signal) => {
      if (!draft) return client.chatMode(conversationId, signal);
      await client.chatModes(signal);
      return { mode: draft.mode };
    },
    {
      retry: false,
      keepPreviousData: false,
      staleTime: 0,
      gcTime: 0,
      refetchOnMount: 'always',
      cancelWhenInactive: true,
    },
  );
  const save = useApiMutation(async (mode: ChatMemoryMode) => {
    if (!draft) await client.setChatMode(conversationId, mode);
  });
  const error = save.error ?? read.error;
  const status =
    error instanceof PrivateMemoryRequestError ? error.status : undefined;
  const ready = read.isSuccess && !read.isFetching && !error;
  const enabled =
    ready && choice && choice !== read.data.mode && !save.isPending;
  return (
    <Dialog
      title="Private memory for this chat"
      size="sm"
      closeLabel="Close private memory"
      returnFocusTarget={returnFocusTarget}
      onClose={onClose}
      dismissible={!save.isPending}
      footer={
        ready && (
          <>
            {!draft && navigate && (
              <Button
                variant="ghost"
                disabled={save.isPending || Boolean(enabled)}
                onClick={() => {
                  if (!authority.isCurrent()) return;
                  onClose();
                  navigate('/settings', { view: 'knowledge' });
                }}
              >
                Manage memories
              </Button>
            )}
            <Button
              variant="primary"
              pending={save.isPending}
              disabled={!enabled}
              onClick={() => {
                if (!enabled || !authority.isCurrent()) return;
                if (draft) {
                  draft.onPick(choice);
                  onClose();
                  return;
                }
                save.mutate(choice, {
                  onSuccess: () => {
                    if (authority.isCurrent()) onClose();
                  },
                });
              }}
            >
              {draft ? 'Use for this chat' : 'Save'}
            </Button>
          </>
        )
      }
    >
      {error ? (
        <ErrorState
          variant="compact"
          title={
            status === 404
              ? 'Private memory isn’t supported for this chat.'
              : status === 403
                ? 'Private memory is unavailable for this account.'
                : save.isError
                  ? 'Couldn’t confirm the change.'
                  : 'Couldn’t check private memory.'
          }
          action={
            status !== 404 &&
            status !== 403 && (
              <Button
                onClick={() => {
                  setChoice(undefined);
                  save.reset();
                  void read.refetch();
                }}
              >
                Check again
              </Button>
            )
          }
        />
      ) : !ready ? (
        <SkeletonBlock count={3} label="Checking private memory" />
      ) : (
        <div className="content-stack">
          <div
            role="radiogroup"
            aria-label="Private memory"
            className="chat-memory-choices"
          >
            {CHAT_MEMORY_MODES.map((mode) => {
              const { label, detail, icon: Icon } = choices[mode];
              return (
                <label key={mode}>
                  <Icon />
                  <span>
                    {label}
                    <span id={group + mode}>{detail}</span>
                  </span>
                  <input
                    type="radio"
                    name={group}
                    checked={(choice ?? read.data.mode) === mode}
                    disabled={save.isPending}
                    aria-label={label}
                    aria-describedby={group + mode}
                    onChange={() => setChoice(mode)}
                  />
                </label>
              );
            })}
          </div>
          <p className="chat-memory-note">
            Chat history stays saved. Project context and tools still work.
          </p>
        </div>
      )}
    </Dialog>
  );
}
