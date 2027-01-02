import { orchestrationLifecycleLabel } from '@kontourai/station-contracts/session-attention';
import {
  sessionNeedsLabel,
  taskWorkNowWords,
} from '@kontourai/station-contracts/task-lane';
import { useOrchestrationSessionsQuery } from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { currentExecution } from '../views/project-page/task-run-session';

export interface AgentNeeds {
  /** Behind the agent's name: "needs your approval". */
  words: string;
  /** The board's label for the same step: "Approve…". */
  action: string;
}

/**
 * What an agent at work in a room waits for. The room knows only that a run
 * is open; that it waits for a person is known by its chat, so the room reads
 * it from there and says the same as the Task's status and the board.
 */
export function useAgentNeeds(): (sessionId: string) => AgentNeeds | undefined {
  const { data } = useOrchestrationSessionsQuery();
  return useMemo(() => {
    const sessions = new Map(data?.map((run) => [run.threadId, run]));
    return (sessionId) => {
      const run = currentExecution(sessions, sessionId);
      if (
        run === 'unreadable' ||
        orchestrationLifecycleLabel(run) !== 'Needs attention'
      )
        return undefined;
      return {
        words: taskWorkNowWords({ kind: 'answer', run }, '').text.trim(),
        action: sessionNeedsLabel(run),
      };
    };
  }, [data]);
}
