/** @vitest-environment jsdom */

import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import { isInputRequestEvent } from '@kontourai/station-shared/input-request';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

const glyphRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../LiveStatusGlyph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../LiveStatusGlyph')>();
  return {
    ...actual,
    // Counts renders of the pill's body: the glyph re-renders whenever the
    // pill does, and never because of the clock.
    LiveStatusGlyph: (props: Parameters<typeof actual.LiveStatusGlyph>[0]) => {
      glyphRenders.count += 1;
      return actual.LiveStatusGlyph(props);
    },
  };
});

import { sessionSummary } from '../../../__tests__/helpers/session-summary';
import { attentionKindLabel } from '../../../utils/notificationLabels';
import { loadToolNameWords } from '../../../utils/tool-name-words';
import { shortWorkWord } from '../../../views/home/work-status';
import { sessionWorkStatus } from '../../../views/sessions/sessions-lane-model';
import { CHAT_STATUS_CELEBRATE_MS, ChatStatusPill } from '../ChatStatusPill';
import { type ChatStatusInput, deriveChatStatus } from '../chatStatus';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const base: ChatStatusInput = {
  approvalCount: 0,
  turnLive: false,
  waitingOnUser: false,
};
const openTurn = {
  conversationId: 'c',
  asOfSequence: 1,
  openTurn: { threadId: 't', turnId: 'u', startedAt: '2026-09-29T00:00:00Z' },
};

