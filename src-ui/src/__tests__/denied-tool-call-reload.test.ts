import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { describe, expect, test } from 'vitest';
import { toolCallOutcomes } from '../components/chat/tool-call-labels';
import realEvents from './fixtures/denied-station-agent-events.json';

/**
 * A call the person denied reads "User denied" after a reload, the way it did
 * live, whichever way the engine closed the call afterwards. The projection
 * here is the one a reload folds the stored events through.
 */
let sequence = 0;
const ev = (
  event: Partial<CanonicalRuntimeEvent> & { method: string },
): CanonicalRuntimeEvent =>
  ({
    eventId: `d${sequence++}`,
    provider: 'claude',
    threadId: 't1',
    createdAt: '2026-06-27T00:00:00.000Z',
    ...event,
  }) as unknown as CanonicalRuntimeEvent;

const opened = () => [
  ev({ method: 'turn.started', turnId: 't-1', prompt: 'Clean up' }),
  ev({
    method: 'tool.started',
    turnId: 't-1',
    toolCallId: 'c1',
    toolName: 'Bash',
    arguments: { command: 'rm -rf build' },
  }),
  ev({
    method: 'request.opened',
    requestId: 'req-c1',
    requestType: 'approval',
    payload: { toolName: 'Bash', toolCallId: 'c1' },
  }),
  ev({ method: 'request.resolved', requestId: 'req-c1', status: 'denied' }),
];

const wordsAfterReload = (events: CanonicalRuntimeEvent[]) => {
  const part = projectRuntimeEventsToMessages(events)
    .flatMap((message) => message.parts)
    .find((candidate) => candidate.type === 'tool-invocation');
  expect(part).toBeTruthy();
  return toolCallOutcomes(part as Parameters<typeof toolCallOutcomes>[0]).map(
    (outcome) => outcome.word,
  );
};

describe('a denied tool call after a reload', () => {
  test('whose turn then ended with the call still open reads User denied, not No result recorded', () => {
    expect(
      wordsAfterReload([
        ...opened(),
        ev({ method: 'turn.completed', turnId: 't-1', outputText: 'Okay.' }),
      ]),
    ).toEqual(['User denied']);
  });

  test('that the engine closed as unresolved reads User denied once, not both phrases', () => {
    expect(
      wordsAfterReload([
        ...opened(),
        ev({
          method: 'tool.completed',
          turnId: 't-1',
          toolCallId: 'c1',
          toolName: 'Bash',
          status: 'unresolved',
          output: '',
        }),
        ev({ method: 'turn.completed', turnId: 't-1', outputText: 'Okay.' }),
      ]),
    ).toEqual(['User denied']);
  });

  test('whose close arrived before the decision is recorded reads User denied, whichever way it closed', () => {
    const [start, tool, request, decision] = opened();
    for (const status of ['unresolved', 'error', 'success'] as const) {
      expect(
        wordsAfterReload([
          start!,
          tool!,
          request!,
          ev({
            method: 'tool.completed',
            turnId: 't-1',
            toolCallId: 'c1',
            toolName: 'Bash',
            status,
            output: '',
          }),
          decision!,
          ev({ method: 'turn.completed', turnId: 't-1' }),
        ]),
      ).toEqual(['User denied']);
    }
  });

  test('that the engine closed as an error reads User denied, not Failed', () => {
    expect(
      wordsAfterReload([
        ...opened(),
        ev({
          method: 'tool.completed',
          turnId: 't-1',
          toolCallId: 'c1',
          toolName: 'Bash',
          status: 'error',
          error: 'The user denied this tool call',
        }),
        ev({ method: 'turn.completed', turnId: 't-1' }),
      ]),
    ).toEqual(['User denied']);
  });
});

describe('a denied tool call, from the events the Station really stored', () => {
  // The Ollama adapter asks for the approval BEFORE it records the tool's own
  // start, and names the tool without a call id. Captured from the lane
  // instance with the scripted model and the real approval route.
  const stored = (realEvents as { events: Array<Record<string, unknown>> })
    .events as unknown as CanonicalRuntimeEvent[];

  const rows = () =>
    projectRuntimeEventsToMessages(stored).flatMap((message) => message.parts);

  test('the tool row itself carries the denial, and the decision record is not left beside it', () => {
    const parts = rows();
    const tool = parts.find((part) => part.type === 'tool-invocation');
    expect(tool).toMatchObject({
      toolName: 'stationControl_deleteAgent',
      approvalStatus: 'user-denied',
      needsApproval: false,
    });
    expect(parts.filter((part) => part.type === 'input-request')).toEqual([]);
  });

  test('after a reload it reads User denied once and never No result recorded', () => {
    const tool = rows().find((part) => part.type === 'tool-invocation');
    expect(
      toolCallOutcomes(tool as Parameters<typeof toolCallOutcomes>[0]).map(
        (outcome) => outcome.word,
      ),
    ).toEqual(['User denied']);
  });

  test('a request that arrives with no tool ever starting keeps its own record', () => {
    const withoutTool = stored.filter(
      (event) => (event as { method: string }).method !== 'tool.started',
    );
    const parts = projectRuntimeEventsToMessages(withoutTool).flatMap(
      (message) => message.parts,
    );
    expect(parts.filter((part) => part.type === 'input-request')).toHaveLength(
      1,
    );
  });
});
