import { childWorkKindOf } from '@kontourai/station-contracts/child-work';
import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import {
  type ApiRequestScope,
  fetchOrchestrationConversationEventWindow,
} from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { Button } from '../Button';
import { foldTranscriptChildren } from '../chat/transcriptChildProjection';
import { Empty, ErrorState, SkeletonBlock } from '../state';

export function useChatInspectorLineage(
  conversationId: string,
  apiBase: string,
  scope: ApiRequestScope | null | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      'chat-inspector-lineage',
      apiBase,
      scope?.authorityKey,
      conversationId,
    ],
    queryFn: ({ signal }) =>
      fetchOrchestrationConversationEventWindow(
        conversationId,
        apiBase,
        { direction: 'newest', turnLimit: 20 },
        { requestScope: scope ?? undefined, signal },
      ),
    enabled: enabled && !!conversationId && !!scope,
    refetchInterval: 15_000,
    retry: false,
  });
}

export function InspectorLineage({
  lineage,
  history,
}: {
  lineage?: {
    parent?: string;
    children: readonly string[];
    inventory: ReadonlyMap<string, Pick<ConversationListItem, 'title'>>;
    onOpen: (id: string) => void;
  };
  history: ReturnType<typeof useChatInspectorLineage>;
}) {
  const events = history.data?.events;
  const work = [...foldTranscriptChildren(events).values()].filter(
    ({ item }) => childWorkKindOf(item) === 'agent',
  );
  const sessions = new Map(
    history.data?.sessionLineage?.map((session) => [
      session.sessionId,
      session,
    ]),
  );
  const turns = new Map<string, string>();
  const modelSwitches =
    events?.flatMap(({ event }) => {
      const model =
        event.method === 'session.configured' ? event.model : undefined;
      if (!model) return [];
      const previous = turns.get(event.threadId);
      turns.set(event.threadId, model);
      return previous && previous !== model
        ? [{ before: previous, model, event }]
        : [];
    }) ?? [];
  const handoffs = history.data?.handoffs ?? [];

  return (
    <>
      {lineage?.parent && (
        <div>
          <span>Forked from </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => lineage.onOpen(lineage.parent!)}
          >
            {lineage.inventory.get(lineage.parent)?.title || 'Parent chat'}
          </Button>
        </div>
      )}
      <ul className="chat-inspector__list">
        {modelSwitches.map(({ before, model, event }) => (
          <li key={event.eventId}>
            {before} → {model}
          </li>
        ))}
        {handoffs.map((handoff) => (
          <li key={handoff.sessionId}>
            {sessions.get(handoff.sessionId)?.agentDisplayName ??
              handoff.targetAgentId}
            {handoff.targetModelId && ` · ${handoff.targetModelId}`}
            {' · Model or agent switched'}
          </li>
        ))}
        {work.map(({ item }) => (
          <li key={JSON.stringify([item.reporterThreadId, item.childId])}>
            {item.title ?? 'Subagent'} · Subagent
          </li>
        ))}
        {lineage?.children.map((id) => (
          <li key={id}>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => lineage.onOpen(id)}
            >
              {lineage.inventory.get(id)?.title || 'Side chat'}
            </Button>
            {' · Side chat'}
          </li>
        ))}
      </ul>
      {history.isLoading && <SkeletonBlock count={1} label="Loading lineage" />}
      {history.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t read chat history"
          action={<Button onClick={() => void history.refetch()}>Retry</Button>}
        />
      )}
      {history.data?.hasMore &&
        (modelSwitches.length > 0 || work.length > 0) && (
          <p>Model switches and subagents shown for recent turns.</p>
        )}
      {!history.isLoading &&
        !history.isError &&
        !lineage?.parent &&
        !lineage?.children.length &&
        !handoffs.length &&
        !modelSwitches.length &&
        !work.length && (
          <Empty variant="compact" label="Nothing recorded yet" />
        )}
    </>
  );
}
