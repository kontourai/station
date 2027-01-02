import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, it } from 'vitest';
import { frameAgentMessage } from '../agent-message-frame.js';
import {
  FORCED_STOP_REASON,
  projectRuntimeEventsToMessages,
  TURN_COMPLETED_AFTER_INTERRUPTION_CODE,
  TURN_ENGINE_ENDED_MESSAGE,
  TURN_OBSERVATION_LOST_MESSAGE,
  turnInterruptedContinueBoundaryId,
  turnInterruptedContinueClientTurnId,
} from '../runtime-event-projection.js';

const base = {
  provider: 'claude',
  threadId: 't1',
  createdAt: '2026-06-27T00:00:00.000Z',
};
let n = 0;
const ev = (
  e: Partial<CanonicalRuntimeEvent> & { method: string },
): CanonicalRuntimeEvent =>
  ({ eventId: `e${n++}`, ...base, ...e }) as unknown as CanonicalRuntimeEvent;

describe('projectRuntimeEventsToMessages', () => {
  it('shows a partial answer and one unknown outcome until the same invocation settles', () => {
    const identity = { turnId: 'accepted', invocationId: 'call' };
    const events = [
      ev({ ...identity, method: 'turn.started', prompt: 'Review' }),
      ev({
        ...identity,
        method: 'content.text-delta',
        delta: 'Partial answer',
      }),
      ev({
        ...identity,
        method: 'session.state-changed',
        sessionId: 't1',
        sessionState: 'blocked',
        turnObservationLost: {
          boundaryId: 'b',
          providerTurnId: identity.turnId,
          invocationId: identity.invocationId,
        },
      }),
      ev({ method: 'runtime.warning', message: 'Observation interrupted' }),
    ];
    const project = (...more: CanonicalRuntimeEvent[]) =>
      projectRuntimeEventsToMessages([...events, ...more], {
        markEndedTurns: true,
      });
    const open = project();
    expect(open.map((row) => row.role)).toEqual([
      'user',
      'assistant',
      'system',
    ]);
    expect(open[1]?.parts).toEqual([{ type: 'text', text: 'Partial answer' }]);
    expect(open[1]?.metadata?.turnEnded).toBeUndefined();
    expect(open[2]?.metadata).toMatchObject({
      sessionId: 't1',
      turnId: 'accepted',
      turnObservationLost: true,
    });
    expect(open[2]?.metadata?.interruptedTurnBoundaryId).toBeUndefined();
    expect(open[2]?.parts[0]?.text).toContain('Check the result');
    const receiptCount = (...more: CanonicalRuntimeEvent[]) =>
      project(...more).filter((row) => row.metadata?.turnObservationLost)
        .length;
    for (const stale of [
      ev({
        ...identity,
        method: 'turn.completed',
        invocationId: 'stale',
        outputText: 'Wrong completion',
      }),
      ev({ ...identity, method: 'turn.aborted', recoveryTerminal: true }),
    ]) {
      expect.soft(project(stale)).toEqual(open);
      const later = project(
        stale,
        ev({
          ...identity,
          method: 'turn.completed',
          outputText: 'Partial answer settled',
        }),
      );
      expect.soft(later.map((row) => row.role)).toEqual(['user', 'assistant']);
      expect
        .soft(later[1]?.parts)
        .toEqual([{ type: 'text', text: 'Partial answer settled' }]);
      expect.soft(later[1]?.metadata?.turnEnded).toBe('completed');
    }
    expect(
      receiptCount(
        ev({ ...identity, method: 'turn.completed', threadId: 'other' }),
      ),
    ).toBe(1);
    expect(
      receiptCount(
        ev({ ...identity, method: 'turn.started', inputKind: 'steer' }),
      ),
    ).toBe(1);
    expect(
      receiptCount(
        ev({ method: 'turn.started', turnId: 'next', invocationId: 'new' }),
      ),
    ).toBe(0);
    const settled = project(
      ev({ ...identity, method: 'turn.completed', finishReason: 'stop' }),
    );
    expect(settled.map((row) => row.role)).toEqual(['user', 'assistant']);
    expect(settled[1]?.parts).toEqual(open[1]?.parts);
    expect(settled[1]?.metadata?.turnEnded).toBe('completed');
  });

  it('gives a cut-off answer one explanation, whether or not Station lost its ending', () => {
    const turn = { turnId: 'cut', invocationId: 'call' };
    const started = [
      ev({ ...turn, method: 'turn.started', prompt: 'Review' }),
      ev({ ...turn, method: 'content.text-delta', delta: 'Half an answer' }),
    ];
    const lost = ev({
      ...turn,
      method: 'session.state-changed',
      sessionId: 't1',
      sessionState: 'blocked',
      turnObservationLost: {
        boundaryId: 'b',
        providerTurnId: turn.turnId,
        invocationId: turn.invocationId,
      },
    });
    const cutOff = (invocationId: string) =>
      ev({
        ...turn,
        method: 'turn.aborted',
        invocationId,
        reason: 'stream_ended_without_finish',
      });
    const said = (...events: CanonicalRuntimeEvent[]) =>
      projectRuntimeEventsToMessages(events, { markEndedTurns: true })
        .filter((row) => row.role !== 'user')
        .flatMap((row) => row.parts.map((part) => part.text));
    const endedEarly =
      '_The response ended early. Check the work before continuing._';

    expect(said(...started, cutOff('call'))).toEqual([
      'Half an answer',
      endedEarly,
    ]);
    // Lost, then an ending that is not this invocation's: only the loss.
    const stillLost = said(...started, lost, cutOff('stale'));
    expect(stillLost).toEqual([
      'Half an answer',
      TURN_OBSERVATION_LOST_MESSAGE,
    ]);
    // Its own ending arrives: that replaces the loss.
    expect(said(...started, lost, cutOff('stale'), cutOff('call'))).toEqual([
      'Half an answer',
      endedEarly,
    ]);
  });

  it('restores a terminal answer from a newest-window text suffix while preserving earlier tool commentary', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'tail', prompt: 'Read it' }),
      ev({
        method: 'content.text-delta',
        turnId: 'tail',
        delta: 'I will inspect the file.',
      }),
      ev({
        method: 'tool.started',
        turnId: 'tail',
        toolCallId: 'read',
        toolName: 'read_file',
        arguments: {},
      }),
      ev({
        method: 'tool.completed',
        turnId: 'tail',
        toolCallId: 'read',
        toolName: 'read_file',
        output: 'File content',
      }),
      ev({
        method: 'content.text-delta',
        turnId: 'tail',
        delta: 'complete answer.',
      }),
      ev({
        method: 'turn.completed',
        turnId: 'tail',
        outputText: 'Here is the complete answer.',
      }),
    ]);
    const text = messages
      .at(-1)
      ?.parts.filter((part) => part.type === 'text')
      .map((part) => part.text);
    expect(text).toEqual([
      'I will inspect the file.',
      'Here is the complete answer.',
    ]);
  });
  // #2300: an engine whose `outputText` is the WHOLE turn's text (Muse)
  // must be reconciled against every text part the turn emitted, not just
  // the text after its last tool row.
  const wholeTurn = (turnId: string, deltas: string[], outputText: string) => [
    ev({ method: 'turn.started', turnId, prompt: 'go' }),
    ev({ method: 'content.text-delta', turnId, delta: deltas[0] }),
    ev({
      method: 'tool.started',
      turnId,
      toolCallId: `${turnId}-call`,
      toolName: 'bash',
    }),
    ev({
      method: 'tool.completed',
      turnId,
      toolCallId: `${turnId}-call`,
      toolName: 'bash',
      status: 'success',
      output: 'done',
    }),
    ...deltas
      .slice(1)
      .map((delta) => ev({ method: 'content.text-delta', turnId, delta })),
    ev({ method: 'turn.completed', turnId, outputText }),
  ];
  const texts = (messages: ReturnType<typeof projectRuntimeEventsToMessages>) =>
    messages
      .at(-1)
      ?.parts.filter((part) => part.type === 'text')
      .map((part) => part.text);

  // #2309: provider output after its turn closed (claude:1790098279239 —
  // deltas with no turn id, no turn.started, no terminal). The client builds
  // no live stream for it and re-reads the window instead, so THIS fold is
  // the only place it renders: exactly once, after the turn's answer, and
  // without the turn's own text reconciled into it twice (#2300).
  it('#2309: turn-less output after a completed turn renders once, after the answer, with no duplicated suffix', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'done', prompt: 'Start the job' }),
      ev({
        method: 'content.text-delta',
        turnId: 'done',
        delta: 'Started it in the background.',
      }),
      ev({
        method: 'turn.completed',
        turnId: 'done',
        outputText: 'Started it in the background.',
      }),
      ev({
        method: 'content.text-delta',
        itemId: 't1:no-turn:msg_1',
        delta: 'Background job ',
      }),
      ev({
        method: 'content.text-delta',
        itemId: 't1:no-turn:msg_1',
        delta: 'finished.',
      }),
      ev({ method: 'token-usage.updated', completionTokens: 4 }),
    ]);
    const texts = messages
      .filter((message) => message.role === 'assistant')
      .flatMap((message) =>
        message.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text),
      );
    expect(texts).toEqual([
      'Started it in the background.',
      'Background job finished.',
    ]);
  });

  it('#2300: an outputText equal to all emitted text (before and after a tool) adds nothing', () => {
    expect(
      texts(
        projectRuntimeEventsToMessages(
          wholeTurn('whole', ['Before.', 'ok'], 'Before.ok'),
        ),
      ),
    ).toEqual(['Before.', 'ok']);
  });

  it('#2300: an outputText extending the emitted text appends only the missing suffix', () => {
    // The follow-up's text reached only the terminal: nothing streamed after
    // the tool row.
    expect(
      texts(
        projectRuntimeEventsToMessages(
          wholeTurn('suffix', ['Launching.'], 'Launching.\n\nFinished.'),
        ),
      ),
    ).toEqual(['Launching.', '\n\nFinished.']);
    // A strict prefix still open in the buffer is extended in place.
    expect(
      texts(
        projectRuntimeEventsToMessages(
          wholeTurn('open', ['Before.', 'Aft'], 'Before.After.'),
        ),
      ),
    ).toEqual(['Before.', 'After.']);
  });

  it('#2300: with nothing streamed, the outputText is the text', () => {
    expect(
      texts(
        projectRuntimeEventsToMessages([
          ev({ method: 'turn.started', turnId: 'none', prompt: 'go' }),
          ev({ method: 'turn.completed', turnId: 'none', outputText: 'Hi.' }),
        ]),
      ),
    ).toEqual(['Hi.']);
  });

  // #4266: a newest page of a long turn holds its injected prompt and its
  // tail. The deltas that wrote "A" are in the next page.
  const tailOnly = (turnId: string) => [
    ev({
      method: 'turn.started',
      turnId,
      prompt: 'go',
      eventId: `${turnId}-start`,
    }),
    ev({ method: 'content.text-delta', turnId, delta: 'B. ' }),
    ev({
      method: 'tool.started',
      turnId,
      toolCallId: `${turnId}-call`,
      toolName: 'bash',
    }),
    ev({
      method: 'tool.completed',
      turnId,
      toolCallId: `${turnId}-call`,
      toolName: 'bash',
      status: 'success',
      output: 'done',
    }),
    ev({ method: 'content.text-delta', turnId, delta: 'C.' }),
    ev({ method: 'turn.completed', turnId, outputText: 'A. B. C.' }),
  ];
  const allText = (
    messages: ReturnType<typeof projectRuntimeEventsToMessages>,
  ) =>
    messages
      .filter((message) => message.role === 'assistant')
      .flatMap((message) =>
        message.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text ?? ''),
      )
      .join('|');

  it('#4266: a window that saw only the tail of a turn renders each streamed paragraph once and adopts none of the missing middle', () => {
    const rendered = allText(
      projectRuntimeEventsToMessages(tailOnly('tail-a')),
    );
    expect(rendered).toBe('B. |C.');
    expect(rendered.split('B.')).toHaveLength(2);
    expect(rendered).not.toContain('A.');
  });

  it('#4266: a turn whose start the window holds detached adopts no outputText, even with no text before its last tool', () => {
    const events = [
      ev({
        method: 'turn.started',
        turnId: 'gap',
        prompt: 'go',
        eventId: 'gap-start',
      }),
      ev({ method: 'content.text-delta', turnId: 'gap', delta: 'C.' }),
      ev({ method: 'turn.completed', turnId: 'gap', outputText: 'A. B. C.' }),
    ];
    expect(
      allText(
        projectRuntimeEventsToMessages(events, {
          partialTurnStartEventIds: new Set(['gap-start']),
        }),
      ),
    ).toBe('C.');
    // Without the mark, the Claude final-answer fallback still applies.
    expect(allText(projectRuntimeEventsToMessages(events))).toBe('A. B. C.');
  });

  it('preserves simultaneous terminal results sharing one toolCallId by event identity', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'r-same-call',
        prompt: 'run twice',
      }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'same-call',
        toolName: 'shell',
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        toolCallId: 'same-call',
        toolName: 'shell',
        status: 'success',
        output: 'first',
        eventId: 'result-a',
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i2',
        toolCallId: 'same-call',
        toolName: 'shell',
        status: 'error',
        error: 'second',
        eventId: 'result-b',
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r-same-call',
        finishReason: 'stop',
      }),
    ]);
    const tools = messages[1]!.parts.filter(
      (part) => part.type === 'tool-invocation',
    );
    expect(tools).toHaveLength(2);
    expect(tools.map((part) => part.sourceEventId)).toEqual([
      'result-a',
      'result-b',
    ]);
    expect(tools.map((part) => part.result ?? part.error)).toEqual([
      'first',
      'second',
    ]);
  });

  it('projects a text + tool turn into a user message and an assistant message with parts', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1', prompt: 'list files' }),
      ev({ method: 'content.text-delta', itemId: 'i1', delta: 'Let me ' }),
      ev({ method: 'content.text-delta', itemId: 'i1', delta: 'check.' }),
      ev({
        method: 'tool.started',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'ls',
        arguments: { path: '.' },
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'ls',
        status: 'success',
        output: 'a.txt\nb.txt',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: 'user',
      parts: [{ type: 'text', text: 'list files' }],
    });

    const assistant = messages[1];
    expect(assistant.role).toBe('assistant');
    expect(assistant.parts.map((p) => p.type)).toEqual([
      'text',
      'tool-invocation',
    ]);
    expect(assistant.parts[0]).toMatchObject({
      type: 'text',
      text: 'Let me check.',
    });
    expect(assistant.parts[1]).toMatchObject({
      type: 'tool-invocation',
      toolCallId: 'c1',
      toolName: 'ls',
      state: 'result',
      result: 'a.txt\nb.txt',
    });
  });

  // station#3117: rehydration must show the same distinct state a live
  // session showed — the projection derives it ONLY from the event's own
  // `policyDenied` marker, mirroring `handleToolCompletedEvent`
  // (src-ui/src/hooks/orchestration/streamHandlers.ts).
  it('carries a policy-denied tool call through rehydration with approvalStatus set', () => {
    const reason =
      "Tool 'write_file' was blocked by the config-protection policy: writes require review";
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1', prompt: 'edit config' }),
      ev({
        method: 'tool.started',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'write_file',
        arguments: { path: 'config.json' },
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'write_file',
        status: 'error',
        error: reason,
        policyDenied: true,
      } as Partial<CanonicalRuntimeEvent> & { method: string }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const assistant = messages[1];
    expect(assistant.parts[0]).toMatchObject({
      type: 'tool-invocation',
      toolCallId: 'c1',
      approvalStatus: 'policy-denied',
      error: reason,
      state: 'error',
      isError: true,
    });
  });

  // Negative control: an ordinary (non-policy) failed tool call must NOT
  // gain approvalStatus after rehydration — absence of the marker means
  // "unknown why it failed", never "policy denied it".
  it('leaves an ordinary failed tool call with no approvalStatus after rehydration', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1', prompt: 'edit config' }),
      ev({
        method: 'tool.started',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'write_file',
        arguments: { path: 'config.json' },
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'write_file',
        status: 'error',
        error: 'Tool call failed.',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const assistant = messages[1];
    expect(assistant.parts[0]).toMatchObject({
      type: 'tool-invocation',
      state: 'error',
      isError: true,
    });
    expect(
      (assistant.parts[0] as { approvalStatus?: string }).approvalStatus,
    ).toBeUndefined();
  });

  // Same marker, the OTHER projection branch: a tool.completed with no
  // matching tool.started (a replay gap) still surfaces policyDenied.
  it('carries policy-denied through the no-captured-start replay-gap branch too', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1', prompt: 'edit config' }),
      ev({
        method: 'tool.completed',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'write_file',
        status: 'error',
        error: 'blocked by policy',
        policyDenied: true,
      } as Partial<CanonicalRuntimeEvent> & { method: string }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const assistant = messages[1];
    expect(assistant.parts.at(-1)).toMatchObject({
      type: 'tool-invocation',
      toolCallId: 'c1',
      approvalStatus: 'policy-denied',
    });
  });

  it('falls back to turn.completed outputText when no deltas were streamed', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'turn.completed',
        turnId: 'r1',
        finishReason: 'stop',
        outputText: 'Hi!',
      }),
    ]);
    expect(messages).toEqual([
      expect.objectContaining({
        role: 'assistant',
        parts: [{ type: 'text', text: 'Hi!' }],
      }),
    ]);
  });

  it('reconstructs session-scoped attachments when transcript events reload', () => {
    const image = 'data:image/png;base64,aGVsbG8=';
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'r1',
        prompt: 'What is this?',
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 5,
            dataUrl: image,
          },
        ],
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    expect(messages[0]).toMatchObject({
      role: 'user',
      parts: [
        { type: 'text', text: 'What is this?' },
        {
          type: 'file',
          url: image,
          mediaType: 'image/png',
          name: 'screen.png',
        },
      ],
    });
    expect(Object.hasOwn(messages[0].parts[1], 'blobRef')).toBe(false);
  });

  it('keeps an attachment whose bytes this read does not carry (#3374)', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'r1',
        prompt: 'What is this?',
        attachments: [
          {
            kind: 'image',
            name: 'screen.png',
            mimeType: 'image/png',
            size: 5,
            blobRef: `sha256-${'0'.repeat(64)}`,
          },
        ],
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const parts = messages[0].parts;
    // The chip's identity survives, so the transcript still shows that the
    // turn carried this file. Dropping the part would turn a reclaimed
    // attachment into a turn that never had one.
    expect(parts).toHaveLength(2);
    expect(parts[1]).toEqual({
      type: 'file',
      // The reference rides along so the client can fetch the bytes from
      // `GET /api/attachments/:ref` (station#3385). Without it the chip could
      // never become a picture again after a reload.
      blobRef: `sha256-${'0'.repeat(64)}`,
      mediaType: 'image/png',
      name: 'screen.png',
    });
    expect(Object.hasOwn(parts[1], 'url')).toBe(false);
  });

  // The error is shown once: an output-less failure used to copy its error
  // into `result` too, and the row rendered it as both Response and Error.
  it('marks a failed tool as error and keeps its error out of the result', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'write',
        arguments: {},
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'write',
        status: 'error',
        error: 'permission denied',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'other' }),
    ]);
    const part = messages[0].parts[0];
    expect(part).toMatchObject({
      type: 'tool-invocation',
      state: 'error',
      isError: true,
      error: 'permission denied',
    });
    expect(part.result).toBeUndefined();
  });

  // station#3167: mirrors streamHandlers.test.ts's live-side
  // "a cancelled tool call renders the cancelled state..." assertion, so
  // the parity between the live and rehydrated paths is pinned in both
  // directions rather than just the live side. Cancelling is a correct
  // user-initiated outcome, not a failure — `isError` must stay false.
  // station#1558: the third terminal shape. `success`/`error`/`cancelled` all
  // assert what happened; `unresolved` asserts that nothing ever will.
  it('marks an unresolved tool call as unresolved — neither error nor cancelled', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r-unresolved', prompt: 'run it' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c-unresolved',
        toolName: 'Bash',
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        toolCallId: 'c-unresolved',
        toolName: 'Bash',
        status: 'unresolved',
        output:
          'No result was reported before the session ended; whether the tool ran is unknown.',
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r-unresolved',
        finishReason: 'stop',
      }),
    ]);

    const tool = messages[1]!.parts.find(
      (part) => part.type === 'tool-invocation',
    )!;
    expect(tool.state).toBe('unresolved');
    expect(tool.isError).toBe(false);
    expect(tool.cancelled).toBe(false);
    expect(tool.result).toBe(
      'No result was reported before the session ended; whether the tool ran is unknown.',
    );
  });

  it('marks an unresolved tool call through the no-captured-start replay-gap branch too', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r-gap', prompt: 'run it' }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        toolCallId: 'c-gap',
        toolName: 'Bash',
        status: 'unresolved',
        output: 'No result was reported before the session ended.',
      }),
      ev({ method: 'turn.completed', turnId: 'r-gap', finishReason: 'stop' }),
    ]);

    const tool = messages[1]!.parts.find(
      (part) => part.type === 'tool-invocation',
    )!;
    expect(tool.state).toBe('unresolved');
    expect(tool.isError).toBe(false);
    expect(tool.cancelled).toBe(false);
  });

  it('marks a cancelled tool as cancelled, not error, and keeps isError false', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'write',
        arguments: {},
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'write',
        status: 'cancelled',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'other' }),
    ]);
    const part = messages[0].parts[0];
    expect(part).toMatchObject({
      type: 'tool-invocation',
      state: 'cancelled',
      isError: false,
      cancelled: true,
    });
  });

  // Same rule for the no-captured-start replay-gap branch (mirrors 'marks
  // a failed tool as error and keeps its output' and the policy-denied
  // replay-gap test above).
  it('marks a cancelled tool as cancelled through the no-captured-start replay-gap branch too', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'tool.completed',
        itemId: 'i2',
        toolCallId: 'c1',
        toolName: 'write_file',
        status: 'cancelled',
      } as Partial<CanonicalRuntimeEvent> & { method: string }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const assistant = messages[0];
    expect(assistant.parts.at(-1)).toMatchObject({
      type: 'tool-invocation',
      toolCallId: 'c1',
      state: 'cancelled',
      isError: false,
      cancelled: true,
    });
  });

  it('a Codex reported retry does not create a failure part in the restored transcript', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ provider: 'codex', method: 'turn.started', turnId: 'r1' }),
      ev({
        provider: 'codex',
        method: 'runtime.error',
        turnId: 'r1',
        severity: 'error',
        retriable: true,
        message: 'request timeout',
      }),
      ev({
        provider: 'codex',
        method: 'content.text-delta',
        turnId: 'r1',
        delta: 'Recovered answer',
      }),
      ev({
        provider: 'codex',
        method: 'turn.completed',
        turnId: 'r1',
        finishReason: 'stop',
      }),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0].parts).toEqual([
      { type: 'text', text: 'Recovered answer' },
    ]);
  });

  it('surfaces runtime errors inline instead of rendering blank', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        message: 'model timeout',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'other' }),
    ]);
    // station#3769: the `runtimeError` flag is what the chat dock's
    // one-failure-one-surface arbitration matches on. The `⚠️` is display
    // copy; the flag is the fact, and it must be on EVERY part this path
    // writes (including the compacted ones below).
    expect(messages[0].parts).toEqual([
      { type: 'text', text: '⚠️ model timeout', runtimeError: true },
    ]);
  });

  // #765 A1: the structured code rides beside the prose so a rehydrated
  // failure can be translated exactly like the live one (the live SSE path
  // classifies on `RuntimeErrorEvent.code`; without this field the replay
  // could only ever show the engine's raw error text — e.g. a verbatim
  // "No conversation found with session ID: <uuid>").
  it('carries the runtime error code on the projected part when the event has one', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        code: 'engine-session-binding-dead',
        message: 'No conversation found with session ID: abc-123',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'other' }),
    ]);
    expect(messages[0].parts).toEqual([
      {
        type: 'text',
        text: '⚠️ No conversation found with session ID: abc-123',
        runtimeError: true,
        runtimeErrorCode: 'engine-session-binding-dead',
      },
    ]);
  });

  it('keeps the code on a compacted repeated runtime-error part', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        code: 'engine-session-binding-dead',
        message: 'No conversation found with session ID: abc-123',
      }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        code: 'engine-session-binding-dead',
        message: 'No conversation found with session ID: abc-123',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'other' }),
    ]);
    expect(messages[0].parts).toEqual([
      {
        type: 'text',
        text: '⚠️ No conversation found with session ID: abc-123 (repeated 2×)',
        runtimeError: true,
        runtimeErrorCode: 'engine-session-binding-dead',
      },
    ]);
  });

  it('compacts only identical consecutive runtime errors in one assistant turn', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        message: 'model timeout',
      }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        message: 'model timeout',
      }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        message: 'connection reset',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'other' }),
      ev({ method: 'turn.started', turnId: 'r2' }),
      ev({
        method: 'runtime.error',
        severity: 'error',
        message: 'connection reset',
      }),
      ev({ method: 'turn.completed', turnId: 'r2', finishReason: 'other' }),
    ]);

    expect(messages[0].parts).toEqual([
      {
        type: 'text',
        text: '⚠️ model timeout (repeated 2×)',
        runtimeError: true,
      },
      { type: 'text', text: '⚠️ connection reset', runtimeError: true },
    ]);
    expect(messages[1].parts).toEqual([
      { type: 'text', text: '⚠️ connection reset', runtimeError: true },
    ]);
  });

  it('is deterministic and ignores content-free events', () => {
    const seq: CanonicalRuntimeEvent[] = [
      ev({ method: 'session.started' }),
      ev({ method: 'turn.started', turnId: 'r1', prompt: 'hi' }),
      ev({ method: 'token-usage.updated', turnId: 'r1' }),
      ev({ method: 'content.text-delta', itemId: 'i1', delta: 'yo' }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ];
    expect(projectRuntimeEventsToMessages(seq)).toEqual(
      projectRuntimeEventsToMessages(seq),
    );
    const out = projectRuntimeEventsToMessages(seq);
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('preserves stable turn identity and tool approval fidelity for bounded windows', () => {
    const started = ev({
      method: 'turn.started',
      turnId: 'r-window',
      prompt: 'inspect it',
      metadata: {
        effectiveModel: 'gpt-5.4',
        effectiveModelOptions: { effort: 'high' },
      },
    });
    const messages = projectRuntimeEventsToMessages(
      [
        started,
        ev({
          method: 'content.reasoning-delta',
          itemId: 'reasoning',
          delta: 'check ',
        }),
        ev({
          method: 'content.text-delta',
          itemId: 'text',
          delta: 'Working. ',
        }),
        ev({
          method: 'tool.started',
          itemId: 'tool',
          toolCallId: 'call-1',
          toolName: 'write_file',
          arguments: { path: 'result.txt' },
        }),
        ev({
          method: 'tool.progress',
          itemId: 'tool',
          toolCallId: 'call-1',
          message: 'Writing',
        }),
        ev({
          method: 'request.opened',
          requestId: 'approval-1',
          requestType: 'approval',
          title: 'Allow write',
          payload: { toolCallId: 'call-1' },
        }),
        ev({
          method: 'request.resolved',
          requestId: 'approval-1',
          status: 'approved',
        }),
        ev({
          method: 'tool.completed',
          itemId: 'tool',
          toolCallId: 'call-1',
          toolName: 'write_file',
          status: 'success',
          output: { bytes: 12 },
        }),
        ev({ method: 'turn.completed', turnId: 'r-window' }),
      ],
      { stableIds: true },
    );

    expect(messages.map((message) => message.id)).toEqual([
      `${started.eventId}:user`,
      `${started.eventId}:assistant`,
    ]);
    expect(messages[1]).toMatchObject({
      metadata: {
        turnId: 'r-window',
        model: 'gpt-5.4',
        modelOptions: { effort: 'high' },
      },
      parts: [
        { type: 'reasoning', text: 'check ' },
        { type: 'text', text: 'Working. ' },
        {
          type: 'tool-invocation',
          toolCallId: 'call-1',
          toolName: 'write_file',
          args: { path: 'result.txt' },
          result: '{"bytes":12}',
          output: { bytes: 12 },
          state: 'result',
          progressMessage: 'Writing',
          needsApproval: false,
          approvalId: 'approval-1',
          approvalStatus: 'user-approved',
        },
      ],
    });
  });

  it('keeps provider-confirmed model identity and options on the restored assistant turn', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'r-model',
        prompt: 'solve it',
        metadata: {
          effectiveModel: 'claude-opus-4-6',
          effectiveModelOptions: { effort: 'high', fastMode: true },
        },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r-model',
        finishReason: 'stop',
        outputText: 'done',
      }),
    ]);

    expect(messages[1]).toMatchObject({
      role: 'assistant',
      metadata: {
        model: 'claude-opus-4-6',
        modelOptions: { effort: 'high', fastMode: true },
      },
    });
  });

  it('station#1182: carries a turn.completed-reported model distinct from the requested one', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'r-report',
        prompt: 'solve it',
        metadata: { effectiveModel: 'claude-fable-5' },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r-report',
        finishReason: 'stop',
        outputText: 'done',
        metadata: { reportedModel: 'claude-opus-4-5-20260101' },
      }),
    ]);

    expect(messages[1]).toMatchObject({
      role: 'assistant',
      metadata: {
        model: 'claude-fable-5',
        reportedModel: 'claude-opus-4-5-20260101',
      },
    });
    expect(messages[1].metadata?.model).not.toBe(
      messages[1].metadata?.reportedModel,
    );
  });

  it('station#1182: session.configured reportedModel persists as a fallback across a turn that reports nothing itself, and is invalidated once the model changes generation without its own reportedModel', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'session.configured',
        sessionId: 't1',
        metadata: {
          effectiveModel: 'gpt-5-codex',
          reportedModel: 'gpt-5.1-codex-engine-default',
        },
      }),
      ev({
        method: 'turn.started',
        turnId: 'r1',
        prompt: 'first',
        metadata: { effectiveModel: 'gpt-5-codex' },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r1',
        finishReason: 'stop',
        outputText: 'ok',
      }),
    ]);

    expect(messages[1]).toMatchObject({
      role: 'assistant',
      metadata: { reportedModel: 'gpt-5.1-codex-engine-default' },
    });

    // station#1182 fix round: a later turn on a DIFFERENT model, itself
    // reporting nothing, must not keep surfacing the earlier generation's
    // reportedModel as if it confirms the new one — the fallback is
    // invalidated the moment the model generation moves without a fresh
    // reportedModel of its own (this is the review-found HIGH; the prior
    // version of this test never exercised a second turn at all, despite
    // its title claiming clearing behavior it did not check).
    const switched = projectRuntimeEventsToMessages([
      ev({
        method: 'session.configured',
        sessionId: 't1',
        metadata: {
          effectiveModel: 'gpt-5-codex',
          reportedModel: 'gpt-5.1-codex-engine-default',
        },
      }),
      ev({
        method: 'turn.started',
        turnId: 'r1',
        prompt: 'first',
        metadata: { effectiveModel: 'gpt-5-codex' },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r1',
        finishReason: 'stop',
        outputText: 'ok',
      }),
      ev({
        method: 'turn.started',
        turnId: 'r2',
        prompt: 'second, after a switch',
        metadata: { effectiveModel: 'gpt-5.1-codex' },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r2',
        finishReason: 'stop',
        outputText: 'ok again',
      }),
    ]);

    const secondAssistant = switched[switched.length - 1];
    expect(secondAssistant.metadata?.model).toBe('gpt-5.1-codex');
    expect('reportedModel' in (secondAssistant.metadata ?? {})).toBe(false);
  });

  it('station#1182: no reportedModel anywhere in the stream means no reportedModel on the message (absent, not defaulted)', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'r1',
        prompt: 'hi',
        metadata: { effectiveModel: 'anthropic.claude-opus-4-5' },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r1',
        finishReason: 'stop',
        outputText: 'hello',
      }),
    ]);

    const assistant = messages[messages.length - 1];
    expect(assistant.metadata?.model).toBe('anthropic.claude-opus-4-5');
    expect('reportedModel' in (assistant.metadata ?? {})).toBe(false);
  });

  it("station#1182: a turn.started's own reportedModel wins over the session.configured fallback for that turn", () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'session.configured',
        sessionId: 't1',
        metadata: { reportedModel: 'session-level-default' },
      }),
      ev({
        method: 'turn.started',
        turnId: 'r1',
        prompt: 'hi',
        metadata: { reportedModel: 'turn-specific-override' },
      }),
      ev({
        method: 'turn.completed',
        turnId: 'r1',
        finishReason: 'stop',
        outputText: 'hello',
      }),
    ]);

    expect(messages[messages.length - 1].metadata).toMatchObject({
      reportedModel: 'turn-specific-override',
    });
  });

  it('station#1182: back-compat — events with no metadata field at all still project cleanly', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1', prompt: 'hi' }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0].metadata?.reportedModel).toBeUndefined();
  });

  it('chat-dock-maximize-readiness: upserts a repeated tool.started by call id instead of duplicating the part', () => {
    // A corrected tool.started (e.g. the real programmatic name arriving late)
    // must update the existing tool-invocation part, not append a second row.
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'Editing the source file',
        arguments: undefined,
      }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'edit_file',
        arguments: { path: 'src/a.ts' },
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const toolParts = messages[0].parts.filter(
      (p) => p.type === 'tool-invocation',
    );
    expect(toolParts).toHaveLength(1);
    expect(toolParts[0]).toMatchObject({
      toolCallId: 'c1',
      toolName: 'edit_file',
      args: { path: 'src/a.ts' },
      state: 'call',
    });
  });

  it('chat-dock-maximize-readiness: distinct tool call ids still get distinct parts', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'ls',
        arguments: {},
      }),
      ev({
        method: 'tool.started',
        itemId: 'i2',
        toolCallId: 'c2',
        toolName: 'grep',
        arguments: {},
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    const toolParts = messages[0].parts.filter(
      (p) => p.type === 'tool-invocation',
    );
    expect(toolParts).toHaveLength(2);
    expect(toolParts.map((p) => p.toolCallId)).toEqual(['c1', 'c2']);
  });

  it('chat-dock-maximize-readiness: a terminal event corrects the existing tool name', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'r1' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'Reading a file',
      }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        toolCallId: 'c1',
        toolName: 'read',
        status: 'success',
        output: 'done',
      }),
      ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
    ]);

    expect(messages[0].parts).toEqual([
      expect.objectContaining({
        type: 'tool-invocation',
        toolCallId: 'c1',
        toolName: 'read',
        state: 'result',
      }),
    ]);
  });

  // station#1410 — the projection carries each completed turn's provenance
  // envelope on its assistant message, correlated by the turn's own id.
  describe('turn provenance (station#1410)', () => {
    it('attaches the turn envelope and turn id to the assistant message only', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'hello' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'hi' }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
      ]);

      const [user, assistant] = messages;
      expect(user.role).toBe('user');
      expect(user.metadata?.provenance).toBeUndefined();
      expect(user.metadata).toMatchObject({
        sourceEventId: expect.any(String),
        sessionId: 't1',
        turnId: 'r1',
      });

      expect(assistant.role).toBe('assistant');
      expect(assistant.metadata?.turnId).toBe('r1');
      expect(assistant.metadata?.provenance).toMatchObject({
        envelopeVersion: 1,
        sessionId: 't1',
        turnId: 'r1',
        outcome: 'completed',
      });
    });

    it('places a steer where it happened: after the work before it, before the work after it', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'write the tests' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'partial ' }),
        ev({
          method: 'turn.started',
          turnId: 'r1',
          prompt: 'only the failing ones',
          inputKind: 'steer',
        }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'answer' }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
      ]);
      const text = (index: number) =>
        messages[index]?.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('');

      expect(messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
      ]);
      expect(text(1)).toBe('partial ');
      expect(messages[2]?.metadata).toMatchObject({
        inputKind: 'steer',
        turnId: 'r1',
      });
      expect(text(3)).toBe('answer');
      // One turn: its envelope and answer eligibility stay on its final row.
      expect(messages[1]?.metadata?.provenance).toBeUndefined();
      expect(messages[1]?.metadata?.answerEligible).toBeUndefined();
      expect(messages[3]?.metadata?.provenance?.turnId).toBe('r1');
      expect(new Set(messages.map((message) => message.id)).size).toBe(4);
    });

    it('after a steer, start-less and late activity for the turn lands on the post-steer row', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'go' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'before' }),
        ev({
          method: 'turn.started',
          turnId: 'r1',
          prompt: 'steer',
          inputKind: 'steer',
        }),
        ev({
          method: 'tool.completed',
          turnId: 'r1',
          toolCallId: 'gap-call',
          status: 'success',
          output: 'x',
        }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
        ev({
          method: 'tool.completed',
          turnId: 'r1',
          toolCallId: 'late-call',
          status: 'success',
          output: 'y',
        }),
      ]);
      const callIds = (index: number) =>
        messages[index]?.parts
          .filter((part) => part.type === 'tool-invocation')
          .map((part) => part.toolCallId);
      expect(messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
      ]);
      expect(callIds(1)).toEqual([]);
      expect(callIds(3)).toEqual(['gap-call', 'late-call']);
    });

    it('a turn with nothing after its steer keeps ownership of its late events', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'one' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'before' }),
        ev({
          method: 'turn.started',
          turnId: 'r1',
          prompt: 'steer',
          inputKind: 'steer',
        }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
        ev({ method: 'turn.started', turnId: 'r2', prompt: 'two' }),
        ev({ method: 'content.text-delta', itemId: 'i2', delta: 'second' }),
        ev({
          method: 'tool.completed',
          turnId: 'r1',
          toolCallId: 'late-r1',
          status: 'success',
          output: 'x',
        }),
        ev({ method: 'turn.completed', turnId: 'r2', finishReason: 'stop' }),
      ]);
      const owner = messages.find((message) =>
        message.parts.some((part) => part.toolCallId === 'late-r1'),
      );
      expect(owner?.parts.some((part) => part.text === 'before')).toBe(true);
      expect(owner?.parts.some((part) => part.text === 'second')).toBe(false);
    });

    it('a tool the steer interrupted settles on the row that shows the call', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'run the gates' }),
        ev({
          method: 'tool.started',
          turnId: 'r1',
          toolCallId: 'call-1',
          toolName: 'bash',
        }),
        ev({
          method: 'turn.started',
          turnId: 'r1',
          prompt: 'Still going?',
          inputKind: 'steer',
          steerInterruptedRun: true,
        }),
        ev({
          method: 'tool.completed',
          turnId: 'r1',
          toolCallId: 'call-1',
          status: 'cancelled',
        }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'Stopped.' }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
      ]);

      expect(messages.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
      ]);
      expect(messages[1]?.parts).toEqual([
        expect.objectContaining({
          type: 'tool-invocation',
          toolCallId: 'call-1',
          state: 'cancelled',
        }),
      ]);
      expect(messages[2]?.parts[0]?.text).toBe('Still going?');
      expect(messages[2]?.metadata?.steerInterruptedRun).toBe(true);
    });

    it('a turn that ran without the chat’s full access keeps why on its message', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'one' }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
        ev({
          method: 'turn.started',
          turnId: 'r2',
          prompt: 'two',
          fullAccessRefused: 'device',
        }),
        ev({ method: 'turn.completed', turnId: 'r2', finishReason: 'stop' }),
      ]);
      expect(
        messages
          .filter((message) => message.role === 'user')
          .map((message) => message.metadata?.fullAccessRefused),
      ).toEqual([undefined, 'device']);
    });

    it('correlates each assistant message to its own turn across turns', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'one' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'first' }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
        ev({ method: 'turn.started', turnId: 'r2', prompt: 'two' }),
        ev({ method: 'content.text-delta', itemId: 'i2', delta: 'second' }),
        ev({ method: 'turn.completed', turnId: 'r2', finishReason: 'stop' }),
      ]);

      const assistantTurnIds = messages
        .filter((message) => message.role === 'assistant')
        .map((message) => message.metadata?.provenance?.turnId);
      expect(assistantTurnIds).toEqual(['r1', 'r2']);
    });

    it('carries no envelope for a turn that never reached a terminal event', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'open', prompt: 'hello' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'partial' }),
      ]);

      const assistant = messages.find((m) => m.role === 'assistant');
      expect(assistant?.metadata?.turnId).toBe('open');
      expect(assistant?.metadata?.provenance).toBeUndefined();
    });

    // SF6 — adapters do emit a terminal for an EARLIER turn after the next
    // one has started streaming. Adopting that id would stamp the earlier
    // turn's provenance onto this turn's text.
    it('never stamps a late foreign terminal’s envelope onto the open turn', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'r1', prompt: 'first' }),
        ev({
          method: 'content.text-delta',
          itemId: 'i1',
          delta: 'first answer',
        }),
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
        ev({ method: 'turn.started', turnId: 'r2', prompt: 'second' }),
        ev({
          method: 'content.text-delta',
          itemId: 'i2',
          delta: 'second answer',
        }),
        // r1's duplicate terminal, arriving while r2 is still open.
        ev({ method: 'turn.completed', turnId: 'r1', finishReason: 'stop' }),
      ]);

      const secondAnswer = messages.find((message) =>
        message.parts.some((part) => part.text === 'second answer'),
      );
      expect(secondAnswer?.metadata?.turnId).toBe('r2');
      expect(secondAnswer?.metadata?.provenance?.turnId).not.toBe('r1');
      // r2 never terminated in this stream, so it honestly has no envelope.
      expect(secondAnswer?.metadata?.provenance).toBeUndefined();

      // And the first turn's own bubble kept its own envelope.
      const firstAnswer = messages.find((message) =>
        message.parts.some((part) => part.text === 'first answer'),
      );
      expect(firstAnswer?.metadata?.provenance?.turnId).toBe('r1');
    });

    it('still adopts a terminal’s identity when its turn.started fell outside the window', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'resumed' }),
        ev({ method: 'turn.completed', turnId: 'r9', finishReason: 'stop' }),
      ]);

      const assistant = messages.find((m) => m.role === 'assistant');
      expect(assistant?.metadata?.turnId).toBe('r9');
      expect(assistant?.metadata?.provenance?.turnId).toBe('r9');
    });

    it('carries no envelope when the turn events had no turn id at all', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'orphan' }),
        ev({ method: 'turn.completed', finishReason: 'stop' }),
      ]);

      const assistant = messages.find((m) => m.role === 'assistant');
      expect(assistant?.metadata?.provenance).toBeUndefined();
      expect(assistant?.metadata?.turnId).toBeUndefined();
    });

    it('keeps same-named turns from separate execution Sessions independently eligible and revokes only the aborted Session', () => {
      const combined = [
        ev({ method: 'turn.started', threadId: 's1', turnId: 'same' }),
        ev({
          method: 'content.text-delta',
          threadId: 's1',
          turnId: 'same',
          itemId: 's1-text',
          delta: 'answer one',
        }),
        ev({
          method: 'turn.completed',
          threadId: 's1',
          turnId: 'same',
          finishReason: 'stop',
        }),
        ev({ method: 'turn.started', threadId: 's2', turnId: 'same' }),
        ev({
          method: 'content.text-delta',
          threadId: 's2',
          turnId: 'same',
          itemId: 's2-text',
          delta: 'answer two',
        }),
        ev({
          method: 'turn.completed',
          threadId: 's2',
          turnId: 'same',
          finishReason: 'stop',
        }),
      ];
      const beforeAbort = projectRuntimeEventsToMessages(combined);
      const one = beforeAbort.find((message) =>
        message.parts.some((part) => part.text === 'answer one'),
      );
      const two = beforeAbort.find((message) =>
        message.parts.some((part) => part.text === 'answer two'),
      );
      expect(one?.metadata).toMatchObject({
        sessionId: 's1',
        turnId: 'same',
        answerEligible: true,
        provenance: expect.objectContaining({
          sessionId: 's1',
          turnId: 'same',
        }),
      });
      expect(two?.metadata).toMatchObject({
        sessionId: 's2',
        turnId: 'same',
        answerEligible: true,
        provenance: expect.objectContaining({
          sessionId: 's2',
          turnId: 'same',
        }),
      });

      const afterAbort = projectRuntimeEventsToMessages([
        ...combined,
        ev({
          method: 'turn.aborted',
          threadId: 's2',
          turnId: 'same',
          reason: 'cancelled',
        }),
      ]);
      const retainedOne = afterAbort.find((message) =>
        message.parts.some((part) => part.text === 'answer one'),
      );
      const revokedTwo = afterAbort.find((message) =>
        message.parts.some((part) => part.text === 'answer two'),
      );
      expect(retainedOne?.metadata?.answerEligible).toBe(true);
      expect(retainedOne?.metadata?.provenance).toMatchObject({
        sessionId: 's1',
      });
      expect(revokedTwo?.metadata?.answerEligible).toBeUndefined();
      expect(revokedTwo?.metadata?.provenance).toBeUndefined();
    });
  });

  describe('the interrupted-turn banner (station#4080 slice 1, review round 1 M3)', () => {
    it.each([
      'completed',
      'cancelled',
      'reused-id',
      'other-session',
      'mismatched-invocation',
      'untagged-terminal',
    ] as const)(
      'historical recovery respects the actual turn outcome: %s',
      (outcome) => {
        const reason = 'Turn interrupted — process restarted.';
        const messages = projectRuntimeEventsToMessages(
          [
            ev({
              method: 'turn.started',
              turnId: 'old-turn',
              prompt: 'Question',
              ...(outcome === 'mismatched-invocation' ||
              outcome === 'untagged-terminal'
                ? { invocationId: 'current-invocation' }
                : {}),
            }),
            ev({
              method: 'content.text-delta',
              turnId: 'old-turn',
              delta: 'Answer',
            }),
            ev({
              method: 'turn.completed',
              turnId: 'old-turn',
              threadId: outcome === 'other-session' ? 'other' : 't1',
              finishReason: outcome === 'cancelled' ? 'cancelled' : 'stop',
              ...(outcome === 'mismatched-invocation'
                ? { invocationId: 'stale-invocation' }
                : {}),
            }),
            ...(outcome === 'reused-id'
              ? [
                  ev({
                    method: 'turn.started',
                    turnId: 'old-turn',
                    prompt: 'Next question',
                  }),
                ]
              : []),
            ev({
              method: 'turn.aborted',
              turnId: 'old-turn',
              recoveryTerminal: true,
              reason,
            }),
            ev({
              method: 'session.state-changed',
              sessionId: 't1',
              to: 'awaiting-approval',
              reason,
              interruptedTurnBoundary: {
                boundaryId: 'boundary',
                priorState: 'accepted',
                providerTurnId: 'old-turn',
                ownerId: 'dead-owner',
                boundaryCreatedAt: base.createdAt,
                boundaryUpdatedAt: base.createdAt,
              },
            }),
          ],
          { markEndedTurns: true },
        );
        expect(
          messages.filter((message) =>
            message.parts.some((part) => part.text?.includes(reason)),
          ),
        ).toHaveLength(outcome === 'completed' ? 0 : 1);
        if (outcome === 'completed') {
          const answer = messages.find(
            (message) => message.role === 'assistant',
          );
          expect(answer?.parts).toEqual([{ type: 'text', text: 'Answer' }]);
          expect(answer?.metadata?.turnEnded).toBe('completed');
        }
      },
    );

    it('explains a cut-off stream without changing its partial text or terminal outcome', () => {
      const start = ev({ method: 'turn.started', turnId: 'cut', prompt: 'go' });
      const delta = ev({
        method: 'content.text-delta',
        turnId: 'cut',
        delta: 'First step',
      });
      const abort = ev({
        method: 'turn.aborted',
        turnId: 'cut',
        reason: 'stream_ended_without_finish',
      });
      const options = { markEndedTurns: true };
      const messages = projectRuntimeEventsToMessages(
        [start, delta, abort],
        options,
      );
      expect(texts(messages)).toEqual([
        'First step',
        '_The response ended early. Check the work before continuing._',
      ]);
      expect(messages.at(-1)?.metadata?.turnEnded).toBe('aborted');
      expect(messages.at(-1)?.metadata?.answerEligible).not.toBe(true);
      const empty = projectRuntimeEventsToMessages([start, abort], options);
      expect(empty.at(-1)?.metadata?.turnEndedReason).toBe(
        'stream_ended_without_finish',
      );
    });

    it.each([false, true])(
      'a recovery abort adds no second notice (ended markers: %s)',
      (markEndedTurns) => {
        const reason =
          'Turn interrupted — the process restarted while this turn was in progress.';
        const messages = projectRuntimeEventsToMessages(
          [
            ev({ method: 'turn.started', turnId: 'dead-turn', prompt: 'go' }),
            ev({
              method: 'content.text-delta',
              turnId: 'dead-turn',
              delta: 'Partial answer',
            }),
            ev({
              method: 'turn.aborted',
              turnId: 'dead-turn',
              reason,
              recoveryTerminal: true,
            }),
            ev({
              method: 'session.state-changed',
              sessionId: 't1',
              to: 'awaiting-approval',
              reason,
              interruptedTurnBoundary: {
                boundaryId: 'dead-boundary',
                priorState: 'accepted',
                providerTurnId: 'dead-turn',
                ownerId: 'dead-owner',
                boundaryCreatedAt: base.createdAt,
                boundaryUpdatedAt: base.createdAt,
              },
            }),
          ],
          { markEndedTurns },
        );
        expect(
          messages.filter((message) =>
            message.parts.some((part) => part.text?.includes(reason)),
          ),
        ).toHaveLength(1);
        expect(
          messages.find((message) => message.role === 'assistant')?.parts,
        ).toEqual([{ type: 'text', text: 'Partial answer' }]);
      },
    );

    it('stamps the banner with its own time when it closes a turn a runtime error left open', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'dead', prompt: 'go' }),
        ev({
          method: 'runtime.error',
          turnId: 'dead',
          message: 'Claude Code process exited',
        }),
        ev({
          method: 'session.state-changed',
          sessionId: 't1',
          from: 'running',
          to: 'awaiting-approval',
          createdAt: '2026-06-27T00:05:00.000Z',
          interruptedTurnBoundary: {
            boundaryId: 'boundary-dead',
            priorState: 'accepted',
            providerTurnId: 'dead',
            ownerId: 'owner-1',
            boundaryCreatedAt: '2026-06-27T00:00:00.000Z',
            boundaryUpdatedAt: '2026-06-27T00:00:00.000Z',
          },
        } as Partial<CanonicalRuntimeEvent> & { method: string }),
      ]);
      const banner = messages.at(-1);
      expect(banner?.metadata?.interruptedTurnBoundaryId).toBe('boundary-dead');
      expect(banner?.metadata?.timestamp).toBe(
        Date.parse('2026-06-27T00:05:00.000Z'),
      );
    });

    it('renders the banner when interruptedTurnBoundary is present', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({
          method: 'session.state-changed',
          sessionId: 't1',
          from: 'running',
          to: 'awaiting-approval',
          reason:
            'Turn interrupted — the process restarted while this turn was in progress.',
          sessionState: 'needs_input',
          transitionReason: 'runtime_exit',
          transitionSource: 'system_recovery',
          interruptedTurnBoundary: {
            boundaryId: 'turn-boundary:abc',
            priorState: 'indeterminate',
            ownerId: 'owner-1',
            boundaryCreatedAt: '2026-06-27T00:00:00.000Z',
            boundaryUpdatedAt: '2026-06-27T00:00:01.000Z',
          },
        } as Partial<CanonicalRuntimeEvent> & { method: string }),
      ]);

      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        role: 'user',
        parts: [
          {
            type: 'text',
            text: '[SYSTEM_EVENT] [TURN_INTERRUPTED] Turn interrupted — the process restarted while this turn was in progress.',
          },
        ],
      });
      // The chat's Continue keys its send on the interruption it reports.
      expect(messages[0]?.metadata?.interruptedTurnBoundaryId).toBe(
        'turn-boundary:abc',
      );
    });

    it('keys Continue on the interruption: one key per boundary, stable across calls', () => {
      expect(turnInterruptedContinueClientTurnId('turn-boundary:abc')).toBe(
        'continue-interrupted:turn-boundary:abc',
      );
      expect(turnInterruptedContinueClientTurnId('turn-boundary:abc')).toBe(
        turnInterruptedContinueClientTurnId('turn-boundary:abc'),
      );
      expect(turnInterruptedContinueClientTurnId('turn-boundary:abc')).not.toBe(
        turnInterruptedContinueClientTurnId('turn-boundary:abd'),
      );
    });

    it('reads the boundary back from a Continue key, and only from one', () => {
      expect(
        turnInterruptedContinueBoundaryId(
          turnInterruptedContinueClientTurnId('turn-boundary:abc'),
        ),
      ).toBe('turn-boundary:abc');
      expect(turnInterruptedContinueBoundaryId('continue-interrupted:')).toBe(
        undefined,
      );
      expect(
        turnInterruptedContinueBoundaryId(
          'x-continue-interrupted:turn-boundary:abc',
        ),
      ).toBeUndefined();
      expect(turnInterruptedContinueBoundaryId('a-random-key')).toBeUndefined();
      expect(turnInterruptedContinueBoundaryId(undefined)).toBeUndefined();
    });

    it('renders NO banner for a fabricated (sessionState, transitionReason, transitionSource) triple missing interruptedTurnBoundary', () => {
      // The exact triple `InterruptedTurnRecovery.consume` stamps, but
      // WITHOUT the dedicated field only that consumer ever sets. A
      // generic emitter reproducing this ordinary enum vocabulary for an
      // unrelated reason must not be able to mint a banner it never earned.
      const messages = projectRuntimeEventsToMessages([
        ev({
          method: 'session.state-changed',
          sessionId: 't1',
          from: 'running',
          to: 'awaiting-approval',
          reason: 'unrelated transition',
          sessionState: 'needs_input',
          transitionReason: 'runtime_exit',
          transitionSource: 'system_recovery',
        }),
      ]);

      expect(messages).toHaveLength(0);
    });

    it('renders no banner for an ordinary session.state-changed carrying neither the field nor the triple', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({
          method: 'session.state-changed',
          sessionId: 't1',
          from: 'created',
          to: 'running',
        }),
      ]);

      expect(messages).toHaveLength(0);
    });
  });
  // station#1558 Part A: a `tool.completed` names the turn that issued the
  // call (`turnId`, PR #1560). The fold must honour that name instead of the
  // stream position it happens to arrive at.
  describe('late tool results fold onto the turn that issued the call (station#1558)', () => {
    const lateResultStream = (terminal: 'turn.aborted' | 'turn.completed') => [
      ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
      ev({
        method: 'tool.started',
        itemId: 'i1',
        turnId: 'turn-a',
        toolCallId: 'call-1',
        toolName: 'Bash',
        arguments: { command: 'sleep 5' },
      }),
      ev(
        terminal === 'turn.aborted'
          ? { method: 'turn.aborted', turnId: 'turn-a', reason: 'stopped' }
          : {
              method: 'turn.completed',
              turnId: 'turn-a',
              finishReason: 'stop',
            },
      ),
      ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
      ev({ method: 'content.text-delta', itemId: 'i2', delta: 'B answers.' }),
      ev({
        method: 'tool.completed',
        itemId: 'i1',
        turnId: 'turn-a',
        toolCallId: 'call-1',
        toolName: 'Bash',
        status: 'success',
        output: 'late output',
        eventId: 'late-result',
      }),
      ev({ method: 'turn.completed', turnId: 'turn-b', finishReason: 'stop' }),
    ];

    const toolPartsOf = (message: { parts: Array<{ type: string }> }) =>
      message.parts.filter((part) => part.type === 'tool-invocation');

    it("resolves a stopped turn's call on that turn, leaving the next turn without a tool row", () => {
      const messages = projectRuntimeEventsToMessages(
        lateResultStream('turn.aborted'),
      );

      const turnA = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-a',
      )!;
      const turnB = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-b',
      )!;
      const aTools = toolPartsOf(turnA);
      expect(aTools).toHaveLength(1);
      expect(aTools[0]).toMatchObject({
        toolCallId: 'call-1',
        state: 'result',
        result: 'late output',
        sourceEventId: 'late-result',
      });
      expect(toolPartsOf(turnB)).toHaveLength(0);
    });

    it("resolves a completed turn's call on that turn, leaving the next turn without a tool row", () => {
      const messages = projectRuntimeEventsToMessages(
        lateResultStream('turn.completed'),
      );

      const turnA = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-a',
      )!;
      const turnB = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-b',
      )!;
      const aTools = toolPartsOf(turnA);
      expect(aTools).toHaveLength(1);
      expect(aTools[0]).toMatchObject({
        toolCallId: 'call-1',
        state: 'result',
        result: 'late output',
      });
      expect(toolPartsOf(turnB)).toHaveLength(0);
    });

    // Fix round (M2): matching the call id is not enough — the event names
    // the turn it belongs to, and a carried row on a DIFFERENT turn must not
    // absorb it.
    it('does not settle a carried row when the completion names another turn', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
        ev({
          method: 'tool.started',
          itemId: 'i1',
          turnId: 'turn-a',
          toolCallId: 'call-1',
          toolName: 'Bash',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-a',
          finishReason: 'stop',
        }),
        ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
        ev({ method: 'content.text-delta', itemId: 'i2', delta: 'B answers.' }),
        // Names turn B, reuses A's call id. Settling A's row here would put
        // B's result on A's turn and leave B with none.
        ev({
          method: 'tool.completed',
          itemId: 'i1',
          turnId: 'turn-b',
          toolCallId: 'call-1',
          toolName: 'Bash',
          status: 'success',
          output: 'B result',
          eventId: 'b-result',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-b',
          finishReason: 'stop',
        }),
      ]);

      const turnA = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-a',
      )!;
      const turnB = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-b',
      )!;
      const bTools = toolPartsOf(turnB);
      expect(bTools).toHaveLength(1);
      expect(bTools[0]).toMatchObject({
        toolCallId: 'call-1',
        result: 'B result',
        sourceEventId: 'b-result',
      });
      // A's own row is untouched — still awaiting the result it was promised.
      const aTools = toolPartsOf(turnA);
      expect(aTools).toHaveLength(1);
      expect(aTools[0]).toMatchObject({ toolCallId: 'call-1', state: 'call' });
      expect(aTools[0]).not.toHaveProperty('result');
    });

    /**
     * station#1586 (fix round, A): the START names its turn too. This fold
     * placed it by stream position, so a `tool.started` for an already-
     * emitted turn opened its row on whichever turn was open — while the live
     * handler (`streamHandlers.ts`, fix round M1) puts it on the turn the
     * event names. Same events, two different transcripts across a reload.
     */
    it('opens a late tool.started on the turn it names, and settles it there', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
        ev({
          method: 'tool.started',
          itemId: 'i1',
          turnId: 'turn-a',
          toolCallId: 'call-1',
          toolName: 'Bash',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-a',
          finishReason: 'stop',
        }),
        ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
        ev({ method: 'content.text-delta', itemId: 'i2', delta: 'B answers.' }),
        // A second call on turn A, both halves arriving while B streams —
        // the backgrounded-Task shape.
        ev({
          method: 'tool.started',
          itemId: 'i3',
          turnId: 'turn-a',
          toolCallId: 'call-2',
          toolName: 'Task',
          arguments: { prompt: 'background' },
        }),
        ev({
          method: 'tool.completed',
          itemId: 'i3',
          turnId: 'turn-a',
          toolCallId: 'call-2',
          toolName: 'Task',
          status: 'success',
          output: 'late output',
          eventId: 'late-2',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-b',
          finishReason: 'stop',
        }),
      ]);

      const turnA = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-a',
      )!;
      const turnB = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-b',
      )!;
      const aTools = toolPartsOf(turnA) as Array<{ toolCallId?: string }>;
      expect(aTools.map((part) => part.toolCallId)).toEqual([
        'call-1',
        'call-2',
      ]);
      // ONE row for the late call, opened and settled on A — not a start on B
      // plus a result on A.
      expect(aTools[1]).toMatchObject({
        toolCallId: 'call-2',
        toolName: 'Task',
        args: { prompt: 'background' },
        state: 'result',
        result: 'late output',
        sourceEventId: 'late-2',
      });
      expect(toolPartsOf(turnB)).toHaveLength(0);
      // …and B's own narration is untouched: a late start must not flush or
      // reopen the turn it does not belong to.
      expect(turnB.parts.filter((part) => part.type === 'text')).toHaveLength(
        1,
      );
    });

    it('still opens a start for the OPEN turn on that turn', () => {
      // The discriminating control: the routing is "the turn the event
      // names", not "always an earlier turn".
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-a',
          finishReason: 'stop',
        }),
        ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
        ev({
          method: 'tool.started',
          itemId: 'i2',
          turnId: 'turn-b',
          toolCallId: 'call-b',
          toolName: 'Bash',
        }),
        ev({
          method: 'tool.completed',
          itemId: 'i2',
          turnId: 'turn-b',
          toolCallId: 'call-b',
          toolName: 'Bash',
          status: 'success',
          output: 'b output',
          eventId: 'b-result',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-b',
          finishReason: 'stop',
        }),
      ]);

      const turnB = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-b',
      )!;
      const bTools = toolPartsOf(turnB);
      expect(bTools).toHaveLength(1);
      expect(bTools[0]).toMatchObject({
        toolCallId: 'call-b',
        state: 'result',
        result: 'b output',
      });
      const turnA = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-a',
      );
      expect(turnA ? toolPartsOf(turnA) : []).toHaveLength(0);
    });

    // Fix round (M3): a reused call id must not evict the earlier turn's
    // carried row, or that turn's own late result appends a duplicate and the
    // original row reads "running" forever.
    it('keeps an earlier turn settleable after a later turn reuses its call id', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
        ev({
          method: 'tool.started',
          itemId: 'i1',
          turnId: 'turn-a',
          toolCallId: 'call-1',
          toolName: 'Bash',
        }),
        ev({ method: 'turn.aborted', turnId: 'turn-a', reason: 'stopped' }),
        ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
        ev({
          method: 'tool.started',
          itemId: 'i2',
          turnId: 'turn-b',
          toolCallId: 'call-1',
          toolName: 'Bash',
        }),
        ev({
          method: 'tool.completed',
          itemId: 'i2',
          turnId: 'turn-b',
          toolCallId: 'call-1',
          toolName: 'Bash',
          status: 'success',
          output: 'B result',
          eventId: 'b-result',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-b',
          finishReason: 'stop',
        }),
        ev({ method: 'turn.started', turnId: 'turn-c', prompt: 'third' }),
        ev({ method: 'content.text-delta', itemId: 'i3', delta: 'C answers.' }),
        // A's own delayed result, arriving two turns later.
        ev({
          method: 'tool.completed',
          itemId: 'i1',
          turnId: 'turn-a',
          toolCallId: 'call-1',
          toolName: 'Bash',
          status: 'success',
          output: 'A result',
          eventId: 'a-result',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-c',
          finishReason: 'stop',
        }),
      ]);

      const byTurn = (turnId: string) =>
        messages.find(
          (message) =>
            message.role === 'assistant' && message.metadata?.turnId === turnId,
        )!;
      const aTools = toolPartsOf(byTurn('turn-a'));
      expect(aTools).toHaveLength(1);
      expect(aTools[0]).toMatchObject({
        state: 'result',
        result: 'A result',
        sourceEventId: 'a-result',
      });
      const bTools = toolPartsOf(byTurn('turn-b'));
      expect(bTools).toHaveLength(1);
      expect(bTools[0]).toMatchObject({ state: 'result', result: 'B result' });
      expect(toolPartsOf(byTurn('turn-c'))).toHaveLength(0);
    });

    /**
     * station#1569 (H1): `unresolved` is the one terminal that can be
     * overtaken. The adapter publishes it when the stop grace elapses, then
     * publishes the real `tool_result` if the SDK was still holding one
     * (`claude-adapter-events.ts`'s `settledToolCalls`). Retiring the slot
     * like any other terminal left the reader with two rows for one call —
     * "no result was reported" sitting beside the result.
     */
    describe('a real result supersedes an unresolved row (station#1569 H1)', () => {
      it('leaves ONE row, carrying the real outcome and the real event id', () => {
        const messages = projectRuntimeEventsToMessages([
          ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
          ev({
            method: 'tool.started',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            arguments: { command: 'npm test' },
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'unresolved',
            output:
              'No result was reported before the session ended; whether the tool ran is unknown.',
            eventId: 'settle-result',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'real output',
            eventId: 'real-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-a',
            finishReason: 'stop',
          }),
        ]);

        const turnA = messages.find(
          (message) =>
            message.role === 'assistant' &&
            message.metadata?.turnId === 'turn-a',
        )!;
        const tools = toolPartsOf(turnA);
        expect(tools).toHaveLength(1);
        expect(tools[0]).toMatchObject({
          toolCallId: 'call-1',
          state: 'result',
          result: 'real output',
          sourceEventId: 'real-result',
          isError: false,
        });
      });

      // Review D1: a superseding terminal with no text (empty or image-only
      // content) must still replace the body, or the completed row keeps
      // Station's own "no result was reported" sentence as its output.
      it('drops the unresolved sentence when the real result carries no text', () => {
        const messages = projectRuntimeEventsToMessages([
          ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
          ev({
            method: 'tool.started',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            arguments: { command: 'npm test' },
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'unresolved',
            output:
              'No result was reported before the session ended; whether the tool ran is unknown.',
            eventId: 'settle-result',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            eventId: 'real-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-a',
            finishReason: 'stop',
          }),
        ]);

        const turnA = messages.find(
          (message) =>
            message.role === 'assistant' &&
            message.metadata?.turnId === 'turn-a',
        )!;
        const tools = toolPartsOf(turnA);
        expect(tools).toHaveLength(1);
        expect(tools[0]).toMatchObject({
          state: 'result',
          sourceEventId: 'real-result',
        });
        expect(tools[0]).not.toHaveProperty('result');
        expect(JSON.stringify(tools[0])).not.toContain(
          'No result was reported',
        );
      });

      it('supersedes across the turn boundary, where the real case lives', () => {
        // What actually happens: the settle rides `session.exited`, the turn
        // is emitted, and the SDK drains the held result afterwards.
        const messages = projectRuntimeEventsToMessages([
          ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
          ev({
            method: 'tool.started',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'unresolved',
            output: 'No result was reported before the session ended.',
            eventId: 'settle-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-a',
            finishReason: 'stop',
          }),
          ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
          ev({
            method: 'content.text-delta',
            itemId: 'i2',
            delta: 'B answers.',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'real output',
            eventId: 'real-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-b',
            finishReason: 'stop',
          }),
        ]);

        const byTurn = (turnId: string) =>
          messages.find(
            (message) =>
              message.role === 'assistant' &&
              message.metadata?.turnId === turnId,
          )!;
        const aTools = toolPartsOf(byTurn('turn-a'));
        expect(aTools).toHaveLength(1);
        expect(aTools[0]).toMatchObject({
          state: 'result',
          result: 'real output',
          sourceEventId: 'real-result',
        });
        // …and not as a second row on whatever turn was open.
        expect(toolPartsOf(byTurn('turn-b'))).toHaveLength(0);
      });

      it('does not settle it from a completion that names another turn', () => {
        // The M2 rule still governs: superseding is a relaxation of finality,
        // not of turn identity.
        const messages = projectRuntimeEventsToMessages([
          ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
          ev({
            method: 'tool.started',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'unresolved',
            output: 'No result was reported before the session ended.',
            eventId: 'settle-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-a',
            finishReason: 'stop',
          }),
          ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
          ev({
            method: 'tool.completed',
            itemId: 'i9',
            turnId: 'turn-b',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'B result',
            eventId: 'b-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-b',
            finishReason: 'stop',
          }),
        ]);

        const byTurn = (turnId: string) =>
          messages.find(
            (message) =>
              message.role === 'assistant' &&
              message.metadata?.turnId === turnId,
          )!;
        expect(toolPartsOf(byTurn('turn-a'))[0]).toMatchObject({
          state: 'unresolved',
          sourceEventId: 'settle-result',
        });
        expect(toolPartsOf(byTurn('turn-b'))[0]).toMatchObject({
          state: 'result',
          result: 'B result',
        });
      });

      it('keeps a settled success final — only unresolved is overtakeable', () => {
        // The discriminating control for the "distinct durable result" rule
        // this change carves an exception into.
        const messages = projectRuntimeEventsToMessages([
          ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
          ev({
            method: 'tool.started',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'first output',
            eventId: 'first-result',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-a',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'second output',
            eventId: 'second-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-a',
            finishReason: 'stop',
          }),
        ]);

        const tools = toolPartsOf(
          messages.find(
            (message) =>
              message.role === 'assistant' &&
              message.metadata?.turnId === 'turn-a',
          )!,
        );
        expect(tools).toHaveLength(2);
        expect(tools).toMatchObject([
          { sourceEventId: 'first-result', result: 'first output' },
          { sourceEventId: 'second-result', result: 'second output' },
        ]);
      });
    });

    // station#1569 (item 2): the other half of the M2 rule — a CARRIED row
    // whose own turn had no identity is not a mismatch. Only the comment said
    // so; these execute the `carriedEntry.turnKey === undefined` branch and
    // pin what it buys and what it costs.
    describe('a carried row whose turn had no identity (station#1569 item 2)', () => {
      /** The mixed-vintage shape: a turn recorded before `turnId` reached
       * these events, whose result arrives once it had. */
      const unidentifiedTurnWithOpenCall = [
        ev({ method: 'turn.started', prompt: 'first' }),
        ev({
          method: 'tool.started',
          itemId: 'i1',
          toolCallId: 'call-1',
          toolName: 'Bash',
        }),
        ev({ method: 'turn.completed', finishReason: 'stop' }),
      ];

      it('is settled in place by a completion that names a turn, rather than stranded', () => {
        const messages = projectRuntimeEventsToMessages([
          ...unidentifiedTurnWithOpenCall,
          ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
          ev({
            method: 'content.text-delta',
            itemId: 'i2',
            delta: 'B answers.',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i1',
            turnId: 'turn-b',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'late output',
            eventId: 'late-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-b',
            finishReason: 'stop',
          }),
        ]);

        const assistants = messages.filter(
          (message) => message.role === 'assistant',
        );
        const unidentified = assistants.find(
          (message) => message.metadata?.turnId === undefined,
        )!;
        const turnB = assistants.find(
          (message) => message.metadata?.turnId === 'turn-b',
        )!;
        const carried = toolPartsOf(unidentified);
        expect(carried).toHaveLength(1);
        expect(carried[0]).toMatchObject({
          toolCallId: 'call-1',
          state: 'result',
          result: 'late output',
          sourceEventId: 'late-result',
        });
        // Treating it as a mismatch would have appended a duplicate,
        // result-only row here and left the row above reading "running".
        expect(toolPartsOf(turnB)).toHaveLength(0);
      });

      it('loses to the CURRENT turn when that turn reuses the call id', () => {
        const messages = projectRuntimeEventsToMessages([
          ...unidentifiedTurnWithOpenCall,
          ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
          ev({
            method: 'tool.started',
            itemId: 'i2',
            turnId: 'turn-b',
            toolCallId: 'call-1',
            toolName: 'Bash',
          }),
          ev({
            method: 'tool.completed',
            itemId: 'i2',
            turnId: 'turn-b',
            toolCallId: 'call-1',
            toolName: 'Bash',
            status: 'success',
            output: 'B result',
            eventId: 'b-result',
          }),
          ev({
            method: 'turn.completed',
            turnId: 'turn-b',
            finishReason: 'stop',
          }),
        ]);

        const assistants = messages.filter(
          (message) => message.role === 'assistant',
        );
        const unidentified = assistants.find(
          (message) => message.metadata?.turnId === undefined,
        )!;
        const turnB = assistants.find(
          (message) => message.metadata?.turnId === 'turn-b',
        )!;
        // The carried map is consulted LAST, so an open call on the current
        // turn always outranks a same-id row carried from an earlier one.
        expect(toolPartsOf(turnB)).toHaveLength(1);
        expect(toolPartsOf(turnB)[0]).toMatchObject({
          state: 'result',
          result: 'B result',
        });
        // The identity-less row is still owed the result it was promised —
        // it is not retired by another turn's answer.
        expect(toolPartsOf(unidentified)).toHaveLength(1);
        expect(toolPartsOf(unidentified)[0]).toMatchObject({ state: 'call' });
        expect(toolPartsOf(unidentified)[0]).not.toHaveProperty('result');
      });
    });

    it('puts a start-less late completion on the turn its own turnId names, never on the open one', () => {
      const messages = projectRuntimeEventsToMessages([
        ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'first' }),
        ev({ method: 'content.text-delta', itemId: 'i0', delta: 'A answers.' }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-a',
          finishReason: 'stop',
        }),
        ev({ method: 'turn.started', turnId: 'turn-b', prompt: 'second' }),
        ev({ method: 'content.text-delta', itemId: 'i2', delta: 'B answers.' }),
        ev({
          method: 'tool.completed',
          itemId: 'i9',
          turnId: 'turn-a',
          toolCallId: 'orphan-call',
          toolName: 'Bash',
          status: 'success',
          output: 'orphan output',
          eventId: 'orphan-result',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'turn-b',
          finishReason: 'stop',
        }),
      ]);

      const turnA = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-a',
      )!;
      const turnB = messages.find(
        (message) =>
          message.role === 'assistant' && message.metadata?.turnId === 'turn-b',
      )!;
      expect(toolPartsOf(turnA)).toHaveLength(1);
      expect(toolPartsOf(turnA)[0]).toMatchObject({
        toolCallId: 'orphan-call',
        sourceEventId: 'orphan-result',
      });
      expect(toolPartsOf(turnB)).toHaveLength(0);
    });
  });
});