describe('deriveChatStatus — one status, by priority', () => {
  test('a stop says Stopping until the end is known, whatever else is open', () => {
    const working = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
    });
    for (const rest of [
      { turnLive: true },
      // The receipt is in, the turn's end isn't yet.
      { turnLive: false },
      { turnLive: true, approvalCount: 1 },
    ]) {
      const stopping = deriveChatStatus({
        ...base,
        activity: openTurn,
        ...rest,
        stopping: true,
      });
      expect(stopping?.label).toBe('Stopping…');
      // The same line, so it changes its word in place.
      expect(stopping?.glyph).toBe(working?.glyph);
      expect(stopping?.clockFrom).toBeUndefined();
    }
    expect(
      deriveChatStatus({
        ...base,
        stopping: true,
        stream: { kind: 'reconnecting' } as ChatStatusInput['stream'],
      })?.label,
    ).toBe('Reconnecting');
  });

  test('says Sending, then Starting once Station has the send, until the agent has the turn', () => {
    const sending = deriveChatStatus({
      ...base,
      turnLive: true,
      sendAwaitingTurnStart: true,
    });
    expect(sending?.label).toBe('Sending');
    expect(sending?.details).toEqual([]);
    expect(
      deriveChatStatus({
        ...base,
        turnLive: true,
        sendAwaitingTurnStart: true,
        agentsRefreshing: true,
      }),
    ).toMatchObject({
      label: 'Loading agents',
      details: [
        {
          text: "Station is still loading your agents. Sending when they're ready.",
        },
      ],
      action: 'details',
    });
    expect(
      deriveChatStatus({ ...base, turnLive: true, agentsRefreshing: true })
        ?.label,
    ).not.toBe('Loading agents');
    const received = deriveChatStatus({
      ...base,
      agentsRefreshing: true,
      turnLive: true,
      sendAwaitingTurnStart: true,
      stationHasSend: true,
      stationOutlivesApp: true,
    });
    // The bubble shows received; the pill never still says Sending.
    expect(received?.label).toBe('Starting');
    // Same kind, so the pill swaps the word and eases its width in place.
    expect(received?.kind).toBe(sending?.kind);
    expect(received?.details).toEqual([
      { text: 'Received. You can close the app.' },
    ]);
    // A Station that stops with this app (the desktop's own) says keep it
    // open; one not yet reported promises nothing either way.
    expect(
      deriveChatStatus({
        ...base,
        turnLive: true,
        sendAwaitingTurnStart: true,
        stationHasSend: true,
        stationOutlivesApp: false,
      })?.details,
    ).toEqual([{ text: 'Received. Keep the app open.' }]);
    expect(
      deriveChatStatus({
        ...base,
        turnLive: true,
        sendAwaitingTurnStart: true,
        stationHasSend: true,
        stationOutlivesApp: undefined,
      })?.details,
    ).toEqual([{ text: 'Received' }]);
    // Once the server shows the turn open, it is the turn's status.
    expect(
      deriveChatStatus({
        ...base,
        turnLive: true,
        sendAwaitingTurnStart: true,
        activity: openTurn,
      })?.label,
    ).toBe('Working');
  });
  test('does not report a cached active turn as Working when its observation failed', () => {
    const status = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
      turnStartedAt: Date.now() - 13 * 3600000,
      observationUnavailable: true,
    });
    expect(status?.label).toBe('Status unavailable');
    expect(status?.clockFrom).toBeUndefined();
    // The remedy is re-reading this conversation, not re-pairing the Station.
    expect(status?.action).toBe('resync');
  });
  test.each(['blocked', 'reconnecting', 'catching-up'] as const)(
    'failed reads defer to %s transport recovery',
    (kind) => {
      const status = deriveChatStatus({
        ...base,
        observationUnavailable: true,
        stream: { kind, blocked: kind === 'blocked', label: kind },
      });
      expect(status?.kind).toBe(kind);
      expect(status?.action).toBe(kind === 'blocked' ? 'repair' : 'details');
    },
  );
  test('the live pill names a reported retry and includes only reported counters', () => {
    const reported = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
      activityHint: {
        kind: 'retrying',
        attempt: 2,
        delayMs: 1500,
        detail: 'Rate limited',
      },
    });
    expect(reported?.label).toBe('Retrying');
    expect(reported?.details).toContainEqual({
      text: 'Retrying · attempt 2 · delay 1.5s · Rate limited',
    });
    const noCounters = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
      activityHint: { kind: 'retrying' },
    });
    expect(noCounters?.details).toContainEqual({ text: 'Retrying' });
    const waiting = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: {
        ...openTurn,
        progressSilence: {
          detectedAt: '2026-09-29T00:03:00Z',
          silentSinceEventAt: '2026-09-29T00:00:00Z',
          windowMs: 180000,
          provider: 'acp',
        },
      },
    });
    expect(waiting?.label).toBe('Quiet');
    expect(waiting?.details).toContainEqual({
      text: 'Quiet',
      since: Date.parse('2026-09-29T00:00:00Z'),
    });
  });

  test('the expanded silence detail reads like the row: "Quiet · 4m"', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-09-29T00:04:10Z'));
    const waiting = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: {
        ...openTurn,
        progressSilence: {
          detectedAt: '2026-09-29T00:03:00Z',
          silentSinceEventAt: '2026-09-29T00:00:00Z',
          windowMs: 180000,
          provider: 'acp',
        },
      },
    });
    render(<ChatStatusPill status={waiting} />);
    act(() => {
      screen.getAllByRole('button')[0].click();
    });
    const lines = Array.from(
      document.querySelectorAll('.chat-status-pill__details p'),
    ).map((line) => line.textContent);
    expect(lines).toContain('Quiet · 4m 10s');
    expect(lines.join('|')).not.toMatch(/quiet for/);
  });

  test('connection recovery outranks approvals and turn activity', () => {
    const reconnecting = {
      label: 'Reconnecting live updates…',
      blocked: false,
      kind: 'reconnecting' as const,
    };
    expect(
      deriveChatStatus({
        ...base,
        approvalCount: 2,
        stream: reconnecting,
        turnLive: true,
      })?.kind,
    ).toBe('reconnecting');
    expect(
      deriveChatStatus({ ...base, stream: reconnecting, turnLive: true })?.kind,
    ).toBe('reconnecting');
    expect(
      deriveChatStatus({ ...base, turnLive: true, activity: openTurn }),
    ).toMatchObject({
      kind: 'working',
      label: 'Working',
      clockFrom: Date.parse('2026-09-29T00:00:00Z'),
    });
    expect(deriveChatStatus(base)).toBeUndefined();
  });

  test('thinking is explicit when no tool is executing', () => {
    expect(
      deriveChatStatus({
        ...base,
        turnLive: true,
        activity: openTurn,
        activityHint: { kind: 'thinking' },
      })?.label,
    ).toBe('Thinking');
  });

  test('paused for the user without a request is "Needs you", not an approval', () => {
    expect(
      deriveChatStatus({ ...base, turnLive: true, waitingOnUser: true }),
    ).toMatchObject({ kind: 'waiting', label: 'Needs you' });
  });
});

