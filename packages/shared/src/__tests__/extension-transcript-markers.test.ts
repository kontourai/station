import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { describe, expect, it } from 'vitest';
import {
  EXTENSION_TRANSCRIPT_MARKERS,
  extensionTranscriptMarker,
} from '../extension-transcript-markers.js';
import { projectRuntimeEventsToMessages } from '../runtime-event-projection.js';

const base = {
  provider: 'codex',
  threadId: 'external:codex:native-session',
  createdAt: '2026-10-05T00:00:00.000Z',
};
const ev = (
  eventId: string,
  e: Record<string, unknown>,
): CanonicalRuntimeEvent =>
  ({ eventId, ...base, ...e }) as unknown as CanonicalRuntimeEvent;

/** The exact shape `codex-rollout-session-source.ts` writes. */
const codexCompacted = (eventId: string, turnId?: string) =>
  ev(eventId, {
    method: 'extension.notification',
    ...(turnId ? { turnId } : {}),
    createdAt: '2026-10-05T00:00:07.000Z',
    namespace: 'codex-rollout',
    type: 'context-compacted',
    payload: { source: 'provider-event' },
  });

const grokRewound = (eventId: string, turnId?: string) =>
  ev(eventId, {
    method: 'extension.notification',
    ...(turnId ? { turnId } : {}),
    createdAt: '2026-10-05T00:00:09.000Z',
    namespace: 'grok-session',
    type: 'conversation-rewound',
    payload: { targetPromptIndex: 0 },
  });

const shape = (messages: ReturnType<typeof projectRuntimeEventsToMessages>) =>
  messages.map((message) => ({
    id: message.id,
    role: message.role,
    text: message.parts.map((part) => `${part.type}:${part.text}`).join('|'),
    ...(message.metadata?.answerEligible ? { answerEligible: true } : {}),
  }));