it('retains the invocation name when an imported result supplies the generic fallback', () => {
  const messages = projectRuntimeEventsToMessages([
    ev({ method: 'turn.started', turnId: 'keep-name', prompt: 'read' }),
    ev({
      method: 'tool.started',
      turnId: 'keep-name',
      toolCallId: 'read-1',
      toolName: 'Read',
      arguments: { file_path: 'file.ts' },
    }),
    ev({
      method: 'tool.completed',
      turnId: 'keep-name',
      toolCallId: 'read-1',
      toolName: 'tool',
      status: 'success',
      output: 'contents',
    }),
  ]);
  const tool = messages
    .flatMap((message) => message.parts)
    .find((part) => part.toolCallId === 'read-1');
  expect(tool).toMatchObject({
    toolName: 'Read',
    args: { file_path: 'file.ts' },
    output: 'contents',
  });
});

it('retains stated tool purpose through durable projection', () => {
  const messages = projectRuntimeEventsToMessages([
    ev({ method: 'turn.started', turnId: 'purpose-turn', prompt: 'inspect' }),
    ev({
      method: 'tool.started',
      turnId: 'purpose-turn',
      toolCallId: 'purpose-call',
      toolName: 'read_file',
      arguments: { path: 'README.md' },
      purpose: 'Inspect project documentation',
    }),
  ]);
  expect(
    messages
      .flatMap((message) => message.parts)
      .find((part) => part.toolCallId === 'purpose-call'),
  ).toMatchObject({
    toolName: 'read_file',
    purpose: 'Inspect project documentation',
    args: { path: 'README.md' },
  });
});