describe('messages that wait for a model', () => {
  const modelHold = { waiting: 3, model: 'Opus 4.1', canChoose: true };

  test('come after what stops everything and after a running turn, before background work', () => {
    const kind = (input: Partial<ChatStatusInput>) =>
      deriveChatStatus({ ...base, modelHold, ...input })?.kind;
    expect(kind({})).toBe('held');
    expect(kind({ observationUnavailable: true })).toBe('blocked');
    expect(kind({ approvalCount: 1 })).toBe('approval');
    expect(kind({ inputCount: 1 })).toBe('answer');
    expect(kind({ turnLive: true })).toBe('working');
    expect(
      kind({ backgroundWork: { agent: 1, command: 0, monitor: 0, tool: 0 } }),
    ).toBe('held');
    expect(
      deriveChatStatus({ ...base, modelHold: { ...modelHold, waiting: 1 } })
        ?.label,
    ).toBe('1 message waiting');
  });

  test('say how many, why, and what one press does', () => {
    const onShowWaiting = vi.fn();
    render(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, modelHold })}
        onShowWaiting={onShowWaiting}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: '3 messages waiting. Opus 4.1 is no longer offered. Choose a model',
      }),
    );
    expect(onShowWaiting).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe(
      '3 messages waiting. Opus 4.1 is no longer offered.',
    );
  });

  test('a connection nobody answers at is named once, and a press opens the list', () => {
    const status = deriveChatStatus({
      ...base,
      modelHold: { waiting: 1, connection: 'Ollama', canChoose: false },
    });
    expect(status).toMatchObject({
      label: '1 message waiting for Ollama',
      details: [],
      action: 'show-waiting',
    });
    expect(status).not.toHaveProperty('reason');
  });

  test('somebody who cannot choose reads why, and is offered no choice', () => {
    const onShowWaiting = vi.fn();
    render(
      <ChatStatusPill
        status={deriveChatStatus({
          ...base,
          modelHold: { ...modelHold, canChoose: false },
        })}
        onShowWaiting={onShowWaiting}
      />,
    );
    expect(screen.queryByText('Choose a model')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', {
        name: '3 messages waiting. Opus 4.1 is no longer offered. Show the list',
      }),
    );
    expect(onShowWaiting).toHaveBeenCalledOnce();
  });

  test('one that was not sent comes first, and is said once however the numbers move', () => {
    const at = (notSent: number, waiting: number) =>
      deriveChatStatus({
        ...base,
        modelHold: { notSent, waiting, connection: 'Ollama', canChoose: false },
      });
    const { rerender } = render(
      <ChatStatusPill status={at(1, 3)} onShowWaiting={vi.fn()} />,
    );
    expect(screen.getByRole('button').textContent).toBe(
      '1 message wasn’t sent',
    );
    const spoken = screen.getByRole('status');
    expect(spoken.textContent).toBe('A message wasn’t sent');
    rerender(<ChatStatusPill status={at(2, 2)} onShowWaiting={vi.fn()} />);
    expect(screen.getByRole('button').textContent).toBe(
      '2 messages weren’t sent',
    );
    expect(spoken.textContent).toBe('A message wasn’t sent');
    rerender(<ChatStatusPill status={at(0, 4)} onShowWaiting={vi.fn()} />);
    expect(spoken.textContent).toBe('Messages are waiting for Ollama');
    rerender(<ChatStatusPill status={at(0, 3)} onShowWaiting={vi.fn()} />);
    expect(spoken.textContent).toBe('Messages are waiting for Ollama');
  });
});

