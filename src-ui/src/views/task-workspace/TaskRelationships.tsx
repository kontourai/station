import type {
  TaskChildCreateInput,
  TaskRecord,
  TaskWorkChatMutationInput,
} from '@kontourai/station-contracts/task-graph';
import {
  MAX_TASK_TITLE_LENGTH,
  taskStatusLabel,
} from '@kontourai/station-contracts/task-graph';
import {
  fetchConversationInventory,
  type OrchestrationSessionSummary,
} from '@kontourai/station-sdk';
import { fetchTaskWorkChat } from '@kontourai/station-sdk/client/task-relationships';
import {
  type TaskRelationshipScope,
  taskRelationshipKey,
  useCreateTaskChildMutation,
  useSetTaskWorkChatMutation,
  useTaskChildrenQuery,
  useTaskWorkChatsQuery,
} from '@kontourai/station-sdk/task-relationships';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import { Field, Input } from '@kontourai/ui/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { PageSection } from '../../components/PageSection';
import { RoomAvatar } from '../../components/room/RoomAvatar';
import { SearchableChoice } from '../../components/SearchableChoice';
import { Empty, SkeletonList } from '../../components/state';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { openChatsStore } from '../../contexts/open-chats-store';
import { useUnsavedGuard } from '../../hooks/useUnsavedGuard';
import type { AgentSummary } from '../../types';
import { parseEpochMs } from '../../utils/parseEpochMs';
import { relativeTime } from '../../utils/relativeTime';
import { chatOutcome, runAgentName } from '../project-page/task-run-session';
import { sessionWorkStatus } from '../sessions/sessions-lane-model';
import {
  chatIntent,
  childIntent,
  useRetainedRelationship,
} from './useRetainedRelationship';

type RelationshipScope = {
  task: TaskRecord;
  scope: TaskRelationshipScope;
  scopeKey: string;
};
const RelationshipContext = createContext<RelationshipScope | null>(null);
const SubtaskDraftContext = createContext<{
  dirty: boolean;
  form: ReactNode;
} | null>(null);

export function TaskRelationshipsProvider({
  task,
  children,
}: {
  task: TaskRecord;
  children: ReactNode;
}) {
  const scope = useHostRequestAuthorityScope();
  const recoveryKey = JSON.stringify([
    scope?.apiBase,
    scope?.draftRecoveryKey ?? scope?.authorityKey,
    task.id,
    task.createdAt,
    task.projectId,
  ]);
  // Live activation changes still retire mounted work, but not saved retry intent.
  const key = JSON.stringify([recoveryKey, scope?.authorityKey]);
  useLayoutEffect(() => {
    try {
      if (
        sessionStorage.getItem('station-task-relationship:scope') ===
        recoveryKey
      )
        return;
      for (const panel of ['children', 'work-chats']) {
        try {
          sessionStorage.removeItem(`station-task-relationship:${panel}`);
        } catch {
          /* New scope cannot restore the old envelope. */
        }
      }
      sessionStorage.setItem('station-task-relationship:scope', recoveryKey);
    } catch {
      /* Sending still requires successful storage. */
    }
  }, [recoveryKey]);
  if (!scope) return children;
  const context = { task, scope, scopeKey: recoveryKey };
  return (
    <RelationshipContext.Provider value={context} key={key}>
      <SubtaskDraft {...context}>{children}</SubtaskDraft>
    </RelationshipContext.Provider>
  );
}

export function TaskRelationships({
  kind,
  existingOnly = false,
  sessions,
  agents,
  askedChats,
}: {
  kind: 'children' | 'work-chats';
  existingOnly?: boolean;
  /**
   * The chats in which agents worked for the Task. The server names only those
   * this reader may see, so nothing here tells of another.
   */
  askedChats?: readonly string[];
  sessions?: ReadonlyMap<string, OrchestrationSessionSummary>;
  agents?: AgentSummary[];
}) {
  const context = useContext(RelationshipContext);
  if (!context) return <p>Task relationships unavailable.</p>;
  return kind === 'children' ? (
    <Subtasks
      task={context.task}
      scope={context.scope}
      existingOnly={existingOnly}
    />
  ) : (
    <WorkChats
      {...context}
      sessions={sessions}
      agents={agents}
      askedChats={askedChats}
    />
  );
}

const identity = (task: TaskRecord) => ({
  taskId: task.id,
  taskCreatedAt: task.createdAt,
});