describe('extension transcript markers (station#3415)', () => {
  it('a marker at the end of a turn keeps the turn one canonical, answer-eligible row', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
        ev('e1', {
          method: 'content.text-delta',
          turnId: 't1',
          delta: 'the answer',
        }),
        codexCompacted('e2', 't1'),
        ev('e3', { method: 'turn.completed', turnId: 't1' }),
      ],
      { stableIds: true },
    );
    expect(shape(messages)).toEqual([
      { id: 'e0:user', role: 'user', text: 'text:question' },
      {
        id: 'e0:assistant',
        role: 'assistant',
        text: 'text:the answer',
        answerEligible: true,
      },
      {
        id: 'e2:transcript-marker',
        role: 'system',
        text: 'transcript-marker:Context compacted during this turn',
      },
    ]);
    // A held marker takes its turn's row time, so a reader that merges rows
    // by timestamp (the chat dock) keeps it after the turn, not inside it.
    expect(messages[1]!.metadata?.timestamp).toBe(
      Date.parse('2026-10-05T00:00:00.000Z'),
    );
    expect(messages[2]!.metadata).toEqual({
      timestamp: messages[1]!.metadata?.timestamp,
    });
  });

  it('a mid-turn marker leaves one assistant row and follows it once the turn closes', () => {
    const events = [
      ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
      ev('e1', {
        method: 'content.text-delta',
        turnId: 't1',
        delta: 'before. ',
      }),
      codexCompacted('e2', 't1'),
      ev('e3', { method: 'content.text-delta', turnId: 't1', delta: 'after.' }),
    ];
    // Open: the turn renders as it stands and the marker waits for its close.
    const open = projectRuntimeEventsToMessages(events, { stableIds: true });
    expect(shape(open)).toEqual([
      { id: 'e0:user', role: 'user', text: 'text:question' },
      { id: 'e0:assistant', role: 'assistant', text: 'text:before. after.' },
    ]);
    const closed = projectRuntimeEventsToMessages(
      [...events, ev('e4', { method: 'turn.completed', turnId: 't1' })],
      { stableIds: true },
    );
    expect(shape(closed)).toEqual([
      { id: 'e0:user', role: 'user', text: 'text:question' },
      {
        id: 'e0:assistant',
        role: 'assistant',
        text: 'text:before. after.',
        answerEligible: true,
      },
      {
        id: 'e2:transcript-marker',
        role: 'system',
        text: 'transcript-marker:Context compacted during this turn',
      },
    ]);
  });

  it('the open turn keeps its row id across a live marker', () => {
    const head = [
      ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
      ev('e1', {
        method: 'content.text-delta',
        turnId: 't1',
        delta: 'working',
      }),
    ];
    const before = projectRuntimeEventsToMessages(head, { stableIds: true });
    const after = projectRuntimeEventsToMessages(
      [
        ...head,
        codexCompacted('e2', 't1'),
        ev('e3', { method: 'content.text-delta', turnId: 't1', delta: ' on' }),
      ],
      { stableIds: true },
    );
    expect(after.map((message) => message.id)).toEqual(
      before.map((message) => message.id),
    );
    expect(after.at(-1)!.id).toBe('e0:assistant');
  });

  it('a marker between turns renders in place with the plain label', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'one' }),
        ev('e1', {
          method: 'content.text-delta',
          turnId: 't1',
          delta: 'answer',
        }),
        ev('e2', { method: 'turn.completed', turnId: 't1' }),
        grokRewound('e3'),
        ev('e4', { method: 'turn.started', turnId: 't2', prompt: 'two' }),
      ],
      { stableIds: true },
    );
    expect(shape(messages)).toEqual([
      { id: 'e0:user', role: 'user', text: 'text:one' },
      {
        id: 'e0:assistant',
        role: 'assistant',
        text: 'text:answer',
        answerEligible: true,
      },
      {
        id: 'e3:transcript-marker',
        role: 'system',
        text: 'transcript-marker:Rewound to an earlier prompt',
      },
      { id: 'e4:user', role: 'user', text: 'text:two' },
    ]);
    expect(messages[2]!.metadata).toEqual({
      timestamp: Date.parse('2026-10-05T00:00:09.000Z'),
    });
  });

  it('two markers and a steer in one turn still give unique ids, markers after the turn', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
        ev('e1', { method: 'content.text-delta', turnId: 't1', delta: 'one ' }),
        codexCompacted('e2', 't1'),
        codexCompacted('e3', 't1'),
        ev('e4', {
          method: 'turn.started',
          turnId: 't1',
          inputKind: 'steer',
          prompt: 'also this',
        }),
        ev('e5', { method: 'content.text-delta', turnId: 't1', delta: 'two' }),
        ev('e6', { method: 'turn.completed', turnId: 't1' }),
      ],
      { stableIds: true },
    );
    const ids = messages.map((message) => message.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(shape(messages).map(({ role, text }) => [role, text])).toEqual([
      ['user', 'text:question'],
      ['assistant', 'text:one '],
      ['user', 'text:also this'],
      ['assistant', 'text:two'],
      ['system', 'transcript-marker:Context compacted during this turn'],
      ['system', 'transcript-marker:Context compacted during this turn'],
    ]);
  });

  it('a marker held by a turn that never closes in this window is not shown', () => {
    const messages = projectRuntimeEventsToMessages([
      ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
      codexCompacted('e1', 't1'),
    ]);
    expect(messages.map((message) => message.role)).toEqual(['user']);
  });

  it('a turn whose Session exits mid-turn still shows its held marker after it', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
        ev('e1', {
          method: 'content.text-delta',
          turnId: 't1',
          delta: 'partial',
        }),
        codexCompacted('e2', 't1'),
        ev('e3', { method: 'session.exited' }),
      ],
      { stableIds: true },
    );
    expect(shape(messages)).toEqual([
      { id: 'e0:user', role: 'user', text: 'text:question' },
      { id: 'e0:assistant', role: 'assistant', text: 'text:partial' },
      {
        id: 'e2:transcript-marker',
        role: 'system',
        text: 'transcript-marker:Context compacted during this turn',
      },
    ]);
  });

  it("another Session's exit does not release this turn's held marker", () => {
    const messages = projectRuntimeEventsToMessages([
      ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
      codexCompacted('e1', 't1'),
      ev('e2', { method: 'session.exited', threadId: 'other-session' }),
    ]);
    expect(messages.map((message) => message.role)).toEqual(['user']);
  });

  it('a turn the next turn.started closes releases its markers before the new prompt', () => {
    const messages = projectRuntimeEventsToMessages([
      ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'one' }),
      ev('e1', { method: 'content.text-delta', turnId: 't1', delta: 'a' }),
      codexCompacted('e2', 't1'),
      ev('e3', { method: 'turn.started', turnId: 't2', prompt: 'two' }),
    ]);
    expect(shape(messages).map(({ role, text }) => [role, text])).toEqual([
      ['user', 'text:one'],
      ['assistant', 'text:a'],
      ['system', 'transcript-marker:Context compacted during this turn'],
      ['user', 'text:two'],
    ]);
  });

  it("station#5963: Station's Kiro compaction record is a durable marker; Kiro's own report is not", () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('e0', {
          method: 'extension.notification',
          provider: 'acp',
          namespace: '_kiro.dev',
          type: 'compaction/status',
          payload: { status: { type: 'started' }, summary: null },
        }),
        ev('e1', {
          method: 'extension.notification',
          provider: 'acp',
          namespace: '_kiro.dev',
          type: 'compaction/status',
          payload: { status: { type: 'completed' }, summary: 'notes' },
        }),
        ev('e2', {
          method: 'extension.notification',
          provider: 'acp',
          namespace: 'kiro-acp',
          type: 'context-compacted',
          payload: {},
        }),
      ],
      { stableIds: true },
    );
    expect(shape(messages)).toEqual([
      {
        id: 'e2:transcript-marker',
        role: 'system',
        text: 'transcript-marker:Context compacted',
      },
    ]);
  });

  it('drops an unknown tuple and leaves its turn whole', () => {
    for (const [namespace, type] of [
      ['codex-rollout', 'context-compacted-v2'],
      ['_x.ai', 'context-compacted'],
      ['_kiro.dev', 'compaction/status'],
      ['grok', 'conversation-rewound'],
    ]) {
      const messages = projectRuntimeEventsToMessages([
        ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
        ev('e1', {
          method: 'content.text-delta',
          turnId: 't1',
          delta: 'before. ',
        }),
        ev('e2', {
          method: 'extension.notification',
          turnId: 't1',
          namespace,
          type,
          payload: { message: 'Context compacted' },
        }),
        ev('e3', {
          method: 'content.text-delta',
          turnId: 't1',
          delta: 'after.',
        }),
        ev('e4', { method: 'turn.completed', turnId: 't1' }),
        ev('e5', {
          method: 'extension.notification',
          namespace,
          type,
          payload: {},
        }),
      ]);
      expect(
        messages.map((message) => message.role),
        `${namespace}/${type}`,
      ).toEqual(['user', 'assistant']);
    }
  });

  it('matches only the exact listed tuples', () => {
    expect(
      EXTENSION_TRANSCRIPT_MARKERS.map(({ namespace, type, marker }) => [
        namespace,
        type,
        marker,
      ]),
    ).toEqual([
      ['codex-rollout', 'context-compacted', 'context-compacted'],
      ['grok-session', 'context-compacted', 'context-compacted'],
      ['grok-session', 'conversation-rewound', 'conversation-rewound'],
      ['station-workload', 'command-oom-killed', 'workload-command-oom-killed'],
      ['kiro-acp', 'context-compacted', 'context-compacted'],
      [
        'claude-transcript',
        'background-task-finished',
        'background-task-finished',
      ],
      ['claude-transcript', 'background-task-failed', 'background-task-failed'],
      [
        'claude-transcript',
        'background-task-stopped',
        'background-task-stopped',
      ],
      ['claude-transcript', 'background-task-update', 'background-task-update'],
    ]);
    expect(
      extensionTranscriptMarker('codex-rollout', 'Context-Compacted'),
    ).toBeUndefined();
    expect(
      extensionTranscriptMarker('codex-rollout ', 'context-compacted'),
    ).toBeUndefined();
  });
});

