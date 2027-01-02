import { childWorkKindOf } from '@kontourai/station-contracts/child-work';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type {
  ConversationListItem,
  OrchestrationConversationEventWindow,
} from '@kontourai/station-contracts/orchestration';
import {
  type ApiRequestScope,
  fetchOrchestrationConversationEventWindow,
} from '@kontourai/station-sdk';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useModelName } from '../../contexts/ModelNameContext';
import { modelIdLabels } from '../../utils/modelCapabilities';
import { Button } from '../Button';
import { ChoiceMenu } from '../ChoiceMenu';
import { foldTranscriptChildren } from '../chat/transcriptChildProjection';
import { BrandIcon } from '../icons/BrandIcon';
import { EngineGlyph } from '../icons/Glyph';
import { ErrorState, SkeletonBlock } from '../state';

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
  label,
  lineage,
  history,
  elsewhere = false,
}: {
  label: string;
  /**
   * Details lists delegated work under Delegated and engine history under
   * Usage; its Lineage keeps only what those cannot show (parent, side
   * chats, model switches).
   */
  elsewhere?: boolean;
  lineage?: {
    parent?: string;
    children: readonly string[];
    inventory: ReadonlyMap<string, Pick<ConversationListItem, 'title'>>;
    onOpen: (id: string) => void;
  };
  history: ReturnType<typeof useChatInspectorLineage>;
}) {
  const events = history.data?.events;
  const modelName = useModelName();
  const work = elsewhere
    ? []
    : [...foldTranscriptChildren(events).values()].filter(
        ({ item }) => childWorkKindOf(item) === 'agent',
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
  const nameOf = modelIdLabels(
    modelSwitches.flatMap(({ before, model }) => [before, model]),
    modelName,
  );
  const hasSessions =
    !elsewhere &&
    ((history.data?.sessionLineage?.length ?? 0) > 1 ||
      !!history.data?.handoffs?.length);

  if (
    !history.isLoading &&
    !history.isError &&
    !lineage?.parent &&
    !lineage?.children.length &&
    !hasSessions &&
    !modelSwitches.length &&
    !work.length
  )
    return null;

  return (
    <section aria-label={label}>
      <h3>{label}</h3>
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
      {!elsewhere && <EngineHistory history={history} />}
      <ul className="chat-inspector__list">
        {modelSwitches.map(({ before, model, event }) => (
          <li key={event.eventId} title={`${before} → ${model}`}>
            {nameOf(before)} → {nameOf(model)}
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
      {history.data?.hasMore &&
        (modelSwitches.length > 0 || work.length > 0) && (
          <p>Model switches and subagents shown for recent turns.</p>
        )}
    </section>
  );
}

export function EngineHistory({
  history,
}: {
  history: ReturnType<typeof useChatInspectorLineage>;
}) {
  return (
    <>
      {history.isLoading && <SkeletonBlock count={1} label="Loading lineage" />}
      {history.isError && (
        <ErrorState
          variant="compact"
          title="Couldn’t read chat history"
          action={<Button onClick={() => void history.refetch()}>Retry</Button>}
        />
      )}
      {history.data && (
        <SessionHistory key={history.data.conversationId} data={history.data} />
      )}
    </>
  );
}

const pageSize = 3;
function SessionHistory({
  data,
}: {
  data: OrchestrationConversationEventWindow;
}) {
  const [page, setPage] = useState(0);
  const handoffs = data.handoffs ?? [];
  const modelName = useModelName();
  const nameOf = modelIdLabels(
    handoffs.flatMap(({ targetModelId }) =>
      targetModelId ? [targetModelId] : [],
    ),
    modelName,
  );
  // Older hosts supply handoffs without the full session list. Keep the
  // original session visible without guessing its engine from today's pick.
  const sessions: NonNullable<typeof data.sessionLineage> =
    data.sessionLineage ??
    (handoffs.length
      ? [
          { sessionId: handoffs[0].predecessorSessionId },
          ...handoffs.map(({ sessionId }) => ({ sessionId })),
        ]
      : []);
  const count = sessions.length;
  if (count < 2) return null;
  const pages = Math.ceil(count / pageSize);
  const active = Math.min(page, pages - 1);
  const end = count - active * pageSize;
  const start = Math.max(0, end - pageSize);
  return (
    <section className="chat-inspector__history" aria-label="Engine history">
      <div className="chat-inspector__history-heading">
        <h4>Engine history</h4>
        {pages > 1 && (
          <ChoiceMenu
            label="Sessions"
            value={String(active)}
            onChange={(value) => setPage(Number(value))}
            options={Array.from({ length: pages }, (_, index) => {
              const last = count - index * pageSize;
              const first = Math.max(1, last - pageSize + 1);
              return {
                id: String(index),
                label: `${first === last ? first : `${first}–${last}`} of ${count}`,
              };
            })}
          />
        )}
      </div>
      <ol reversed start={end} aria-live="polite">
        {sessions
          .slice(start, end)
          .reverse()
          .map((session) => {
            const handoff = handoffs.find(
              (h) => h.sessionId === session.sessionId,
            );
            const provider = session.provider ?? handoff?.targetProvider;
            const engine =
              provider && (engineDisplayLabel(provider) ?? provider);
            // Only the recorded display name: an Agent's slug is internal,
            // and a session without one shows the gap.
            const agent = session.agentDisplayName;
            const current = session.sessionId === data.currentSessionId;
            return (
              <li
                key={session.sessionId}
                aria-current={current ? 'step' : undefined}
              >
                <BrandIcon
                  name=""
                  engineId={provider}
                  size={24}
                  fallback={<EngineGlyph />}
                />
                <div>
                  <p>
                    <strong>{engine || 'Unknown engine'}</strong>
                    {current && ' · Current'}
                  </p>
                  <div title={handoff?.targetModelId}>
                    {[
                      agent !== engine && agent,
                      handoff?.targetModelId && nameOf(handoff.targetModelId),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
              </li>
            );
          })}
      </ol>
    </section>
  );
}
