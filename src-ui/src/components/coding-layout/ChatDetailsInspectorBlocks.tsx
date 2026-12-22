import { Button } from '../Button';
import { SubagentTranscriptCard } from '../chat/SubagentTranscriptCard';
import { foldTranscriptChildren } from '../chat/transcriptChildProjection';
import type { SessionContextCardProps } from '../chat-dock/SessionContextCard';
import { ConversationConnectionProvider } from '../conversation/ConversationConnectionContext';
import { Empty, ErrorState, SkeletonBlock } from '../state';
import {
  type ChatInspectorData,
  ChatInspectorDetails,
} from './ChatInspectorDetails';
import { EngineHistory, useChatInspectorLineage } from './ChatInspectorLineage';
import './ChatCodingInspectorPanel.css';

/**
 * The /chats inspector's Details blocks, mounted in Details' one scroll (the
 * owner's no-tabs-inside-tabs ruling, N-1): Work's top carries what is
 * running with its checkout, linked changes, lineage and delegated work;
 * Usage carries the bound account's week and the chat's engine history.
 * Each mounts only while its section is open, so its reads wait for it.
 */
interface BlocksProps {
  data: ChatInspectorData;
  details: SessionContextCardProps;
  checkout?: { projectSlug: string; workingDir: string };
}

function useLineage(data: ChatInspectorData, enabled = true) {
  return useChatInspectorLineage(
    data.conversationId,
    data.apiBase,
    data.requestScope,
    enabled,
  );
}

/**
 * Details opens short: what runs the chat and what it is doing, with its
 * checkout, lead the scroll above the folded sections.
 */
export function ChatDetailsNow({
  data,
  details,
  checkout,
  onOpenChanges,
  onOpenFiles,
}: BlocksProps & { onOpenChanges: () => void; onOpenFiles: () => void }) {
  // Now running needs no lineage; the read waits for Work or Usage.
  const history = useLineage(data, false);
  return (
    <ChatInspectorDetails
      data={data}
      details={details}
      history={history}
      checkout={checkout}
      only={['running']}
      customize={false}
      onOpenChanges={onOpenChanges}
      onOpenFiles={onOpenFiles}
    />
  );
}

export function ChatDetailsOverview({
  data,
  details,
  checkout,
  onOpenUsage,
  onOpenChanges,
  onOpenFiles,
}: BlocksProps & {
  onOpenUsage: () => void;
  onOpenChanges: () => void;
  onOpenFiles: () => void;
}) {
  const history = useLineage(data);
  return (
    <>
      <ChatInspectorDetails
        data={data}
        details={details}
        history={history}
        checkout={checkout}
        only={['checks', 'lineage']}
        onOpenUsage={onOpenUsage}
        onOpenChanges={onOpenChanges}
        onOpenFiles={onOpenFiles}
      />
      <Delegated data={data} details={details} history={history} />
    </>
  );
}

function Delegated({
  data,
  details,
  history,
}: BlocksProps & { history: ReturnType<typeof useChatInspectorLineage> }) {
  const running = details.details?.runningWork;
  const work = [...foldTranscriptChildren(history.data?.events)].filter(
    ([, child]) => child.item.status !== 'running' || !running,
  );
  return (
    <section className="chat-inspector__details" aria-label="Delegated">
      <h3>Delegated</h3>
      {history.isLoading ? (
        <SkeletonBlock count={1} label="Loading delegated work" />
      ) : history.isError ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read delegated work"
          action={<Button onClick={() => void history.refetch()}>Retry</Button>}
        />
      ) : work.length > 0 ? (
        <ConversationConnectionProvider
          value={{
            apiBase: data.apiBase,
            requestScope: data.requestScope ?? undefined,
            station: data.station,
          }}
        >
          {work.map(([key, child]) => (
            <SubagentTranscriptCard
              key={key}
              child={{ ...child, stationName: data.where }}
            />
          ))}
        </ConversationConnectionProvider>
      ) : !running ? (
        <Empty
          variant="compact"
          label="Nothing here yet"
          description="Work this chat delegates to other agents appears here."
        />
      ) : null}
    </section>
  );
}

export function ChatDetailsUsageMore({ data, details }: BlocksProps) {
  const history = useLineage(data);
  return (
    <>
      <ChatInspectorDetails
        data={data}
        details={details}
        history={history}
        only={['usage']}
        customize={false}
        onOpenChanges={() => {}}
        onOpenFiles={() => {}}
      />
      {data.station?.routeKind !== 'relay' && (
        <EngineHistory history={history} />
      )}
    </>
  );
}