describe('ChatStatusPill', () => {
  test('an unobservable conversation offers a visible Resync that re-reads it, not a re-pair', () => {
    const onRepair = vi.fn();
    const onResync = vi.fn();
    render(
      <ChatStatusPill
        status={deriveChatStatus({
          ...base,
          turnLive: true,
          activity: openTurn,
          observationUnavailable: true,
        })}
        onRepair={onRepair}
        onResync={onResync}
      />,
    );
    const pill = screen.getByRole('button', {
      name: 'Status unavailable — resync this conversation',
    });
    expect(pill.textContent).toContain('Resync');
    pill.click();
    expect(onResync).toHaveBeenCalledOnce();
    expect(onRepair).not.toHaveBeenCalled();
  });
  test('without a resync handler the unavailable pill is a plain status, not a dead button', () => {
    render(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, observationUnavailable: true })}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.body.textContent).not.toContain('Resync');
  });

  test('stopping with an open request never says Resumed', () => {
    const view = render(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, approvalCount: 1 })}
      />,
    );
    view.rerender(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, approvalCount: 1, stopping: true })}
      />,
    );
    expect(
      document.querySelector('.chat-status-pill__label')?.textContent,
    ).toBe('Stopping…');
    expect(screen.queryByText('Resumed')).toBeNull();
  });

  test('an approval that resolves settles as "Resumed" before the pill moves on', () => {
    vi.useFakeTimers();
    const approval = deriveChatStatus({ ...base, approvalCount: 1 });
    const working = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
    });
    const view = render(<ChatStatusPill status={approval} />);
    expect(
      document
        .querySelector('[data-chat-status-pill]')
        ?.getAttribute('data-chat-status-pill'),
    ).toBe('approval');
    view.rerender(<ChatStatusPill status={working} />);
    const label = () =>
      document.querySelector('.chat-status-pill__label')?.textContent;
    expect(label()).toBe('Resumed');
    act(() => {
      vi.advanceTimersByTime(CHAT_STATUS_CELEBRATE_MS + 10);
    });
    expect(label()).toBe('Working');
  });

  test('the settle ends on time even when the state changes again during it', () => {
    vi.useFakeTimers();
    const approval = deriveChatStatus({ ...base, approvalCount: 1 });
    const working = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
    });
    const label = () =>
      document.querySelector('.chat-status-pill__label')?.textContent;
    const view = render(<ChatStatusPill status={approval} />);
    // The approval resolves as the turn ends…
    view.rerender(<ChatStatusPill status={undefined} />);
    expect(label()).toBe('Resumed');
    act(() => {
      vi.advanceTimersByTime(300);
    });
    // …and a new turn starts while "Resumed" is still up.
    view.rerender(<ChatStatusPill status={working} />);
    act(() => {
      vi.advanceTimersByTime(CHAT_STATUS_CELEBRATE_MS);
    });
    expect(label()).toBe('Working');
  });

  test('the ticking clock re-renders only itself, never its host', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-09-29T00:04:10Z'));
    const working = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
    });
    render(<ChatStatusPill status={working} />);
    const clock = () =>
      document.querySelector('.chat-status-pill__clock')?.textContent;
    expect(clock()).toBe('4m 10s');
    const before = glyphRenders.count;
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(clock()).toBe('4m 13s');
    expect(glyphRenders.count).toBe(before);
  });

  test('announces the state once, never the clock', () => {
    const working = deriveChatStatus({
      ...base,
      turnLive: true,
      activity: openTurn,
    });
    render(<ChatStatusPill status={working} />);
    const live = screen.getByRole('status');
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('Working');
  });

  test('compact approvals announce the pending count and count changes', () => {
    const view = render(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, approvalCount: 3 })}
        onRevealApproval={() => {}}
      />,
    );
    expect(
      document.querySelector('.chat-status-pill__label')?.textContent,
    ).toBe('Needs approval');
    expect(screen.getByRole('status').textContent).toBe('Needs approval (3)');
    expect(
      screen.getByRole('button', { name: 'Needs approval (3) · Review' }),
    ).toBeTruthy();
    view.rerender(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, approvalCount: 4 })}
        onRevealApproval={() => {}}
      />,
    );
    expect(screen.getByRole('status').textContent).toBe('Needs approval (4)');
    expect(
      screen.getByRole('button', { name: 'Needs approval (4) · Review' }),
    ).toBeTruthy();
  });

  test('an approval reads as the app-wide pill does and offers Review, which reveals the card', () => {
    const reveal = vi.fn();
    render(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, approvalCount: 1 })}
        onRevealApproval={reveal}
      />,
    );
    const pill = screen.getByRole('button', {
      name: 'Needs approval · Review',
    });
    expect(pill.textContent).toBe('Needs approval·Review');
    expect(pill.textContent).not.toContain('Needs you');
    fireEvent.click(pill);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  test('an input request reads "Question", without Review', () => {
    render(
      <ChatStatusPill
        status={deriveChatStatus({ ...base, inputCount: 1 })}
        onRevealApproval={() => {}}
      />,
    );
    const pill = screen.getByRole('button', {
      name: 'Question — show the request',
    });
    expect(pill.textContent).toBe('Question');
  });

  test.each([
    { showRunningTool: false, label: 'Working' },
    { showRunningTool: true, label: 'Working' },
  ])(
    '$label announces status without announcing tool or clock changes',
    ({ showRunningTool, label }) => {
      const running = (name: string) =>
        deriveChatStatus({
          ...base,
          turnLive: true,
          showRunningTool,
          activity: {
            ...openTurn,
            runningTools: [
              { name, callId: name, startedAt: '2026-09-29T00:01:00Z' },
            ],
          },
        });
      const view = render(<ChatStatusPill status={running('bash')} />);
      const live = () => screen.getByRole('status').textContent;
      expect(live()).toBe(label);
      expect(
        document.querySelector('.chat-status-pill__label')?.textContent,
      ).toBe(showRunningTool ? `${label} · Bash` : label);
      view.rerender(
        <ChatStatusPill
          status={running(
            'npm run gate:for -- a/very/long/project/path/Dockerfile',
          )}
        />,
      );
      expect(live()).toBe(label);
      expect(
        document.querySelector('.chat-status-pill__label')?.textContent,
      ).toBe(
        showRunningTool
          ? `${label} · Npm run gate:for -- a/very/long/project/path/Dockerfile`
          : label,
      );
    },
  );

  test('a running engine built-in or other-server tool is named in words', async () => {
    // The phrase tables load after first paint.
    await loadToolNameWords();
    const pill = (name: string) => {
      const view = render(
        <ChatStatusPill
          status={deriveChatStatus({
            ...base,
            turnLive: true,
            showRunningTool: true,
            activity: {
              ...openTurn,
              runningTools: [
                { name, callId: name, startedAt: '2026-09-29T00:01:00Z' },
              ],
            },
          })}
        />,
      );
      const text = document.querySelector(
        '.chat-status-pill__label',
      )?.textContent;
      view.unmount();
      return text;
    };
    expect(pill('TodoWrite')).toBe('Working · Updating the plan');
    expect(pill('mcp__github__create_issue')).toBe('Working · Creating issue');
  });
});