describe('model.rerouted transcript marker', () => {
  const reroute = (eventId: string, extra: Record<string, unknown> = {}) =>
    ev(eventId, {
      method: 'model.rerouted',
      provider: 'acp',
      createdAt: '2026-10-05T00:00:05.000Z',
      fromModel: 'claude-opus-4.6',
      toModel: 'claude-sonnet-4.6',
      trigger: 'refusal',
      scope: 'turn',
      ...extra,
    });

  it('keeps an unknown selector whole when there is no fallback', () => {
    const id = `local-${'x'.repeat(80)}`;
    const messages = projectRuntimeEventsToMessages(
      [
        reroute('e1', {
          fromModel: id,
          toModel: undefined,
          trigger: 'availability',
        }),
      ],
      { stableIds: true },
    );
    expect(shape(messages)[0]?.text).toContain(`Model ${id} could not be used`);
  });

  it('a reroute during a turn follows that turn as one quiet line', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('e0', { method: 'turn.started', turnId: 't1', prompt: 'question' }),
        reroute('e1', { turnId: 't1' }),
        ev('e2', { method: 'content.text-delta', turnId: 't1', delta: 'ok' }),
        ev('e3', { method: 'turn.completed', turnId: 't1' }),
      ],
      { stableIds: true },
    );
    expect(shape(messages).slice(-2)).toEqual([
      expect.objectContaining({ role: 'assistant', answerEligible: true }),
      {
        id: 'e1:transcript-marker',
        role: 'system',
        text: 'transcript-marker:Model switched from Claude Opus 4.6 to Claude Sonnet 4.6 after a refusal during this turn',
      },
    ]);
  });

  it('a session-scope reroute says it holds for the session; a subagent one names the subagent', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        reroute('e1', { scope: 'session', trigger: 'availability' }),
        reroute('e2', { childWorkId: 'sub-1', scope: 'session' }),
        reroute('e3', { toModel: undefined, trigger: 'availability' }),
      ],
      { stableIds: true },
    );
    expect(shape(messages).map((row) => row.text)).toEqual([
      'transcript-marker:Model switched from Claude Opus 4.6 to Claude Sonnet 4.6 (unavailable) for the rest of this session',
      'transcript-marker:A subagent’s model switched from Claude Opus 4.6 to Claude Sonnet 4.6 after a refusal',
      'transcript-marker:Model Claude Opus 4.6 could not be used (unavailable); no fallback was available',
    ]);
  });
});

