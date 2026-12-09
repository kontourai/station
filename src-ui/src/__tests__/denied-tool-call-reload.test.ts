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

describe('the same denial for every order an adapter records it in', () => {
  const stored = (realEvents as { events: Array<Record<string, unknown>> })
    .events as unknown as CanonicalRuntimeEvent[];
  const method = (event: CanonicalRuntimeEvent) =>
    (event as { method: string }).method;
  const call = stored.find((event) => method(event) === 'tool.started') as {
    toolCallId: string;
  };
  const request = stored.find(
    (event) => method(event) === 'request.opened',
  ) as unknown as { payload: Record<string, unknown> };

  /** The stored events with only the opening request changed. */
  const withRequest = (payload: Record<string, unknown>, title?: string) =>
    stored.map((event) =>
      (event as unknown) === request
        ? ({
            ...(event as object),
            ...(title === undefined ? {} : { title }),
            payload,
          } as unknown as CanonicalRuntimeEvent)
        : event,
    );

  const fold = (events: CanonicalRuntimeEvent[]) => {
    const parts = projectRuntimeEventsToMessages(events).flatMap(
      (message) => message.parts,
    );
    return {
      records: parts.filter((part) => part.type === 'input-request'),
      words: parts
        .filter((part) => part.type === 'tool-invocation')
        .map((part) =>
          toolCallOutcomes(part as Parameters<typeof toolCallOutcomes>[0]).map(
            (outcome) => outcome.word,
          ),
        ),
    };
  };

  const orders: Array<[string, Record<string, unknown>, string?]> = [
    // The request names the tool and no call (the Ollama adapter).
    ['tool name only', request.payload],
    // The request names the exact call that has not started yet.
    [
      'exact call id, before the call starts',
      { ...request.payload, toolCallId: call.toolCallId },
    ],
    // Codex: the request names its item, as `mapServerRequestToEvent` shapes
    // it for a command approval ({ itemId, command }), with no tool name.
    [
      'Codex item id, before the call starts',
      { itemId: call.toolCallId, command: 'pwd' },
      'pwd',
    ],
  ];

  test.each(orders)(
    '%s: one row reads User denied once, and no separate record is left',
    (_name, payload, title) => {
      const { records, words } = fold(withRequest(payload, title));
      expect(records).toEqual([]);
      expect(words).toEqual([['User denied']]);
    },
  );

  test('the Codex request after the call has started binds by item id too', () => {
    const reordered = [
      ...stored.filter((event) => method(event) !== 'request.opened'),
    ];
    const at = reordered.findIndex((event) => method(event) === 'tool.started');
    const opened = {
      ...(request as object),
      title: 'pwd',
      payload: { itemId: call.toolCallId, command: 'pwd' },
    } as unknown as CanonicalRuntimeEvent;
    reordered.splice(at + 1, 0, opened);
    const { records, words } = fold(reordered);
    expect(records).toEqual([]);
    expect(words).toEqual([['User denied']]);
  });

  test('a request that names a different call is not bound to this one', () => {
    const { records, words } = fold(
      withRequest({ itemId: 'another-call', command: 'pwd' }, 'pwd'),
    );
    expect(records).toHaveLength(1);
    expect(words).toEqual([['No result recorded']]);
  });
});