describe('#2316 request.opened binds the approval card to the request it answers', () => {
  const toolPart = (
    messages: ReturnType<typeof projectRuntimeEventsToMessages>,
    toolCallId: string,
  ) =>
    messages
      .flatMap((message) => message.parts)
      .find(
        (part) =>
          part.type === 'tool-invocation' && part.toolCallId === toolCallId,
      );

  it('binds by the exact call id and stamps the requesting thread, not the newest same-named call', () => {
    const requestOpened = ev({
      method: 'request.opened',
      requestId: 'req-first',
      requestType: 'approval',
      payload: { toolName: 'Bash', toolCallId: 'bash-first' },
    });
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'turn-a', prompt: 'Run both' }),
      ev({
        method: 'tool.started',
        turnId: 'turn-a',
        toolCallId: 'bash-first',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
      ev({
        method: 'tool.started',
        turnId: 'turn-a',
        toolCallId: 'bash-second',
        toolName: 'Bash',
        arguments: { command: 'pwd' },
      }),
      // Claude's canUseTool for the FIRST call. A name-only fold picked the
      // newest Bash (`bash-second`) — a card beside the wrong command.
      requestOpened,
    ]);

    expect(toolPart(messages, 'bash-first')).toMatchObject({
      needsApproval: true,
      approvalId: 'req-first',
      approvalThreadId: 't1',
      // The exact prompt the card answers (sent as expectedRequestEventId).
      approvalEventId: requestOpened.eventId,
      state: 'awaiting-approval',
    });
    expect(toolPart(messages, 'bash-second')).not.toHaveProperty('approvalId');
  });

  // docs/design/event-content-spill.md: a bound call whose spilled
  // arguments arrive after the request marks the card as needing a load,
  // so it shows Review before the server has to refuse an allow.
  it('a spilled bound call that arrives after its request marks the card as needing a load', () => {
    const requestOpened = ev({
      method: 'request.opened',
      requestId: 'req-late',
      requestType: 'approval',
      payload: { toolName: 'apply_patch', toolCallId: 'patch-1' },
    });
    const ref = {
      $stationContent: 1,
      ref: `sha256-${'c'.repeat(64)}`,
      kind: 'string',
      bytes: 90_000,
      preview: '+line',
    };
    const before = [
      ev({ method: 'turn.started', turnId: 'turn-l', prompt: 'Patch' }),
      ev({
        method: 'tool.started',
        turnId: 'turn-l',
        toolCallId: 'patch-1',
        toolName: 'apply_patch',
        arguments: { changes: {} },
      }),
      requestOpened,
    ];
    expect(
      toolPart(projectRuntimeEventsToMessages(before), 'patch-1'),
    ).not.toHaveProperty('approvalContentEvent');
    const messages = projectRuntimeEventsToMessages([
      ...before,
      ev({
        method: 'tool.started',
        turnId: 'turn-l',
        toolCallId: 'patch-1',
        toolName: 'apply_patch',
        spilledContent: { v: 1, count: 1, bytes: 90_000 },
        arguments: { changes: { 'a.ts': { diff: ref } } },
      }),
    ]);
    expect(toolPart(messages, 'patch-1')).toMatchObject({
      approvalId: 'req-late',
      approvalContentEvent: requestOpened,
    });
  });

  it('never binds a subagent’s request whose exact call id misses onto a same-named main-thread call', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'turn-m', prompt: 'Delegate' }),
      ev({
        method: 'tool.started',
        turnId: 'turn-m',
        toolCallId: 'main-bash',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
      ev({
        method: 'request.opened',
        requestId: 'req-sub',
        requestType: 'approval',
        payload: { toolName: 'Bash', toolCallId: 'sub-call', agentId: 'a1' },
      }),
    ]);
    expect(toolPart(messages, 'main-bash')).not.toHaveProperty('approvalId');
  });

  it('stamps the child session on a child’s request folded inside the parent’s turn', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        threadId: 'parent',
        turnId: 'turn-p',
        prompt: 'Go',
      }),
      ev({
        method: 'tool.started',
        threadId: 'child',
        turnId: 'turn-c',
        toolCallId: 'child-call',
        toolName: 'Read',
        arguments: { path: 'a' },
      }),
      ev({
        method: 'request.opened',
        threadId: 'child',
        requestId: 'req-child',
        requestType: 'approval',
        payload: { toolName: 'Read', toolCallId: 'child-call' },
      }),
    ]);
    expect(toolPart(messages, 'child-call')).toMatchObject({
      approvalId: 'req-child',
      approvalThreadId: 'child',
    });
  });

  it('never binds an exact call id across sessions that reuse it', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        threadId: 'session-a',
        turnId: 'turn-a',
        prompt: 'Go',
      }),
      ev({
        method: 'tool.started',
        threadId: 'session-a',
        turnId: 'turn-a',
        toolCallId: 'call-1',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
      // Another session in the lineage reuses the same provider call id.
      ev({
        method: 'request.opened',
        threadId: 'session-b',
        requestId: 'req-b',
        requestType: 'approval',
        payload: { toolName: 'Bash', toolCallId: 'call-1' },
      }),
    ]);
    expect(toolPart(messages, 'call-1')).not.toHaveProperty('approvalId');
  });

  it('never binds another session’s id-less request onto the folded turn’s call', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        threadId: 'successor',
        turnId: 'turn-s',
        prompt: 'Run it',
      }),
      ev({
        method: 'tool.started',
        threadId: 'successor',
        turnId: 'turn-s',
        toolCallId: 'bash-successor',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
      // A request from a DIFFERENT session in the same conversation lineage,
      // with no call id — only its tool name matches.
      ev({
        method: 'request.opened',
        threadId: 'predecessor',
        requestId: 'req-predecessor',
        requestType: 'approval',
        payload: { toolName: 'Bash' },
      }),
    ]);

    expect(toolPart(messages, 'bash-successor')).not.toHaveProperty(
      'approvalId',
    );
  });

  it('keeps the same-thread name fallback, without stealing a call already awaiting another request', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'turn-n', prompt: 'Run both' }),
      ev({
        method: 'tool.started',
        turnId: 'turn-n',
        toolCallId: 'bash-one',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
      ev({
        method: 'tool.started',
        turnId: 'turn-n',
        toolCallId: 'bash-two',
        toolName: 'Bash',
        arguments: { command: 'pwd' },
      }),
      ev({
        method: 'request.opened',
        requestId: 'req-one',
        requestType: 'approval',
        payload: { toolName: 'Bash' },
      }),
      ev({
        method: 'request.opened',
        requestId: 'req-two',
        requestType: 'approval',
        payload: { toolName: 'Bash' },
      }),
    ]);

    expect(toolPart(messages, 'bash-two')).toMatchObject({
      approvalId: 'req-one',
      approvalThreadId: 't1',
    });
    expect(toolPart(messages, 'bash-one')).toMatchObject({
      approvalId: 'req-two',
      approvalThreadId: 't1',
    });
  });
});

