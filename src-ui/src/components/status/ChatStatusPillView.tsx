import { childWorkKindOf } from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { stationPartitionKey } from '../../connections/station-state';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import { useToolNameWordsReady } from '../../utils/tool-name-words';
import { withReportedChildWork } from '../../workspace-panes/agents/reportedChildWork';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';
import { ChatStatusPill } from './ChatStatusPill';
import { type ChatStatusInput, deriveChatStatus } from './chatStatus';
import { ScheduledCheckBackContext } from './ScheduledCheckBackContext';

/**
 * The lazily loaded half of the chat pane's status pill: derivation and
 * rendering. Kept out of the entry chunk; `useChatStatusPill` loads it.
 */
export function ChatStatusPillView({
  input,
  sessionSummary,
  stopControl,
  onRevealApproval,
  onRepair,
  onResync,
  onRecoveryFocus,
  onMounted,
  onOpenAgents,
  onHost,
}: {
  input: ChatStatusInput;
  sessionSummary?: OrchestrationSessionSummary | null;
  stopControl?: import('react').ReactNode;
  onRevealApproval: () => void;
  onRepair: () => void;
  /** Re-reads the conversation; absent leaves an unobservable pill inert. */
  onResync?: () => void;
  /** Focus the recovered composer without changing its write permission. */
  onRecoveryFocus?: () => boolean;
  /** The pill is on screen: its host may hand it the chat's status. */
  onMounted: () => void;
  /** Opens this chat's Agents list; see `ChatStatusPill`. */
  onOpenAgents?: () => void;
  /** Receives the pill's host element; see `ChatStatusPill`. */
  onHost?: (element: HTMLElement | null) => void;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports the mount once.
  useEffect(onMounted, []);
  const checkBack = useContext(ScheduledCheckBackContext);
  const connection = useOptionalConversationConnection();
  const partition = stationPartitionKey(
    connection?.station ?? connection?.apiBase,
  );
  const observation = useSyncExternalStore(childWorkGlobalStore.subscribe, () =>
    childWorkGlobalStore.getPartition(partition),
  );
  const agents = useMemo(() => {
    if (!sessionSummary || !connection || connection.record) return [];
    const registry = withReportedChildWork(observation.registry, [
      sessionSummary,
    ]);
    return Object.values(registry.items).filter(
      (item) =>
        item.reporterThreadId === sessionSummary.threadId &&
        item.status === 'running' &&
        childWorkKindOf(item) === 'agent',
    );
  }, [connection, observation, sessionSummary]);
  const { enabled: showRunningTool } = useChatWorkspacePreview();
  // Re-render once the running tool's words load; they load only while a
  // tool is running.
  useToolNameWordsReady(
    showRunningTool && (input.activity?.runningTools?.length ?? 0) > 0,
  );
  const status = deriveChatStatus(
    agents?.length && !input.backgroundWork
      ? {
          ...input,
          showRunningTool,
          backgroundWork: {
            agent: agents.length,
            command: 0,
            monitor: 0,
            tool: 0,
          },
        }
      : { ...input, showRunningTool },
  );
  const combine = !!checkBack && (!status || status.kind === 'working');
  return (
    <>
      {checkBack && !combine && checkBack.notes}
      <ChatStatusPill
        status={
          status ??
          (checkBack
            ? {
                kind: 'waiting',
                label: 'Waiting',
                tone: 'neutral',
                glyph: 'idle',
                details: [],
                action: 'details',
              }
            : undefined)
        }
        checkBack={combine ? checkBack : undefined}
        activeTurnSince={input.turnLive ? status?.clockFrom : undefined}
        runningChildren={agents}
        onOpenAgents={onOpenAgents}
        stopControl={stopControl}
        onRevealApproval={onRevealApproval}
        onRepair={onRepair}
        onResync={onResync}
        onRecoveryFocus={onRecoveryFocus}
        onHost={onHost}
      />
    </>
  );
}