test('a question an engine sent as an approval is called a question in the lists, in the open chat and in the bell', () => {
  const form = {
    schema: 'station.input-request/v1',
    source: 'harness:opencode',
    requester: 'OpenCode',
    message: 'The agent has questions for you',
    body: {
      kind: 'form',
      fields: [
        {
          name: 'Gate',
          title: 'Which gate?',
          kind: 'choice',
          required: true,
          options: [
            { value: 'a', label: 'North gate' },
            { value: 'b', label: 'South gate' },
          ],
        },
      ],
    },
  };
  const read = (payload: Record<string, unknown>) => {
    const kind = isInputRequestEvent({ requestType: 'approval', payload })
      ? ('input' as const)
      : ('approval' as const);
    return {
      row: sessionWorkStatus(
        sessionSummary({
          provider: 'acp',
          threadId: 'meeting',
          status: 'running',
          lifecycleState: 'review_pending',
          pendingReview: true,
          openRequestIds: ['one'],
          blockingOpenRequestIds: ['one'],
          openRequestKinds: { one: kind },
          eventCount: 2,
          createdAt: '2026-12-27T20:00:00Z',
          updatedAt: '2026-12-27T20:00:00Z',
        }),
        [],
        Date.parse('2026-12-27T20:01:00Z'),
      ),
      header: deriveChatStatus({
        ...base,
        approvalCount: kind === 'approval' ? 1 : 0,
        inputCount: kind === 'input' ? 1 : 0,
      })?.label,
    };
  };
  const question = read({ toolName: 'question', inputRequest: form });
  for (const item of [{ kind: 'orchestration' }, { kind: 'task' }] as const)
    expect(shortWorkWord(item, question.row)).toBe('Question');
  expect(question.header).toBe('Question');
  expect(attentionKindLabel({ kind: 'approval', asksQuestion: true })).toBe(
    'Question',
  );
  // Something to allow or deny is not one, whatever it is called.
  const tool = read({ toolName: 'Bash', toolInput: { command: 'ls' } });
  expect(tool.row.rung).toBe('approval');
  for (const item of [{ kind: 'orchestration' }, { kind: 'task' }] as const)
    expect(shortWorkWord(item, tool.row)).toBe('Needs approval');
  expect(tool.header).toBe('Needs approval');
  expect(attentionKindLabel({ kind: 'approval' })).toBe('Needs approval');
});