// Overview and Details share one creation intent, including while neither is visible.
function SubtaskDraft({
  task,
  scope,
  scopeKey,
  children,
}: RelationshipScope & { children: ReactNode }) {
  const { navigate } = useNavigationActions();
  const titleId = useId();
  const create = useCreateTaskChildMutation(scope);
  const [title, setTitle] = useState('');
  const retained = useRetainedRelationship(
    'children',
    scopeKey,
    childIntent.refine(
      (input) =>
        input.parent.taskId === task.id &&
        input.parent.taskCreatedAt === task.createdAt &&
        input.task.projectId === task.projectId,
    ),
  );
  const { request } = retained;
  const [destination, setDestination] = useState('');
  const dirty = !!title || !!request;
  const { DiscardModal } = useUnsavedGuard(dirty, () => {
    if (!retained.clear()) return false;
    setTitle('');
    return true;
  });
  useEffect(() => {
    if (destination) navigate(destination);
  }, [destination, navigate]);
  function submit(input: TaskChildCreateInput) {
    if (!scope.isCurrent() || !retained.isActive()) return;
    if (!retained.retain(input) || retained.blocked) return;
    create.mutate(input, {
      onSuccess: (result) => {
        if (!scope.isCurrent() || !retained.isActive()) return;
        if (!retained.clear()) return;
        setTitle('');
        setDestination(`/tasks/${encodeURIComponent(result.task.id)}`);
      },
    });
  }
  const trimmed = title.trim();
  const canCreate =
    !request && !!trimmed && trimmed.length <= MAX_TASK_TITLE_LENGTH;
  const form = (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!canCreate) return;
          submit({
            operationId: randomCorrelationId(),
            parent: identity(task),
            task: { projectId: task.projectId, title: trimmed },
          });
        }}
      >
        <Field htmlFor={titleId} label="Subtask title">
          <Input
            id={titleId}
            maxLength={MAX_TASK_TITLE_LENGTH}
            value={request?.task.title ?? title}
            disabled={!!request}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Button
          type="submit"
          variant={canCreate ? 'primary' : 'secondary'}
          disabled={!canCreate}
        >
          Add subtask
        </Button>
      </form>
      {retained.notice && <p role="alert">{retained.notice}</p>}
      {request && !create.isPending && (
        <p role="alert">
          Subtask creation could not be confirmed. It may already have been
          added.
          <Button
            disabled={create.isPending || retained.blocked}
            onClick={() => submit(request)}
          >
            Retry creation
          </Button>
          <Button
            onClick={() => {
              if (!retained.clear()) return;
              setTitle('');
              create.reset();
            }}
          >
            Stop retrying
          </Button>
        </p>
      )}
    </>
  );
  return (
    <SubtaskDraftContext.Provider value={{ dirty, form }}>
      {children}
      <DiscardModal />
    </SubtaskDraftContext.Provider>
  );
}

function Subtasks({
  task,
  scope,
  existingOnly,
}: {
  task: TaskRecord;
  scope: TaskRelationshipScope;
  existingOnly: boolean;
}) {
  const { navigate } = useNavigationActions();
  const children = useTaskChildrenQuery(identity(task), scope);
  const draft = useContext(SubtaskDraftContext);
  if (
    existingOnly &&
    !draft?.dirty &&
    // Also while they load: most Tasks have none, and a box that goes away
    // again pulls up what stands below it.
    (children.isLoading ||
      (children.isSuccess && children.data.children.length === 0))
  )
    return null;
  return (
    <PageSection className="task-relationships" title="Subtasks" region>
      {children.isLoading && (
        <SkeletonList count={2} label="Loading subtasks" />
      )}
      {children.error ? (
        <p role="alert">
          Subtasks unavailable.{' '}
          <Button onClick={() => void children.refetch()}>Retry</Button>
        </p>
      ) : (
        <ul>
          {children.data?.children.map((child) => (
            <li key={child.id}>
              <Button
                onClick={() =>
                  navigate(`/tasks/${encodeURIComponent(child.id)}`)
                }
              >
                {child.title}
              </Button>
              <span>{taskStatusLabel(child.status)}</span>
            </li>
          ))}
        </ul>
      )}
      {children.isSuccess && children.data.children.length === 0 && (
        <Empty label="Nothing added yet" />
      )}
      {draft?.form}
    </PageSection>
  );
}