describe('#2316 a bound card is retired when its request can no longer be answered', () => {
  const bashCard = (
    messages: ReturnType<typeof projectRuntimeEventsToMessages>,
  ) =>
    messages
      .flatMap((message) => message.parts)
      .find(
        (part) => part.type === 'tool-invocation' && part.toolCallId === 'c1',
      );
  const openOnTurnOne = () => [
    ev({ method: 'turn.started', turnId: 't-1', prompt: 'Run it' }),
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
  ];

  it.each([
    [
      'turn.aborted',
      { method: 'turn.aborted', turnId: 't-1', reason: 'interrupted' },
    ],
    ['turn.completed', { method: 'turn.completed', turnId: 't-1' }],
    ['session.exited', { method: 'session.exited', exitCode: 0 }],
  ] as const)('after %s, even with a later completed turn', (_name, end) => {
    const messages = projectRuntimeEventsToMessages([
      ...openOnTurnOne(),
      ev(end as never),
      ev({ method: 'turn.started', turnId: 't-2', prompt: 'Next' }),
      ev({ method: 'turn.completed', turnId: 't-2', outputText: 'Done' }),
    ]);
    expect(bashCard(messages)).toMatchObject({
      approvalId: 'req-c1',
      needsApproval: false,
    });
  });

  it('stays open across another session’s turn end', () => {
    const messages = projectRuntimeEventsToMessages([
      ...openOnTurnOne(),
      ev({ method: 'turn.completed', threadId: 'other-session', turnId: 'x' }),
    ]);
    expect(bashCard(messages)).toMatchObject({ needsApproval: true });
  });

  it('settles on a request.resolved that arrives after its turn was emitted', () => {
    const messages = projectRuntimeEventsToMessages([
      ...openOnTurnOne(),
      ev({ method: 'turn.started', turnId: 't-2', prompt: 'Queued' }),
      ev({ method: 'request.resolved', requestId: 'req-c1', status: 'denied' }),
    ]);
    expect(bashCard(messages)).toMatchObject({
      needsApproval: false,
      approvalStatus: 'user-denied',
    });
  });
});