test.each([
  [{ inputCount: 1 }, 'Question'],
  [{ inputCount: 2, approvalCount: 1 }, 'Needs approval'],
  [
    {
      activity: {
        conversationId: 'c',
        asOfSequence: 2,
        runningChildWork: {
          count: 2,
          producers: [],
          oldestStartedAt: '2026-09-29T00:00:00Z',
        },
      },
    },
    '2 background tasks running',
  ],
  // The chat knows its children's kinds and its running tools: the pill
  // names them as the chat's background strip does.
  [
    {
      activity: {
        conversationId: 'c',
        asOfSequence: 2,
        runningChildWork: {
          count: 9,
          producers: [],
          oldestStartedAt: '2026-09-29T00:00:00Z',
        },
      },
      backgroundWork: { agent: 9, command: 0, monitor: 0, tool: 3 },
    },
    '9 agents and 3 tools running',
  ],
  [
    {
      activity: {
        conversationId: 'c',
        asOfSequence: 3,
        runningChildWork: {
          count: 0,
          producers: [],
          followUpPending: true as const,
        },
      },
    },
    'Waiting for background reply',
  ],
])(
  'renders idle-turn status from authoritative request/child facts: %s',
  (over, label) => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-09-29T00:03:12Z'));
    const status = deriveChatStatus({ ...base, ...over });
    expect(status?.label).toBe(label);
    render(<ChatStatusPill status={status} onRevealApproval={() => {}} />);
    expect(
      document.querySelector('.chat-status-pill__label')?.textContent,
    ).toBe(label);
    if (status?.clockFrom)
      expect(
        document.querySelector('.chat-status-pill__clock')?.textContent,
      ).toBe('3m 12s');
  },
);

describe('ChatStatusPill with running subagents', () => {
  const child = (overrides: Partial<ChildWorkItem>): ChildWorkItem => ({
    producer: 'engine-subagent',
    reporterThreadId: 't',
    childId: 'sub',
    status: 'running',
    title: 'Survey the repo',
    ...overrides,
  });
  const children = [
    child({
      childId: 'a',
      title: 'Map the stores',
      transcript: { kind: 'claude-subagent', sessionId: 's', agentId: 'a' },
      model: { id: 'claude-sonnet-4-5-20250929', source: 'subagent-reply' },
    }),
    child({
      childId: 'b',
      title: 'Read the handlers',
      transcript: { kind: 'claude-subagent', sessionId: 's', agentId: 'b' },
    }),
    child({
      childId: 'c',
      title: 'Check the CLI',
      transcript: { kind: 'codex-thread', threadId: 'c' },
    }),
  ];
  const working = () =>
    deriveChatStatus({ ...base, turnLive: true, activity: openTurn });

  test('with an Agents list to open, the pill opens it instead of its own popover', () => {
    const onOpenAgents = vi.fn();
    render(
      <ChatStatusPill
        status={working()}
        runningChildren={children}
        onOpenAgents={onOpenAgents}
      />,
    );
    const pill = screen.getByRole('button', {
      // Named by the words it shows, then where it goes.
      name: new RegExp(`^${working()?.label}\\s*— open Agents$`),
    });
    // It opens somewhere else: it is not a disclosure of its own.
    expect(pill.hasAttribute('aria-expanded')).toBe(false);
    act(() => pill.click());
    expect(onOpenAgents).toHaveBeenCalledOnce();
    expect(screen.queryByText('Conversation activity')).toBeNull();
    expect(
      screen.queryByRole('list', { name: 'Running subagents' }),
    ).toBeNull();
  });

  test('without one, the pill still opens its activity popover', () => {
    render(<ChatStatusPill status={working()} runningChildren={children} />);
    const pill = screen.getByRole('button', { name: working()?.label });
    expect(pill.getAttribute('aria-expanded')).toBe('false');
    act(() => pill.click());
    expect(pill.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Conversation activity')).toBeTruthy();
    const list = screen.getByRole('list', { name: 'Running subagents' });
    expect(list.querySelectorAll('li')).toHaveLength(3);
    // Each child names its engine, then its model in the composer's words.
    const identities = [...list.querySelectorAll('small')].map(
      (node) => node.textContent,
    );
    expect(identities).toEqual([
      'Claude Code · Claude Sonnet 4.5 20250929',
      'Claude Code',
      'Codex',
    ]);
    expect(list.textContent).not.toContain('claude-sonnet-4-5-20250929');
  });

  test('with no running subagents, onOpenAgents changes nothing', () => {
    const onOpenAgents = vi.fn();
    render(<ChatStatusPill status={working()} onOpenAgents={onOpenAgents} />);
    expect(screen.queryByRole('button', { name: /open Agents/ })).toBeNull();
    for (const button of screen.queryAllByRole('button'))
      act(() => button.click());
    expect(onOpenAgents).not.toHaveBeenCalled();
  });

  test('the pill shows one mark per engine beside the full count', () => {
    render(<ChatStatusPill status={working()} runningChildren={children} />);
    const marks = document.querySelector('.chat-status-pill__children');
    expect(marks?.lastElementChild?.textContent).toBe('3');
    // Two Claude children and one Codex child: two marks, not three.
    expect((marks?.childElementCount ?? 0) - 1).toBe(2);
  });
});