/** Who worked in the chat, what it is about, and how it stands. */
function TaskChatLine({
  session,
  agents,
  title,
}: {
  session?: OrchestrationSessionSummary;
  agents: AgentSummary[];
  title?: string;
}) {
  const name = session && runAgentName(session, agents);
  const outcome = session && chatOutcome(session);
  const at = session && parseEpochMs(session.lifecycleChangedAt);
  return (
    <>
      <RoomAvatar name={name ?? 'Chat'} agent />
      <span className="task-chat-row__text">
        <span className="task-chat-row__title">
          {title || session?.displayTitle || 'Open chat'}
        </span>
        {session && (
          <span className="task-chat-row__detail">
            {[
              name,
              outcome
                ? OUTCOME_WORDS[outcome]
                : sessionWorkStatus(session, agents, Date.now()).word,
              outcome && at !== undefined && relativeTime(at, Date.now()),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
      </span>
    </>
  );
}

const OUTCOME_WORDS = {
  finished: 'Finished',
  stopped: 'Stopped',
  failed: 'Failed',
} as const;

function WorkChats({
  task,
  scope,
  scopeKey,
  sessions,
  agents = [],
  askedChats = [],
}: RelationshipScope & {
  sessions?: ReadonlyMap<string, OrchestrationSessionSummary>;
  agents?: AgentSummary[];
  askedChats?: readonly string[];
}) {
  const client = useQueryClient();
  const chatId = useId();
  const chats = useTaskWorkChatsQuery(identity(task), scope);
  const mutation = useSetTaskWorkChatMutation(scope);
  const [selected, setSelected] = useState('');
  const retained = useRetainedRelationship(
    'work-chats',
    scopeKey,
    chatIntent.refine(
      (input) =>
        input.task.taskId === task.id &&
        input.task.taskCreatedAt === task.createdAt,
    ),
  );
  const { request } = retained;
  const { DiscardModal } = useUnsavedGuard(!!selected || !!request, () => {
    if (!retained.clear()) return false;
    setSelected('');
    return true;
  });
  const [notice, setNotice] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [linking, setLinking] = useState(false);
  const inventoryKey = [
    'task-work-chat-candidates',
    scope.apiBase,
    scope.authorityKey,
  ] as const;
  const inventory = useQuery({
    queryKey: inventoryKey,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!scope.isCurrent()) throw new Error('Connection changed');
      const page = await fetchConversationInventory(scope.apiBase, {
        requestScope: scope,
        signal,
        limit: 100,
      });
      if (!scope.isCurrent()) throw new Error('Connection changed');
      return page;
    },
  });
  const chatsReadable = chats.isSuccess && scope.isCurrent();
  const inventoryReadable = inventory.isSuccess && scope.isCurrent();
  const readsReady = chatsReadable && inventoryReadable;
  const candidates = readsReady
    ? inventory.data.items.filter(
        (item) =>
          !askedChats.includes(item.id) &&
          !chats.data.chats.some((chat) => chat.conversationId === item.id),
      )
    : [];
  const canLink =
    !!selected &&
    !preparing &&
    !request &&
    candidates.some((item) => item.id === selected);
  function currentChats() {
    return (
      scope.isCurrent() &&
      retained.isActive() &&
      client.getQueryState(
        taskRelationshipKey(scope, identity(task), 'work-chats'),
      )?.status === 'success'
    );
  }
  function currentReads() {
    // Link preparation can outlive a failed refetch; check the live cache at admission.
    return (
      currentChats() && client.getQueryState(inventoryKey)?.status === 'success'
    );
  }
  function send(input: TaskWorkChatMutationInput) {
    if (!currentReads()) return;
    if (!retained.retain(input) || retained.blocked) return;
    mutation.mutate(input, {
      onSuccess: () => {
        if (scope.isCurrent() && retained.isActive()) {
          if (!retained.clear()) return;
          setSelected('');
        }
      },
    });
  }
  async function link() {
    if (!canLink || !currentReads()) return;
    const operationId = randomCorrelationId();
    const conversationId = selected;
    setPreparing(true);
    setNotice('');
    try {
      const candidate = await fetchTaskWorkChat(
        scope.apiBase,
        identity(task),
        conversationId,
        { requestScope: scope },
      );
      if (!scope.isCurrent() || !retained.isActive()) return;
      send({
        operationId,
        task: identity(task),
        conversationId,
        expectedRevision: candidate.revision,
        linked: true,
      });
    } catch {
      if (scope.isCurrent())
        setNotice('Chat link unavailable. Select a chat and try again.');
    } finally {
      setPreparing(false);
    }
  }
  async function open(conversationId: string) {
    if (!currentChats()) return;
    setNotice('');
    if (
      !(await openChatsStore.openConversation(conversationId, currentChats, {
        revealDock: true,
      })) &&
      scope.isCurrent()
    )
      setNotice('Chat could not be opened.');
  }
  const currentSessions = new Map(
    [...(sessions?.values() ?? [])]
      .filter(
        (session) =>
          !session.currentSessionId ||
          session.currentSessionId === session.threadId,
      )
      .map((session) => [session.conversationId ?? session.threadId, session]),
  );
  // A chat somebody linked by hand can be unlinked; one in which an agent
  // worked for the Task belongs to it.
  const linked = chatsReadable ? chats.data.chats : [];
  const rows = [
    ...linked,
    ...askedChats
      .filter((id) => !linked.some((chat) => chat.conversationId === id))
      .map((conversationId) => ({ conversationId, revision: undefined })),
  ].sort((a, b) =>
    (currentSessions.get(b.conversationId)?.updatedAt ?? '').localeCompare(
      currentSessions.get(a.conversationId)?.updatedAt ?? '',
    ),
  );
  const linkButton = !linking && !request && (
    <Button variant="ghost" tone="link" onClick={() => setLinking(true)}>
      Link a chat
    </Button>
  );
  // Also while they load: a box that turns into a link would jump.
  if (
    (chatsReadable || chats.isLoading) &&
    !rows.length &&
    linkButton &&
    !notice &&
    !retained.notice
  )
    return <div className="task-relationships">{linkButton}</div>;
  return (
    <PageSection className="task-relationships" title="Chats" region>
      {chats.isLoading && <SkeletonList count={2} label="Loading work chats" />}
      {chats.error && (
        <p role="alert">
          Work chats unavailable.{' '}
          <Button onClick={() => void chats.refetch()}>Retry</Button>
        </p>
      )}
      <ul>
        {rows.map((chat) => {
          const session = currentSessions.get(chat.conversationId);
          const { revision } = chat;
          return (
            <li key={chat.conversationId} className="task-chat-row">
              <button
                type="button"
                className="task-chat-row__open"
                onClick={() => void open(chat.conversationId)}
              >
                <TaskChatLine
                  session={session}
                  agents={agents}
                  title={
                    inventoryReadable
                      ? inventory.data.items.find(
                          (item) => item.id === chat.conversationId,
                        )?.title
                      : undefined
                  }
                />
              </button>
              {revision !== undefined && (
                <Button
                  variant="ghost"
                  disabled={!readsReady || !!request || preparing}
                  onClick={() =>
                    send({
                      operationId: randomCorrelationId(),
                      task: identity(task),
                      conversationId: chat.conversationId,
                      expectedRevision: revision,
                      linked: false,
                    })
                  }
                >
                  Unlink
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {linkButton || (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void link();
          }}
        >
          <Field htmlFor={chatId} label="Link a chat">
            <SearchableChoice
              id={chatId}
              label="Link a chat"
              noun="chats"
              value={selected}
              placeholder={
                readsReady && !candidates.length
                  ? 'No other recent chats'
                  : 'Choose a chat'
              }
              disabled={!candidates.length || !!request || preparing}
              options={candidates.map((item) => ({
                id: item.id,
                label: item.title || 'Untitled chat',
              }))}
              onChange={setSelected}
            />
          </Field>
          <Button
            disabled={!canLink}
            variant={canLink ? 'primary' : 'secondary'}
            type="submit"
          >
            Link chat
          </Button>
        </form>
      )}
      {inventory.error && (
        <p role="alert">
          Chat selection unavailable.{' '}
          <Button onClick={() => void inventory.refetch()}>
            Retry selection
          </Button>
        </p>
      )}
      {readsReady && inventory.data.hasMore && <p>Showing recent chats.</p>}
      <DiscardModal />
      {retained.notice && <p role="alert">{retained.notice}</p>}
      {request && !mutation.isPending && (
        <p role="alert">
          Chat update could not be confirmed. The change may already have been
          applied.
          <Button
            disabled={!readsReady || mutation.isPending || retained.blocked}
            onClick={() => send(request)}
          >
            Retry update
          </Button>
          <Button
            onClick={() => {
              if (!retained.clear()) return;
              setSelected('');
              mutation.reset();
            }}
          >
            Stop retrying
          </Button>
        </p>
      )}
      {notice && <p role="alert">{notice}</p>}
    </PageSection>
  );
}