describe('#2316 retired and cancelled cards, and subagent requests', () => {
  const card = (events: CanonicalRuntimeEvent[]) =>
    projectRuntimeEventsToMessages(events)
      .flatMap((message) => message.parts)
      .find(
        (part) => part.type === 'tool-invocation' && part.toolCallId === 'c1',
      );
  const opened = (payload: Record<string, unknown>) => [
    ev({ method: 'turn.started', turnId: 't-1', prompt: 'Run it' }),
    ev({
      method: 'tool.started',
      turnId: 't-1',
      toolCallId: 'c1',
      toolName: 'Bash',
      arguments: { command: 'ls' },
    }),
    ev({
      method: 'request.opened',
      requestId: 'req-c1',
      requestType: 'approval',
      payload: { toolName: 'Bash', toolCallId: 'c1', ...payload },
    }),
  ];

  it('marks a card retired by its turn end as cancelled', () => {
    expect(
      card([
        ...opened({}),
        ev({ method: 'turn.aborted', turnId: 't-1', reason: 'interrupted' }),
      ]),
    ).toMatchObject({
      needsApproval: false,
      cancelled: true,
      state: 'cancelled',
    });
  });

  it('marks a card settled as cancelled as cancelled', () => {
    expect(
      card([
        ...opened({}),
        ev({
          method: 'request.resolved',
          requestId: 'req-c1',
          status: 'cancelled',
        }),
      ]),
    ).toMatchObject({
      needsApproval: false,
      cancelled: true,
      state: 'cancelled',
    });
  });

  // #6170: a call that never ran is ended by what settled it, so its tool
  // group's duration has an end.
  it.each([
    [
      'denied',
      {
        method: 'request.resolved',
        requestId: 'req-c1',
        status: 'denied',
      },
    ],
    [
      'settled as cancelled',
      {
        method: 'request.resolved',
        requestId: 'req-c1',
        status: 'cancelled',
      },
    ],
    [
      'retired by its turn end',
      { method: 'turn.aborted', turnId: 't-1', reason: 'interrupted' },
    ],
  ] as const)('ends a card %s at the settling event', (_name, settle) => {
    const settledAt = '2026-06-27T00:00:14.000Z';
    expect(
      card([...opened({}), ev({ ...settle, createdAt: settledAt } as never)]),
    ).toMatchObject({ completedAt: settledAt });
  });

  it('keeps the end a tool result already recorded on a denied card', () => {
    expect(
      card([
        ...opened({}),
        ev({
          method: 'tool.completed',
          turnId: 't-1',
          toolCallId: 'c1',
          status: 'error',
          error: 'denied',
          createdAt: '2026-06-27T00:00:09.000Z',
        }),
        ev({
          method: 'request.resolved',
          requestId: 'req-c1',
          status: 'denied',
          createdAt: '2026-06-27T00:00:14.000Z',
        }),
      ]),
    ).toMatchObject({ completedAt: '2026-06-27T00:00:09.000Z' });
  });

  it('keeps a subagent request open across the main turn completion only', () => {
    const subagent = opened({ agentId: 'agent-bg' });
    expect(
      card([...subagent, ev({ method: 'turn.completed', turnId: 't-1' })]),
    ).toMatchObject({ needsApproval: true });
    for (const end of [
      // An interrupt: the adapter settles every open request anyway.
      { method: 'turn.aborted', turnId: 't-1', reason: 'interrupted' },
      // A boot recovery's abort: no process holds the request any more.
      {
        method: 'turn.aborted',
        turnId: 't-1',
        reason: 'interrupted by restart',
        recoveryTerminal: true,
      },
      { method: 'session.exited', exitCode: 0 },
    ]) {
      expect(card([...subagent, ev(end as never)])).toMatchObject({
        needsApproval: false,
        cancelled: true,
      });
    }
  });
});