describe('model.rerouted marker part (chat-24)', () => {
  const partOf = (event: Record<string, unknown>) =>
    projectRuntimeEventsToMessages(
      [
        ev('r', {
          method: 'model.rerouted',
          fromModel: 'gpt-b',
          toModel: 'gpt-a',
          trigger: 'availability',
          ...event,
        }),
      ],
      { stableIds: true },
    )[0]?.parts[0];

  it('a session-scope reroute names its session, turn and scope', () => {
    expect(partOf({ scope: 'session', turnId: 't2' })?.modelReroute).toEqual({
      sessionId: 'external:codex:native-session',
      turnId: 't2',
      scope: 'session',
    });
  });

  it('a turn-scope reroute naming no turn still names its session', () => {
    expect(partOf({ scope: 'turn' })?.modelReroute).toEqual({
      sessionId: 'external:codex:native-session',
      scope: 'turn',
    });
  });

  it('a subagent’s reroute carries no stamp: it says nothing about this chat’s turns', () => {
    const part = partOf({ scope: 'session', childWorkId: 'sub-1' });
    expect(part?.text).toContain('A subagent’s model');
    expect(part).not.toHaveProperty('modelReroute');
  });
});

describe('in-place engine rewind marker', () => {
  const turn = (n: number) => [
    ev(`s${n}`, {
      method: 'turn.started',
      turnId: `t${n}`,
      prompt: `question ${n}`,
    }),
    ev(`d${n}`, {
      method: 'content.text-delta',
      turnId: `t${n}`,
      delta: `answer ${n}`,
    }),
    ev(`c${n}`, { method: 'turn.completed', turnId: `t${n}` }),
  ];
  /** The exact shape `AcpAdapter.rewindSession` publishes. */
  const rewound = (details: Record<string, unknown>) =>
    ev('w', {
      method: 'runtime.warning',
      severity: 'warning',
      code: 'acp.session-rewound',
      message: 'Kiro rewound this conversation; 2 turns are hidden from it.',
      details,
    });

  it('keeps every turn, marks the hidden ones rewound, and draws one marker where it happened', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ...turn(1),
        ...turn(2),
        ...turn(3),
        rewound({
          beforeTurnId: 't2',
          hiddenTurnIds: ['t2', 't3'],
          affectedFileCount: 2,
        }),
      ],
      { stableIds: true },
    );
    expect(
      messages.map((message) => [
        message.role,
        message.metadata?.turnId,
        message.metadata?.rewound === true,
      ]),
    ).toEqual([
      ['user', 't1', false],
      ['assistant', 't1', false],
      ['user', 't2', true],
      ['assistant', 't2', true],
      ['user', 't3', true],
      ['assistant', 't3', true],
      ['system', undefined, false],
    ]);
    expect(messages.at(-1)?.parts).toEqual([
      {
        type: 'transcript-marker',
        text: 'Rewound: the engine no longer sees 2 turns; the engine restored 2 files',
      },
    ]);
  });

  it('marks only the hidden turns of the session that reported them', () => {
    const otherSession = {
      ...rewound({ beforeTurnId: 't1', hiddenTurnIds: ['t1'] }),
      threadId: 'another-session',
    } as CanonicalRuntimeEvent;
    const messages = projectRuntimeEventsToMessages([...turn(1), otherSession]);
    expect(messages.some((message) => message.metadata?.rewound)).toBe(false);
  });

  it('a warning with another code, or no hidden-turn list, draws nothing', () => {
    const messages = projectRuntimeEventsToMessages([
      ...turn(1),
      ev('x', {
        method: 'runtime.warning',
        severity: 'warning',
        code: 'something-else',
        message: 'unrelated',
        details: { hiddenTurnIds: ['t1'] },
      }),
      rewound({ beforeTurnId: 't1' }),
    ]);
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(messages.some((message) => message.metadata?.rewound)).toBe(false);
  });
});

describe('late engine rewind marker', () => {
  it('is drawn as its own marker row from the stored event, and marks no turn', () => {
    const messages = projectRuntimeEventsToMessages(
      [
        ev('s1', { method: 'turn.started', turnId: 't1', prompt: 'one' }),
        ev('d1', { method: 'content.text-delta', turnId: 't1', delta: 'a' }),
        ev('c1', { method: 'turn.completed', turnId: 't1' }),
        ev('w', {
          method: 'runtime.warning',
          severity: 'warning',
          code: 'acp.session-rewound-late',
          message:
            'Kiro applied an earlier rewind late, after a later turn started.',
          details: { beforeTurnId: 't1' },
        }),
      ],
      { stableIds: true },
    );
    expect(messages.at(-1)).toMatchObject({
      id: 'w:transcript-marker',
      role: 'system',
      parts: [
        {
          type: 'transcript-marker',
          text: 'Rewound late: the engine may no longer see turns from an earlier point on',
        },
      ],
    });
    expect(messages.some((message) => message.metadata?.rewound)).toBe(false);
  });
});
