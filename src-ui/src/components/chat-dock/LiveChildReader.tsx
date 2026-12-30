import { parseEngineId } from '@kontourai/station-contracts/agent-identity';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { stationPartitionKey } from '../../connections/station-state';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import {
  childWorkResultText,
  childWorkStatusLabel,
  childWorkSummaryLabel,
  formatChildWorkElapsed,
} from '../../utils/child-work-display';
import { parseEpochMs } from '../../utils/parseEpochMs';
import { Button } from '../Button';
import type { ChildInstructionDrafts } from '../chat/ChildWorkInstructionPanel';
import type { ChildTranscriptInstructions } from '../chat/childInstructionTimeline';
import { LazyChildWorkInstructionPanel } from '../chat/LazyChildWorkInstructionPanel';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { AskParent, ChildChatTarget } from './ChildChatNavigationContext';

const loadEngineTranscript = () =>
  import('../../workspace-panes/agents/ChildWorkTranscript').then((module) => ({
    default: module.ChildWorkTranscript,
  }));
const loadSessionTranscript = () =>
  import('../conversation/ConversationReader').then((module) => ({
    default: module.SessionConversationReader,
  }));

export default function LiveChildReader({
  entry,
  index,
  parent: parentActions,
  mayInstruct,
  drafts,
}: {
  drafts: ChildInstructionDrafts;
  entry: ChildChatTarget;
  index: number;
  parent: { title: string; open: () => void; ask?: AskParent };
  mayInstruct: boolean;
}) {
  const read = useCallback(
    () =>
      childWorkGlobalStore.getPartition(
        stationPartitionKey(
          entry.connection.station ?? entry.connection.apiBase,
        ),
      ),
    [entry.connection.station, entry.connection.apiBase],
  );
  const global = useSyncExternalStore(
    childWorkGlobalStore.subscribe,
    read,
    read,
  );
  const observed = Object.values(global.registry.items).find(
    (item) =>
      item.reporterThreadId === entry.threadId &&
      item.childId === entry.childId,
  );
  const [observe, setObserve] = useState(true);
  // The instructions the panel below sent, drawn in the transcript above it.
  const [instructions, setInstructions] =
    useState<ChildTranscriptInstructions | null>(null);
  const sessions = useOrchestrationSessionsQuery(
    {
      readTarget: entry.connection.station,
      enabled: observe,
      // An external child intent may be newer than the cached parent inventory.
      refetchOnMount: 'always',
      retry: false,
    },
    entry.connection.requestScope,
  );
  const parent = sessions.data?.find(
    (session) => session.threadId === entry.threadId,
  );
  const reported = parent?.childWork?.children;
  const reportedItem =
    reported?.observability === 'reported'
      ? [...reported.running, ...(reported.settled ?? [])].find(
          (item) => item.childId === entry.childId,
        )
      : undefined;
  const item =
    observed?.status !== 'running' && observed
      ? observed
      : reportedItem?.status !== 'running' && reportedItem
        ? reportedItem
        : (observed ?? reportedItem);
  const running = entry.childId
    ? item?.status === 'running'
    : parent?.childWork?.asChild?.status === 'running';
  useEffect(() => {
    if (sessions.isSuccess || observed) setObserve(running);
  }, [running, sessions.isSuccess, observed]);
  const revision = JSON.stringify(item ?? parent?.childWork?.asChild ?? null);
  const engine = parseEngineId(entry.engineId ?? parent?.provider);
  const control = resolveEngineCapabilityMatrix(null, {
    engineId: engine ?? undefined,
  }).subagentControl;
  const identity = [engine && engineDisplayLabel(engine), item?.model?.id]
    .filter(Boolean)
    .join(' · ');
  const start = parseEpochMs(item?.startedAt);
  const end = parseEpochMs(item?.endedAt);
  const duration =
    start !== undefined && end !== undefined && end >= start
      ? end - start
      : item?.usage?.durationMs;
  const result =
    item && !running && childWorkResultText(item, item.title ?? entry.title);
  return entry.childId ? (
    <>
      <div className="child-chat-pane__history">
        <LazyBoundary
          load={loadEngineTranscript}
          componentProps={{
            id: `child-chat-${index}`,
            threadId: entry.threadId,
            childId: entry.childId,
            title: item?.title ?? entry.title,
            engineId: entry.engineId ?? parent?.provider,
            running,
            revision,
            instructions: instructions ?? undefined,
          }}
          pending={<SkeletonBlock count={2} label="Reading subagent" />}
        />
      </div>
      {item ? (
        <LazyChildWorkInstructionPanel
          key={JSON.stringify([
            entry.connection.station?.runtimeKey,
            entry.connection.requestScope?.authorityKey,
            entry.threadId,
            entry.childId,
          ])}
          threadId={entry.threadId}
          childId={entry.childId}
          turnId={item.controls?.steer?.turnId}
          running={running}
          statusLabel={
            item.status === 'completed' &&
            !item.cutOff &&
            duration !== undefined
              ? 'Completed in ' + formatChildWorkElapsed(duration)
              : childWorkStatusLabel(item)
          }
          name={item.title || entry.title}
          historyAvailable={!!item.transcript || !!item.controls?.steer}
          composer={{
            run: {
              engineId: engine ?? undefined,
              engineLabel: engine
                ? (engineDisplayLabel(engine) ?? undefined)
                : undefined,
              model: item.model?.id,
              images: item.controls?.steer?.images === true,
            },
            result: result
              ? {
                  label: childWorkSummaryLabel(item?.result?.source),
                  text: result,
                }
              : undefined,
            parent: {
              ...parentActions,
              ask:
                mayInstruct &&
                control.state === 'wired' &&
                control.askThroughParent &&
                !item.controls?.steer
                  ? parentActions.ask
                  : undefined,
            },
            canContinue: mayInstruct,
            drafts,
            onInstructions: setInstructions,
          }}
        />
      ) : (
        <div className="child-chat-pane__record">
          {identity && `${identity} · `}View only
          <Button size="sm" variant="secondary" onClick={parentActions.open}>
            Open parent
          </Button>
        </div>
      )}
    </>
  ) : (
    <LazyBoundary
      load={loadSessionTranscript}
      componentProps={{
        session: { threadId: entry.threadId },
        agentLabel: entry.title,
        isStreaming: running,
      }}
      pending={<SkeletonBlock count={2} label="Reading delegate" />}
    />
  );
}