describe('projectRuntimeEventsToMessages — images a tool returned', () => {
  const screenshot = {
    kind: 'image' as const,
    name: 'image-1.png',
    mimeType: 'image/png' as const,
    size: 68,
    blobRef: `sha256-${'a'.repeat(64)}`,
  };

  it('places the image directly after its tool row and before later prose', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'shot', prompt: 'screenshot it' }),
      ev({
        method: 'tool.started',
        turnId: 'shot',
        toolCallId: 'cap',
        toolName: 'screenshot',
        arguments: {},
      }),
      ev({
        eventId: 'cap-done',
        method: 'tool.completed',
        turnId: 'shot',
        toolCallId: 'cap',
        toolName: 'screenshot',
        status: 'success',
        attachments: [screenshot],
      } as never),
      ev({
        method: 'content.text-delta',
        turnId: 'shot',
        delta: 'Here it is.',
      }),
      ev({ method: 'turn.completed', turnId: 'shot' }),
    ]);
    const assistant = messages.find((m) => m.role === 'assistant')!;
    expect(assistant.parts.map((part) => part.type)).toEqual([
      'tool-invocation',
      'file',
      'text',
    ]);
    expect(assistant.parts[1]).toEqual({
      type: 'file',
      blobRef: screenshot.blobRef,
      mediaType: 'image/png',
      name: 'image-1.png',
      toolCallId: 'cap',
      sourceEventId: 'cap-done',
    });
  });

  it("a late result's image lands on the earlier turn's row, once", () => {
    const late = ev({
      eventId: 'late-done',
      method: 'tool.completed',
      turnId: 'first',
      toolCallId: 'bg',
      toolName: 'screenshot',
      status: 'success',
      attachments: [screenshot],
    } as never);
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'first', prompt: 'go' }),
      ev({
        method: 'tool.started',
        turnId: 'first',
        toolCallId: 'bg',
        toolName: 'screenshot',
        arguments: {},
      }),
      ev({ method: 'turn.completed', turnId: 'first' }),
      ev({ method: 'turn.started', turnId: 'second', prompt: 'next' }),
      late,
      // A replayed copy of the same terminal must not double the image.
      late,
      ev({ method: 'turn.completed', turnId: 'second' }),
    ]);
    const assistants = messages.filter((m) => m.role === 'assistant');
    expect(assistants[0]!.parts.map((part) => part.type)).toEqual([
      'tool-invocation',
      'file',
    ]);
    expect(
      assistants
        .slice(1)
        .flatMap((m) => m.parts)
        .filter((p) => p.type === 'file'),
    ).toEqual([]);
  });
});

describe('another agent’s message (#3419)', () => {
  const sender = {
    kind: 'agent-session' as const,
    sessionId: 'sender-1',
    title: 'Fix login',
    engine: 'claude',
    requestKey: 'request-key-1',
  };
  const fromAgent = (text: string) => ({
    prompt: frameAgentMessage(sender, text),
    clientOrigin: {
      version: 1,
      actor: { kind: 'internal' },
      reported: { version: 1, surface: 'unknown', build: null },
      sender,
    },
  });

  it('projects a start as the sender’s words, with the sender on the row', () => {
    const [message] = projectRuntimeEventsToMessages(
      [
        ev({
          method: 'turn.started',
          turnId: 'a1',
          ...fromAgent('Please rebase onto main.'),
        } as never),
      ],
      { stableIds: true },
    );
    expect(message).toMatchObject({
      role: 'user',
      parts: [{ type: 'text', text: 'Please rebase onto main.' }],
      metadata: { sender },
    });
  });

  it('projects a steer the same way, and only that row carries the sender', () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'a1', prompt: 'Review it' }),
      ev({ method: 'content.text-delta', turnId: 'a1', delta: 'Reading.' }),
      ev({
        method: 'turn.started',
        turnId: 'a1',
        inputKind: 'steer',
        ...fromAgent('Skip the lockfile.'),
      } as never),
    ]);
    const users = messages.filter((message) => message.role === 'user');
    expect(users[0]?.metadata?.sender).toBeUndefined();
    expect(users[1]).toMatchObject({
      parts: [{ type: 'text', text: 'Skip the lockfile.' }],
      metadata: { inputKind: 'steer', sender },
    });
  });

  it('does not treat a person’s message that merely looks like a frame as an agent’s', () => {
    const [message] = projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'p1',
        prompt: frameAgentMessage(sender, 'pasted by a person'),
        clientOrigin: {
          version: 1,
          actor: { kind: 'operator' },
          reported: { version: 1, surface: 'web', build: null },
        },
      } as never),
    ]);
    expect(message?.metadata?.sender).toBeUndefined();
    expect(message?.parts[0]?.text).toContain(
      '[Station: a message from another',
    );
  });
});

describe('engine-opened cause survives settlement and rehydration (#3419)', () => {
  it('keeps the provider cause on the settled answer and resets it at a person turn', () => {
    const recorded = [
      ev({
        method: 'turn.started',
        turnId: 'provider-1',
        metadata: { trigger: 'provider' },
      }),
      ev({
        method: 'content.text-delta',
        turnId: 'provider-1',
        delta: 'Background work finished.',
      }),
      ev({
        method: 'turn.completed',
        turnId: 'provider-1',
        outputText: 'Background work finished.',
        metadata: { trigger: 'provider' },
      }),
      ev({ method: 'turn.started', turnId: 'person-2', prompt: 'Thanks.' }),
      ev({
        method: 'content.text-delta',
        turnId: 'person-2',
        delta: 'You are welcome.',
      }),
      ev({
        method: 'turn.completed',
        turnId: 'person-2',
        outputText: 'You are welcome.',
      }),
    ];
    const reopened = projectRuntimeEventsToMessages(
      JSON.parse(JSON.stringify(recorded)),
      { stableIds: true },
    );
    const answers = reopened.filter((message) => message.role === 'assistant');
    expect(answers[0]?.metadata?.sender).toEqual({
      kind: 'provider',
      sessionId: 't1',
      engine: 'claude',
    });
    expect(answers[1]?.metadata?.sender).toBeUndefined();
    expect(reopened.filter((message) => message.role === 'user')).toHaveLength(
      1,
    );
  });
});

// An ACP `session/load` replays the whole conversation as `session/update`
// notifications; before the adapter stopped persisting them, they were stored
// as turn-less content between the resumed `session.started` and the next
// `turn.started`. Shapes follow the stored events (content scrubbed).
describe('turn-less content after a session resume', () => {
  const acp = (
    createdAt: string,
    e: Partial<CanonicalRuntimeEvent> & { method: string },
  ) =>
    ({
      eventId: `acp-${n++}`,
      provider: 'acp',
      threadId: 'station:resume',
      createdAt,
      ...e,
    }) as unknown as CanonicalRuntimeEvent;
  const events = [
    acp('2026-10-13T20:30:00.000Z', {
      method: 'turn.started',
      turnId: 'turn-a',
      prompt: 'first question',
      attachments: [],
    }),
    acp('2026-10-13T20:30:05.000Z', {
      method: 'content.text-delta',
      turnId: 'turn-a',
      itemId: 'msg_a',
      delta: 'first answer',
    }),
    acp('2026-10-13T20:30:06.000Z', {
      method: 'turn.completed',
      turnId: 'turn-a',
      finishReason: 'stop',
    }),
    acp('2026-10-13T23:35:07.000Z', {
      method: 'session.started',
      sessionId: 'station:resume',
      initialState: 'created',
    }),
    acp('2026-10-13T23:35:08.901Z', {
      method: 'content.reasoning-delta',
      itemId: 'msg_a',
      delta: 'replayed thinking',
    }),
    acp('2026-10-13T23:35:08.913Z', {
      method: 'content.text-delta',
      itemId: 'msg_a',
      delta: 'replayed first answer',
    }),
    acp('2026-10-13T23:35:08.914Z', {
      method: 'tool.started',
      itemId: 'call_replay',
      toolCallId: 'call_replay',
      toolName: 'list_projects',
      toolKind: 'other',
      arguments: {},
    }),
    acp('2026-10-13T23:35:08.915Z', {
      method: 'tool.completed',
      itemId: 'call_replay',
      toolCallId: 'call_replay',
      toolName: 'list_projects',
      toolKind: 'other',
      status: 'success',
      output: '[]',
    }),
    acp('2026-10-13T23:35:10.456Z', {
      method: 'session.configured',
      sessionId: 'station:resume',
    }),
    acp('2026-10-13T23:35:10.666Z', {
      method: 'turn.started',
      turnId: 'turn-b',
      prompt: 'second question',
      attachments: [],
    }),
    acp('2026-10-13T23:35:22.000Z', {
      method: 'content.text-delta',
      turnId: 'turn-b',
      itemId: 'msg_b',
      delta: 'second answer',
    }),
    acp('2026-10-13T23:35:59.934Z', {
      method: 'turn.completed',
      turnId: 'turn-b',
      finishReason: 'stop',
    }),
  ];

  it('stamps the replayed row with its own time, so timestamp order keeps the next turn last', () => {
    const messages = projectRuntimeEventsToMessages(events, {
      stableIds: true,
    });
    const replay = messages.find(
      (m) => m.role === 'assistant' && m.metadata?.turnId === undefined,
    );
    expect(replay?.metadata?.timestamp).toBe(
      Date.parse('2026-10-13T23:35:08.901Z'),
    );
    // Every row is placeable, and ordering by time (what the chat dock does)
    // ends on turn B's answer rather than the replayed one.
    expect(
      messages.every((m) => typeof m.metadata?.timestamp === 'number'),
    ).toBe(true);
    const byTime = [...messages].sort(
      (left, right) =>
        (left.metadata!.timestamp as number) -
        (right.metadata!.timestamp as number),
    );
    expect(byTime.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(byTime.at(-1)?.metadata?.turnId).toBe('turn-b');
    expect(
      byTime
        .at(-1)
        ?.parts.filter((p) => p.type === 'text')
        .map((p) => p.text),
    ).toEqual(['second answer']);
  });
});

// Only an exact live turn can distinguish a running call from one whose
// outcome is still unknown. Other turns keep their recorded state.
describe('projectRuntimeEventsToMessages — calls in a live open turn', () => {
  const openTurn = (extra: CanonicalRuntimeEvent[] = []) => [
    ev({ method: 'turn.started', turnId: 'live', prompt: 'go' }),
    ev({
      method: 'tool.started',
      turnId: 'live',
      toolCallId: 'done',
      toolName: 'Bash',
      arguments: { command: 'ls' },
    }),
    ev({
      method: 'tool.completed',
      turnId: 'live',
      toolCallId: 'done',
      toolName: 'Bash',
      status: 'success',
      output: 'a b',
    }),
    ev({
      method: 'tool.started',
      turnId: 'live',
      toolCallId: 'busy',
      toolName: 'Bash',
      arguments: { command: 'npm test' },
      createdAt: '2026-06-27T00:00:05.000Z',
    }),
    ...extra,
  ];
  const callState = (
    messages: ReturnType<typeof projectRuntimeEventsToMessages>,
    id: string,
  ) =>
    messages
      .flatMap((message) => message.parts)
      .find((part) => part.toolCallId === id);

  it('projects an outcome-less call in the live open turn as running, with its start', () => {
    const messages = projectRuntimeEventsToMessages(openTurn(), {
      liveOpenTurn: {
        threadId: 't1',
        turnId: 'live',
        runningCallIds: new Set(['busy', 'done']),
      },
    });
    expect(callState(messages, 'busy')).toMatchObject({
      state: 'running',
      startedAt: '2026-06-27T00:00:05.000Z',
    });
    // A settled sibling keeps its outcome.
    expect(callState(messages, 'done')?.state).toBe('result');
  });

  it('distinguishes an unknown outcome from cancellation on reconnect', () => {
    const options = {
      liveOpenTurn: {
        threadId: 't1',
        turnId: 'live',
        runningCallIds: new Set<string>(),
      },
    };
    const fresh = projectRuntimeEventsToMessages(openTurn(), options);
    expect(callState(fresh, 'busy')?.state).toBe('outcome-unknown');
    const cancelled = projectRuntimeEventsToMessages(
      openTurn([
        ev({
          method: 'tool.completed',
          turnId: 'live',
          toolCallId: 'busy',
          toolName: 'Bash',
          status: 'cancelled',
        }),
      ]),
      options,
    );
    expect(callState(cancelled, 'busy')?.state).toBe('cancelled');
  });

  it('keeps the call unproven when the caller reports no live turn', () => {
    const messages = projectRuntimeEventsToMessages(openTurn());
    expect(callState(messages, 'busy')?.state).toBe('call');
  });

  it('keeps the call unproven when the live turn is a different one', () => {
    const messages = projectRuntimeEventsToMessages(openTurn(), {
      liveOpenTurn: {
        threadId: 't1',
        turnId: 'other',
        runningCallIds: new Set(['busy']),
      },
    });
    expect(callState(messages, 'busy')?.state).toBe('call');
  });

  it('keeps the call unproven when the live turn belongs to another session', () => {
    const messages = projectRuntimeEventsToMessages(openTurn(), {
      liveOpenTurn: {
        threadId: 't2',
        turnId: 'live',
        runningCallIds: new Set(['busy', 'done']),
      },
    });
    expect(callState(messages, 'busy')?.state).toBe('call');
  });

  it('keeps the call unproven once its turn ended, even if the caller names it', () => {
    const messages = projectRuntimeEventsToMessages(
      openTurn([
        ev({ method: 'turn.completed', turnId: 'live', finishReason: 'stop' }),
      ]),
      {
        liveOpenTurn: {
          threadId: 't1',
          turnId: 'live',
          runningCallIds: new Set(['busy', 'done']),
        },
      },
    );
    expect(callState(messages, 'busy')?.state).toBe('call');
  });

  it("keeps the call unproven when the open turn's session already exited", () => {
    const messages = projectRuntimeEventsToMessages(
      openTurn([ev({ method: 'session.exited' })]),
      {
        liveOpenTurn: {
          threadId: 't1',
          turnId: 'live',
          runningCallIds: new Set(['busy', 'done']),
        },
      },
    );
    expect(callState(messages, 'busy')?.state).toBe('call');
  });
});

describe('a check-back Station sent', () => {
  const WAKE_UP = 'wake-up:0f8fad5b-d9cb-469f-a165-70867728950e';
  const userRow = (extra: Record<string, unknown>) =>
    projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'nudge',
        prompt: '[Station] The check-back you scheduled is due.',
        ...extra,
      }),
    ]).find((message) => message.role === 'user');

  it('is marked as Station’s: its own origin and a wake-up send key', () => {
    expect(
      userRow({
        clientTurnId: WAKE_UP,
        clientOrigin: {
          version: 1,
          actor: { kind: 'internal' },
          reported: { surface: 'unknown' },
        },
      })?.metadata?.stationCheckBack,
    ).toBe(true);
  });

  it('names no other sender: an internal turn reads unattributed, a check-back does not', () => {
    const internal = {
      version: 1,
      actor: { kind: 'internal' },
      reported: { surface: 'unknown' },
    };
    expect(
      userRow({ clientTurnId: WAKE_UP, clientOrigin: internal })?.metadata
        ?.sender,
    ).toBeUndefined();
    expect(
      userRow({ clientTurnId: 'wake-up:not-an-id', clientOrigin: internal })
        ?.metadata?.sender,
    ).toMatchObject({ kind: 'unattributed' });
  });

  it('is not marked from a person’s origin, or a key that does not parse', () => {
    expect(
      userRow({
        clientTurnId: WAKE_UP,
        clientOrigin: {
          version: 1,
          actor: { kind: 'operator' },
          reported: { surface: 'web' },
        },
      })?.metadata?.stationCheckBack,
    ).toBeUndefined();
    expect(
      userRow({
        clientTurnId: 'wake-up:not-an-id',
        clientOrigin: {
          version: 1,
          actor: { kind: 'internal' },
          reported: { surface: 'unknown' },
        },
      })?.metadata?.stationCheckBack,
    ).toBeUndefined();
  });
});

describe('projectRuntimeEventsToMessages — a turn that ended with nothing to show', () => {
  const silent = (terminal: Record<string, unknown>) => [
    ev({ method: 'turn.started', turnId: 'q1', prompt: 'Say nothing' }),
    ev({ turnId: 'q1', ...terminal } as never),
  ];
  const assistantRows = (
    messages: ReturnType<typeof projectRuntimeEventsToMessages>,
  ) => messages.filter((message) => message.role === 'assistant');

  it('keeps an empty row with its completed envelope when asked', () => {
    const rows = assistantRows(
      projectRuntimeEventsToMessages(
        silent({ method: 'turn.completed', finishReason: 'stop' }),
        { markEndedTurns: true },
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.parts).toEqual([]);
    expect(rows[0]?.metadata).toMatchObject({
      turnId: 'q1',
      turnEnded: 'completed',
      provenance: expect.objectContaining({ outcome: 'completed' }),
    });
  });

  it('a stopped empty turn is the same row with an aborted envelope, and no reason text', () => {
    const rows = assistantRows(
      projectRuntimeEventsToMessages(
        silent({ method: 'turn.aborted', reason: 'interrupted' }),
        { markEndedTurns: true },
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.parts).toEqual([]);
    // An aborted turn's envelope is revoked; `turnEnded` still says how.
    expect(rows[0]?.metadata).toMatchObject({
      turnId: 'q1',
      turnEnded: 'aborted',
    });
  });

  it.each<[string, string, 'user' | 'stall' | undefined, string]>([
    ['the person stopped it', 'interrupted', 'user', 'Canceled'],
    ['an engine reported a plain stop', 'cancelled', undefined, 'Canceled'],
    ['the person forced it', FORCED_STOP_REASON, undefined, 'Canceled'],
    ['it stalled', 'interrupted', 'stall', 'No progress for too long'],
    ['it was replaced', 'superseded', undefined, 'Replaced by a newer message'],
    [
      'its agent restarted',
      'engine-restarted',
      undefined,
      'The agent restarted',
    ],
    ['the engine said why', 'Quota reached.', undefined, 'Quota reached.'],
  ])(
    'a stopped turn with text says so in words: %s',
    (_name, reason, initiatedBy, line) => {
      const events = [
        ev({ method: 'turn.started', turnId: 'q1', prompt: 'Go' }),
        ev({ method: 'content.text-delta', turnId: 'q1', delta: 'Half' }),
        ...(initiatedBy
          ? [ev({ method: 'session.stop-settled', turnId: 'q1', initiatedBy })]
          : []),
        ev({ method: 'turn.aborted', turnId: 'q1', reason }),
      ];
      // An export reads it the same way as the chat, which marks ended turns.
      for (const markEndedTurns of [true, false]) {
        const rows = assistantRows(
          projectRuntimeEventsToMessages(events, { markEndedTurns }),
        );
        expect(rows[0]?.parts.map((part) => part.text)).toEqual([
          'Half',
          `_${line}_`,
        ]);
      }
    },
  );

  it('an open turn has no row yet, and without the option an ended one has none', () => {
    expect(
      assistantRows(
        projectRuntimeEventsToMessages(
          [ev({ method: 'turn.started', turnId: 'q1', prompt: 'Wait' })],
          { markEndedTurns: true },
        ),
      ),
    ).toEqual([]);
    expect(
      assistantRows(
        projectRuntimeEventsToMessages(
          silent({ method: 'turn.completed', finishReason: 'stop' }),
        ),
      ),
    ).toEqual([]);
  });
});

describe("#4512: Station's continuation after a restart", () => {
  const KEY = 'continue-interrupted:turn-boundary:3f1c';
  const origin = (kind: string) => ({
    version: 1,
    actor: { kind },
    reported: { surface: 'unknown' },
  });
  const userRow = (extra: Record<string, unknown>) =>
    projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'continue',
        prompt: 'Station restarted while you were working.',
        ...extra,
      }),
    ]).find((message) => message.role === 'user');

  it('is marked as Station’s: its own origin and the Continue key', () => {
    expect(
      userRow({ clientTurnId: KEY, clientOrigin: origin('internal') })?.metadata
        ?.stationRestartContinuation,
    ).toBe(true);
  });

  it("is not marked for the person's own Continue, or another key", () => {
    expect(
      userRow({ clientTurnId: KEY, clientOrigin: origin('operator') })?.metadata
        ?.stationRestartContinuation,
    ).toBeUndefined();
    expect(
      userRow({
        clientTurnId: 'scheduler:run-1',
        clientOrigin: origin('internal'),
      })?.metadata?.stationRestartContinuation,
    ).toBeUndefined();
  });

  it('marks every turn Continue started, whoever pressed it, and keeps its prompt', () => {
    for (const kind of ['internal', 'operator']) {
      const row = userRow({ clientTurnId: KEY, clientOrigin: origin(kind) });
      expect(row?.metadata?.turnInterruptedContinuation).toBe(true);
      // The stored prompt is untouched: only how the row is presented changes.
      expect(row?.parts).toEqual([
        { type: 'text', text: 'Station restarted while you were working.' },
      ]);
    }
    expect(
      userRow({ clientTurnId: 'send-key-1', clientOrigin: origin('operator') })
        ?.metadata?.turnInterruptedContinuation,
    ).toBeUndefined();
    expect(
      userRow({ clientOrigin: origin('operator') })?.metadata
        ?.turnInterruptedContinuation,
    ).toBeUndefined();
  });
});

describe("Station's continuation after a memory kill", () => {
  const KEY = `memory-continue-${'a'.repeat(40)}`;
  const internal = {
    version: 1,
    actor: { kind: 'internal' },
    reported: { surface: 'unknown' },
  };
  const userRow = (extra: Record<string, unknown>) =>
    projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'continue',
        prompt: 'Continue the task from where it stopped.',
        ...extra,
      }),
    ]).find((message) => message.role === 'user');

  it('is marked as Station’s: its own origin and a continuation send key', () => {
    expect(
      userRow({ clientTurnId: KEY, clientOrigin: internal })?.metadata
        ?.stationMemoryContinuation,
    ).toBe(true);
  });

  it('is not marked for a person, or for a key that is not exactly one', () => {
    expect(
      userRow({
        clientTurnId: KEY,
        clientOrigin: { ...internal, actor: { kind: 'human' } },
      })?.metadata?.stationMemoryContinuation,
    ).toBeUndefined();
    expect(
      userRow({ clientTurnId: `${KEY}0`, clientOrigin: internal })?.metadata
        ?.stationMemoryContinuation,
    ).toBeUndefined();
  });
});

describe('a reply cut off at the output limit', () => {
  const turn = (finishReason?: string) =>
    projectRuntimeEventsToMessages(
      [
        ev({ method: 'turn.started', turnId: 'long', prompt: 'Write a lot.' }),
        ev({
          method: 'content.text-delta',
          turnId: 'long',
          delta: 'This reply runs out of room before it can',
        }),
        ev({
          method: 'turn.completed',
          turnId: 'long',
          ...(finishReason ? { finishReason } : {}),
        } as Partial<CanonicalRuntimeEvent> & { method: string }),
      ],
      { markEndedTurns: true },
    ).find((message) => message.role === 'assistant');

  it('marks the turn’s last row when the engine stopped at max-tokens', () => {
    const row = turn('max-tokens');
    expect(row?.metadata?.turnEnded).toBe('completed');
    expect(row?.metadata?.turnCutOff).toBe('max-tokens');
  });

  it.each(['stop', 'tool-calls', 'other', undefined])(
    'leaves a %s finish unmarked',
    (finishReason) => {
      expect(turn(finishReason)?.metadata).not.toHaveProperty('turnCutOff');
    },
  );
});

describe('a turn that completed after it was recorded as interrupted', () => {
  it('keeps the notice, then the reply, then says the turn finished after all', () => {
    const base = { provider: 'claude', threadId: 't' } as const;
    const events = [
      {
        ...base,
        eventId: 's',
        method: 'turn.started',
        turnId: 'late',
        createdAt: '2026-11-16T00:00:00.000Z',
        prompt: 'work',
      },
      {
        ...base,
        eventId: 'a',
        method: 'turn.aborted',
        turnId: 'late',
        createdAt: '2026-11-16T00:00:01.000Z',
        reason: TURN_ENGINE_ENDED_MESSAGE,
        recoveryTerminal: true,
      },
      {
        ...base,
        eventId: 'b',
        method: 'session.state-changed',
        createdAt: '2026-11-16T00:00:01.000Z',
        sessionId: 't',
        from: 'running',
        to: 'awaiting-approval',
        reason: TURN_ENGINE_ENDED_MESSAGE,
        sessionState: 'needs_input',
        transitionReason: 'runtime_exit',
        transitionSource: 'system_recovery',
        interruptedTurnBoundary: {
          boundaryId: 'turn-boundary:x',
          priorState: 'indeterminate',
          ownerId: 'o',
          boundaryCreatedAt: '2026-11-16T00:00:00.000Z',
          boundaryUpdatedAt: '2026-11-16T00:00:00.000Z',
        },
      },
      {
        ...base,
        eventId: 'c',
        method: 'turn.completed',
        turnId: 'late',
        createdAt: '2026-11-16T00:00:02.000Z',
        outputText: 'done after all',
      },
      {
        ...base,
        eventId: 'w',
        method: 'runtime.warning',
        turnId: 'late',
        createdAt: '2026-11-16T00:00:03.000Z',
        severity: 'warning',
        code: TURN_COMPLETED_AFTER_INTERRUPTION_CODE,
        message: 'This turn finished after all.',
      },
    ] as unknown as CanonicalRuntimeEvent[];
    const text = projectRuntimeEventsToMessages(events, {
      markEndedTurns: true,
    })
      .flatMap((message) => message.parts ?? [])
      .map((part) => ('text' in part ? String(part.text) : ''))
      .join('\n');
    expect(text).toContain(`[TURN_INTERRUPTED] ${TURN_ENGINE_ENDED_MESSAGE}`);
    expect(text).toContain('done after all');
    expect(text.indexOf('This turn finished after all.')).toBeGreaterThan(
      text.indexOf('done after all'),
    );
  });
});

describe('a user-role row a Station flow sent names that flow', () => {
  const origin = (kind: string, sender?: Record<string, unknown>) => ({
    version: 1,
    actor: { kind },
    reported: { surface: 'unknown' },
    ...(sender ? { sender } : {}),
  });
  const userRow = (extra: Record<string, unknown>) =>
    projectRuntimeEventsToMessages([
      ev({
        method: 'turn.started',
        turnId: 'origin',
        prompt: '# Task brief: fix the flaky login test',
        ...extra,
      }),
    ]).find((message) => message.role === 'user');

  it('marks a delegated brief and an Automation run that Station sent', () => {
    expect(
      userRow({
        clientOrigin: origin('internal'),
        dispatchOrigin: 'delegation',
      })?.metadata?.stationOrigin,
    ).toBe('delegation');
    expect(
      userRow({
        clientOrigin: origin('internal'),
        dispatchOrigin: 'automation',
      })?.metadata?.stationOrigin,
    ).toBe('automation');
  });

  it("never marks the person's words, another agent's message or an unknown origin", () => {
    expect(
      userRow({
        clientOrigin: origin('device'),
        dispatchOrigin: 'delegation',
      })?.metadata?.stationOrigin,
    ).toBeUndefined();
    expect(
      userRow({
        clientOrigin: origin('internal'),
        dispatchOrigin: 'delegation',
        authoredBy: 'person',
      })?.metadata?.stationOrigin,
    ).toBeUndefined();
    expect(
      userRow({
        clientOrigin: origin('internal', {
          kind: 'agent-session',
          sessionId: 'sender',
        }),
        dispatchOrigin: 'delegation',
      })?.metadata?.stationOrigin,
    ).toBeUndefined();
    expect(
      userRow({ clientOrigin: origin('internal'), dispatchOrigin: 'unknown' })
        ?.metadata?.stationOrigin,
    ).toBeUndefined();
  });
});

describe('engine display names on tool parts', () => {
  it("carries a tool's display names onto its part, including a repeated start", () => {
    const messages = projectRuntimeEventsToMessages([
      ev({ method: 'turn.started', turnId: 'names', prompt: 'Scrape it' }),
      ev({
        method: 'tool.started',
        turnId: 'names',
        toolCallId: 'fc',
        toolName: 'mcp__claude_ai_Firecrawl__firecrawl_scrape',
        arguments: {},
      }),
      // A re-emission that adds the titles updates the same part.
      ev({
        method: 'tool.started',
        turnId: 'names',
        toolCallId: 'fc',
        toolName: 'mcp__claude_ai_Firecrawl__firecrawl_scrape',
        toolTitle: 'Firecrawl scrape',
        toolServerTitle: 'Firecrawl',
        arguments: {},
      }),
      ev({
        method: 'tool.started',
        turnId: 'names',
        toolCallId: 'plain',
        toolName: 'Bash',
        arguments: { command: 'ls' },
      }),
    ]);
    const tools = messages
      .at(-1)
      ?.parts.filter((part) => part.type === 'tool-invocation');
    expect(tools).toHaveLength(2);
    expect(tools?.[0]).toMatchObject({
      toolTitle: 'Firecrawl scrape',
      toolServerTitle: 'Firecrawl',
    });
    expect(tools?.[1]).not.toHaveProperty('toolTitle');
  });
});

describe('a late terminal for an earlier turn', () => {
  const start = (turnId: string) =>
    ev({ method: 'turn.started', turnId, prompt: `ask ${turnId}` });
  const say = (turnId: string, delta: string) =>
    ev({ method: 'content.text-delta', turnId, itemId: turnId, delta });
  const complete = (turnId: string) =>
    ev({ method: 'turn.completed', turnId, finishReason: 'stop' });
  const fail = (turnId: string, message: string) =>
    ev({ method: 'runtime.error', turnId, severity: 'error', message });
  const rows = (events: CanonicalRuntimeEvent[]) =>
    projectRuntimeEventsToMessages(events, { markEndedTurns: true })
      .filter((message) => message.role !== 'user')
      .map(({ role, parts, metadata }) => [
        metadata?.turnId ?? role,
        parts.map((part) => part.text),
        metadata?.answerEligible,
        metadata?.turnEnded,
      ]);
  const answered = (turnId: string, text: string, eligible?: true) => [
    turnId,
    [text],
    eligible,
    'completed',
  ];

  it.each([
    ['completion', complete('a'), true, []],
    [
      'abort',
      ev({ method: 'turn.aborted', turnId: 'a', reason: 'stopped A' }),
      undefined,
      [],
    ],
    [
      'recovery abort',
      ev({
        method: 'turn.aborted',
        turnId: 'a',
        reason: 'restarted',
        recoveryTerminal: true,
      }),
      true,
      [],
    ],
    [
      'error',
      fail('a', 'error in A'),
      true,
      [['system', ['Another turn failed: error in A'], undefined, undefined]],
    ],
  ] as const)(
    '%s leaves both answers whole',
    (_name, late, eligible, after) => {
      expect(
        rows([
          start('a'),
          say('a', 'First.'),
          complete('a'),
          start('b'),
          say('b', 'Sec'),
          late,
          say('b', 'ond.'),
          complete('b'),
        ]),
      ).toEqual([
        answered('a', 'First.', eligible),
        answered('b', 'Second.', true),
        ...after,
      ]);
    },
  );

  it('keeps a steered turn open until its own end', () => {
    expect(
      rows([
        start('b'),
        say('b', 'Sec'),
        ev({
          method: 'turn.started',
          turnId: 'b',
          prompt: 'shorter',
          inputKind: 'steer',
        }),
        complete('a'),
        say('b', 'ond.'),
        complete('b'),
      ]),
    ).toEqual([
      ['b', ['Sec'], undefined, undefined],
      answered('b', 'ond.', true),
    ]);
  });

  it('says a refused send at once, and once, after the open turn', () => {
    const refused = () => fail('never-started', 'No capacity');
    const open = [start('b'), say('b', 'Sec')];
    expect(rows([...open, refused()])).toEqual([
      ['b', ['Sec'], undefined, undefined],
      ['system', ['Another turn failed: No capacity'], undefined, undefined],
    ]);
    expect(rows([...open, fail('b', 'B broke'), refused(), refused()])).toEqual(
      [
        ['b', ['Sec', '⚠️ B broke'], undefined, undefined],
        ['system', ['Another turn failed: No capacity'], undefined, undefined],
      ],
    );
  });

  it.each([
    ['another turn', 's1', 'a', 's1', 'b'],
    ['another Session reusing the id', 's1', 'same', 's2', 'same'],
  ] as const)(
    'retires only its own request beside %s',
    (_name, endedSession, ended, openSession, open) => {
      const ask = (requestId: string) =>
        ev({
          method: 'request.opened',
          requestId,
          requestType: 'approval',
          title: requestId,
        });
      const abort = ev({
        method: 'turn.aborted',
        turnId: ended,
        reason: 'stopped',
      });
      const messages = projectRuntimeEventsToMessages(
        [
          { ...start(ended), threadId: endedSession },
          { ...ask('ended-ask'), threadId: endedSession },
          { ...start(open), threadId: openSession },
          { ...ask('open-ask'), threadId: openSession },
          { ...abort, threadId: endedSession },
        ],
        { markEndedTurns: true },
      );
      expect(
        messages.flatMap(({ parts, metadata }) =>
          parts.flatMap(({ inputRequestRecord: record }) =>
            record
              ? [[record.requestId, record.outcome, metadata?.turnEnded]]
              : [],
          ),
        ),
      ).toEqual([
        ['ended-ask', 'cancelled', undefined],
        ['open-ask', 'pending', undefined],
      ]);
    },
  );

  it.each([
    ['no late terminal', undefined, []],
    [
      'its own completion',
      {
        method: 'turn.completed',
        finishReason: 'stop',
        outputText: 'First settled.',
      },
      [],
    ],
    [
      'a stale completion',
      {
        method: 'turn.completed',
        invocationId: 'other',
        finishReason: 'stop',
        outputText: 'First settled.',
      },
      [],
    ],
    [
      'a completion that names no invocation',
      {
        method: 'turn.completed',
        invocationId: undefined,
        finishReason: 'stop',
        outputText: 'First settled.',
      },
      [],
    ],
    [
      'a recovery abort',
      { method: 'turn.aborted', reason: 'restarted', recoveryTerminal: true },
      [],
    ],
    [
      'an error',
      { method: 'runtime.error', severity: 'error', message: 'error in A' },
      [['system', ['Another turn failed: error in A'], undefined, undefined]],
    ],
  ] as const)(
    'keeps the next answer whole when a turn with a lost outcome gets %s',
    (_name, late, after) => {
      const a = { turnId: 'a', invocationId: 'A' };
      const b = { turnId: 'b', invocationId: 'B' };
      expect(
        rows([
          ev({ ...a, method: 'turn.started', prompt: 'ask a' }),
          ev({ ...a, method: 'content.text-delta', delta: 'First' }),
          ev({
            ...a,
            method: 'session.state-changed',
            sessionId: 't1',
            sessionState: 'blocked',
            turnObservationLost: {
              boundaryId: 'lost-a',
              providerTurnId: 'a',
              invocationId: 'A',
            },
          }),
          ev({ ...b, method: 'turn.started', prompt: 'ask b' }),
          ev({ ...b, method: 'content.text-delta', delta: 'Sec' }),
          ...(late ? [ev({ ...a, ...late })] : []),
          ev({ ...b, method: 'content.text-delta', delta: 'ond.' }),
          ev({
            ...b,
            method: 'turn.completed',
            finishReason: 'stop',
            outputText: 'Second.',
          }),
        ]),
      ).toEqual([
        ['a', ['First'], undefined, undefined],
        answered('b', 'Second.', true),
        ...after,
      ]);
    },
  );

  it('still ends the open turn on a terminal that names none', () => {
    expect(
      rows([
        start('b'),
        say('b', 'Sec'),
        ev({ method: 'turn.aborted', reason: 'stopped' }),
      ]),
    ).toEqual([['b', ['Sec', '_Canceled_'], undefined, 'aborted']]);
  });
});
