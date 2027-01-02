/**
 * #2459: the Agents pane's child-work selectors. Every rule here is a rule
 * against inventing: provenance comes from facts on hand, a nesting edge only
 * from a reported one, a time only from a reported (or spawning tool card's)
 * one, and a control only from a wired matrix cell.
 */

import {
  type ChildWorkItem,
  childWorkKey,
  createEmptyChildWorkRegistry,
} from '@kontourai/station-contracts/child-work';
import { describe, expect, test, vi } from 'vitest';

// Two engines no shipped matrix has yet, so the wired rule can be exercised:
// one wired for a direct per-task stop, one whose stop only the model can
// invoke.
vi.mock(
  '@kontourai/station-contracts/engine-capability-matrix',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-contracts/engine-capability-matrix')
      >();
    const base = actual.ENGINE_CAPABILITY_MATRICES.codex;
    const wired = (invocation: 'client-request' | 'model-tool') => ({
      ...base,
      subagentControl: {
        state: 'wired' as const,
        stop: {
          state: 'available' as const,
          invocation,
          scope: 'per-task' as const,
          evidence: 'test',
        },
        resume: { state: 'unsupported' as const, reason: 'test' },
      },
    });
    return {
      ...actual,
      ENGINE_CAPABILITY_MATRICES: {
        ...actual.ENGINE_CAPABILITY_MATRICES,
        'wired-engine': wired('client-request'),
        'model-tool-engine': wired('model-tool'),
      },
    };
  },
);

import {
  type ChildWorkSelectorInput,
  type ChildWorkSessionSource,
  controlsFor,
  emptyStateFor,
  provenanceFor,
  selectChatChildWork,
  subagentNoticeFor,
  uniqueChatKey,
} from '../childWorkSelectors';

function delegate(
  threadId: string,
  overrides: Partial<ChildWorkItem> = {},
  session: Partial<ChildWorkSessionSource> = {},
): ChildWorkSessionSource {
  return {
    threadId,
    provider: 'claude',
    ...session,
    childWork: {
      asChild: {
        producer: 'station-delegate',
        reporterThreadId: threadId,
        childId: threadId,
        status: 'running',
        result: { handle: { kind: 'session', threadId } },
        controls: { stop: 'delegate-interrupt' },
        ...overrides,
      },
    },
  };
}

function engineItem(
  reporter: string,
  childId: string,
  overrides: Partial<ChildWorkItem> = {},
): ChildWorkItem {
  return {
    producer: 'engine-subagent',
    reporterThreadId: reporter,
    childId,
    status: 'running',
    ...overrides,
  };
}

function input(
  sessions: ChildWorkSessionSource[],
  engine: ChildWorkItem[] = [],
  extra: Partial<ChildWorkSelectorInput> = {},
): ChildWorkSelectorInput {
  const registry = createEmptyChildWorkRegistry();
  for (const item of engine)
    registry.items[
      JSON.stringify([item.producer, item.reporterThreadId, item.childId])
    ] = item;
  return {
    sessions,
    engine: registry,
    chatKeyFor: () => undefined,
    ...extra,
  };
}

describe('provenance', () => {
  test('a delegate whose parent is a known session names that conversation', () => {
    const facts = input([
      { threadId: 'parent-1', displayTitle: 'Fix the build' },
      delegate('d-1', { parent: { taskId: 'parent-1' } }),
    ]);
    expect(provenanceFor(facts.sessions[1].childWork!.asChild!, facts)).toEqual(
      {
        kind: 'conversation',
        threadId: 'parent-1',
        title: 'Fix the build',
      },
    );
  });

  test('a parent task Station has no session for is named as a task, not a conversation', () => {
    const facts = input([delegate('d-1', { parent: { taskId: 'task-77' } })]);
    expect(provenanceFor(facts.sessions[0].childWork!.asChild!, facts)).toEqual(
      { kind: 'task', taskId: 'task-77' },
    );
  });

  test('a root delegate started from the CLI says so; one with no reported origin has no parent', () => {
    const cli = input([
      delegate(
        'd-cli',
        {},
        { turnOrigin: { latest: { reported: { surface: 'cli' } } } },
      ),
    ]);
    expect(provenanceFor(cli.sessions[0].childWork!.asChild!, cli)).toEqual({
      kind: 'cli',
    });
    const bare = input([delegate('d-bare')]);
    expect(provenanceFor(bare.sessions[0].childWork!.asChild!, bare)).toEqual({
      kind: 'none',
    });
  });

  test('an engine subagent comes from its reporter, titled from the open chat when no row names it', () => {
    const facts = input([], [], {
      chatKeyFor: (id) => (id === 'exec-1' ? 'chat-1' : undefined),
      chatFacts: () => ({ title: 'Morning triage' }),
    });
    expect(provenanceFor(engineItem('exec-1', 'c-1'), facts)).toEqual({
      kind: 'conversation',
      threadId: 'exec-1',
      title: 'Morning triage',
    });
  });
});

describe('controls', () => {
  test('a running delegate offers its Station interrupt; a settled one offers nothing', () => {
    const item = delegate('d-1').childWork!.asChild!;
    expect(controlsFor(item, 'claude').stop).toBe('delegate-interrupt');
    expect(controlsFor({ ...item, status: 'completed' }, 'claude').stop).toBe(
      undefined,
    );
  });

  test('an engine subagent gets Stop only from a wired client-request per-task cell AND its own seam', () => {
    const withSeam = engineItem('r', 'c', {
      controls: { stop: 'provider-task-stop' },
    });
    expect(controlsFor(withSeam, 'wired-engine').stop).toBe(
      'provider-task-stop',
    );
    // #2457: Claude's cell is wired (stop-task capture), so its seam renders.
    expect(controlsFor(withSeam, 'claude').stop).toBe('provider-task-stop');
    // A model-tool stop is never a direct button.
    expect(controlsFor(withSeam, 'model-tool-engine').stop).toBe(undefined);
    // An unknown engine wires nothing.
    expect(controlsFor(withSeam, undefined).stop).toBe(undefined);
    expect(controlsFor(withSeam, 'nonesuch').stop).toBe(undefined);
    // A wired engine but a child with no stop seam of its own.
    expect(controlsFor(engineItem('r', 'c'), 'wired-engine').stop).toBe(
      undefined,
    );
  });

  test.each([
    ['claude', 'running', true, 'provider-task-stop', false],
    ['codex', 'running', true, undefined, true],
    ['codex', 'running', false, undefined, false],
    ['codex', 'completed', true, undefined, false],
    ['model-tool-engine', 'running', true, undefined, false],
    ['unrecognized', 'running', true, undefined, false],
  ] as const)(
    'distinguishes a linked stop on %s when %s with a stop capability of %s',
    (provider, status, canStop, stop, linked) => {
      const item = engineItem('here', 'child', {
        status,
        controls: canStop ? { stop: 'provider-task-stop' } : undefined,
      });
      const view = selectChatChildWork(
        input([{ threadId: 'here', provider }], [item]),
        'here',
      );
      const rows = [...view.running, ...view.finished];
      expect(rows).toHaveLength(1);
      expect(rows[0]!.stop).toBe(stop);
      expect(Boolean(rows[0]!.stopEndsParentTurn)).toBe(linked);
    },
  );

  test('a per-task stop that ends the parent turn is withheld', () => {
    expect(
      controlsFor(
        engineItem('r', 'c', { controls: { stop: 'provider-task-stop' } }),
        'codex',
      ).stop,
    ).toBeUndefined();
  });
});
describe('nesting and time', () => {
  test('an engine child follows the named parent even when it arrives first or another session uses that id', () => {
    const view = selectChatChildWork(
      input(
        [],
        [
          engineItem('here', 'nested', {
            parent: { taskId: 'worker' },
            depth: 2,
          }),
          engineItem('here', 'other'),
          engineItem('here', 'worker'),
          engineItem('elsewhere', 'worker'),
          engineItem('elsewhere', 'hidden', { parent: { taskId: 'worker' } }),
        ],
      ),
      'here',
    );
    expect(view.running.map((row) => [row.item.childId, row.level])).toEqual([
      ['other', 0],
      ['worker', 0],
      ['nested', 1],
    ]);
  });

  test('a delegate’s own subagents nest under it, indented by reported depth only', () => {
    const view = selectChatChildWork(
      input(
        [
          delegate('d-1', {
            parent: { taskId: 'here' },
            startedAt: '2026-09-24T00:00:00.000Z',
          }),
        ],
        [
          engineItem('d-1', 'top', { depth: 1 }),
          engineItem('d-1', 'inner', { depth: 2 }),
          engineItem('d-1', 'unknown-depth'),
          engineItem('here', 'loose', { depth: 3 }),
        ],
      ),
      'here',
    );
    const levels = Object.fromEntries(
      view.running.map((row) => [row.item.childId, row.level]),
    );
    expect(levels).toEqual({
      'd-1': 0,
      top: 1,
      inner: 2,
      // Absent depth is not "top level" and not a guess: no extra indent.
      'unknown-depth': 1,
      // A reporter that is no delegate here has no parent row to nest under.
      loose: 2,
    });
    // The delegate is followed by its nest.
    expect(view.running[0].item.childId).toBe('d-1');
  });

  test('a delegate of a delegate nests under it', () => {
    const view = selectChatChildWork(
      input([
        delegate('d-1', { parent: { taskId: 'here' } }),
        delegate('d-2', { parent: { taskId: 'd-1' } }),
      ]),
      'here',
    );
    expect(view.running.map((row) => [row.item.childId, row.level])).toEqual([
      ['d-1', 0],
      ['d-2', 1],
    ]);
  });

  test('attention comes first, then the most recently started work with its family, then undated work', () => {
    const start = (minute: number) =>
      new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString();
    const view = selectChatChildWork(
      input(
        [
          delegate('old', { parent: { taskId: 'here' }, startedAt: start(2) }),
          delegate('missing', { parent: { taskId: 'here' } }),
          delegate('new', { parent: { taskId: 'here' }, startedAt: start(4) }),
          delegate('ask', { parent: { taskId: 'here' }, startedAt: start(1) }),
        ],
        [engineItem('old', 'child', { startedAt: start(5) })],
        { attentionOf: (id) => (id === 'ask' ? 'Needs approval' : undefined) },
      ),
      'here',
    );
    expect(view.running.map((row) => row.item.childId)).toEqual([
      'ask',
      'old',
      'child',
      'new',
      'missing',
    ]);
  });

  test('finished families follow their latest end, using observation and start only for ordering', () => {
    const time = (minute: number) =>
      new Date(Date.UTC(2026, 9, 1, 0, minute)).toISOString();
    const finished = { status: 'completed' as const };
    const observed = engineItem('here', 'observed', {
      ...finished,
      startedAt: time(1),
    });
    const view = selectChatChildWork(
      input(
        [
          delegate('family', {
            ...finished,
            parent: { taskId: 'here' },
            endedAt: time(2),
          }),
        ],
        [
          engineItem('here', 'undated', finished),
          engineItem('here', 'start only', { ...finished, startedAt: time(3) }),
          observed,
          engineItem('here', 'ended', { ...finished, endedAt: time(5) }),
          engineItem('family', 'last child', {
            status: 'failed',
            endedAt: time(6),
          }),
        ],
        {
          settledObservedAt: { [childWorkKey(observed)]: Date.parse(time(4)) },
        },
      ),
      'here',
    );
    expect(view.finished.map((row) => [row.item.childId, row.level])).toEqual([
      ['family', 0],
      ['last child', 1],
      ['ended', 0],
      ['observed', 0],
      ['start only', 0],
      ['undated', 0],
    ]);
    expect(
      view.finished.slice(3).every((row) => row.endedAtMs === undefined),
    ).toBe(true);
  });

  test('elapsed has a start only when one was reported or the spawning tool card carries one', () => {
    const view = selectChatChildWork(
      input(
        [],
        [
          engineItem('r', 'reported', {
            startedAt: '2026-09-24T00:00:05.000Z',
          }),
          engineItem('r', 'from-tool', { parent: { toolCallId: 'toolu-1' } }),
          engineItem('r', 'nothing'),
        ],
        { toolCallStartedAt: (id) => (id === 'toolu-1' ? 1234 : undefined) },
      ),
      'r',
    );
    const starts = Object.fromEntries(
      view.running.map((row) => [row.item.childId, row.startedAtMs]),
    );
    expect(starts).toEqual({
      reported: Date.parse('2026-09-24T00:00:05.000Z'),
      'from-tool': 1234,
      nothing: undefined,
    });
  });
});

describe('chat membership', () => {
  test('a chat shows its own delegates and their sub-agents', () => {
    const facts = input(
      [
        delegate('d-mine', { parent: { taskId: 'exec-1' } }),
        delegate('d-theirs', { parent: { taskId: 'exec-9' } }),
      ],
      [
        engineItem('exec-1', 'own-sub'),
        engineItem('d-mine', 'delegate-sub'),
        engineItem('d-theirs', 'their-delegate-sub'),
        engineItem('exec-9', 'other-sub'),
      ],
      {
        chatKeyFor: (id) =>
          id === 'exec-1' ? 'chat-1' : id === 'exec-9' ? 'chat-9' : undefined,
        // The bind edge the background-tasks store recorded.
        delegateParentOf: (id) =>
          id === 'd-mine' ? 'exec-1' : id === 'd-theirs' ? 'exec-9' : undefined,
      },
    );
    const ids = selectChatChildWork(facts, 'chat-1').running.map(
      (row) => row.item.childId,
    );
    expect(ids.sort()).toEqual(['d-mine', 'delegate-sub', 'own-sub']);
  });
});

describe('what the chat says about subagents it cannot show', () => {
  test('a server refusal is shown in the server’s words, even when the matrix would say "does not report"', () => {
    const notice = subagentNoticeFor({
      provider: 'acp',
      observed: [
        {
          kind: 'not-reported',
          reason:
            'The engine reports subagents, but Station does not map them yet.',
        },
      ],
    });
    expect(notice).toEqual({
      label: 'Subagents are not shown for this engine',
      description:
        'The engine reports subagents, but Station does not map them yet.',
    });
  });

  test('a reporter the server says reports children is never called silent', () => {
    expect(
      subagentNoticeFor({
        provider: 'acp',
        observed: [{ kind: 'reported' }, { kind: 'not-reported', reason: 'x' }],
      }),
    ).toBe(undefined);
  });

  test('with no server word, the matrix speaks; an engine it declares is not silent', () => {
    // `station` has no subagents at all; ACP reports only on some
    // connections, so with nothing from the server it may not be silent.
    expect(
      subagentNoticeFor({ provider: 'station', observed: [] })?.label,
    ).toBe('This engine does not report subagents');
    expect(subagentNoticeFor({ provider: 'acp', observed: [] })).toEqual({
      label: 'Subagents are not shown for this engine',
      description:
        'Only some ACP engines report subagents, and this session has not reported since Station started.',
    });
    expect(
      subagentNoticeFor({ provider: 'acp', observed: [{ kind: 'reported' }] }),
    ).toBe(undefined);
    expect(subagentNoticeFor({ provider: 'claude', observed: [] })).toBe(
      undefined,
    );
  });

  test('the notice is the chat empty state; without one the empty says none are running', () => {
    const notice = { label: 'Subagents are not shown for this engine' };
    expect(emptyStateFor({ hasChat: true, subagentNotice: notice })).toBe(
      notice,
    );
    expect(emptyStateFor({ hasChat: true }).label).toBe('No agents yet');
  });
});

describe('which open chat a session thread names', () => {
  test('a unique match resolves; an ambiguous one declines instead of taking the first', () => {
    const chats = {
      'chat-a': { currentSessionId: 'exec-a', conversationId: 'conv-shared' },
      'chat-b': { currentSessionId: 'exec-b', conversationId: 'conv-shared' },
      'chat-c': { conversationId: 'conv-c' },
    };
    expect(uniqueChatKey(chats, 'chat-a')).toBe('chat-a');
    expect(uniqueChatKey(chats, 'exec-b')).toBe('chat-b');
    expect(uniqueChatKey(chats, 'conv-c')).toBe('chat-c');
    expect(uniqueChatKey(chats, 'conv-shared')).toBe(undefined);
    expect(uniqueChatKey(chats, 'nobody')).toBe(undefined);
  });
});

describe('agent families in the open chat', () => {
  test('only verified descendants belong, across sessions, without ordinary jobs or native stops that end the parent', () => {
    const source = input(
      [
        { threadId: 'exec', conversationId: 'chat' },
        delegate('first', { parent: { taskId: 'exec' } }),
        delegate('second', { parent: { taskId: 'first' } }),
        delegate('unrelated', { parent: { taskId: 'other' } }),
        delegate('cycle-a', { parent: { taskId: 'cycle-b' } }),
        delegate('cycle-b', { parent: { taskId: 'cycle-a' } }),
        { threadId: 'chat', provider: 'codex' },
      ],
      [
        engineItem('second', 'grandchild'),
        engineItem('unrelated', 'wrong-chat'),
        engineItem('cycle-b', 'no-root'),
        engineItem('chat', 'read-only', {
          controls: { stop: 'provider-task-stop' },
        }),
        engineItem('chat', 'poll', { workKind: 'monitor' }),
        engineItem('exec', 'shell', { workKind: 'command' }),
      ],
      { chatKeyFor: (id) => (id === 'chat' ? id : undefined) },
    );
    const view = selectChatChildWork(source, 'chat');
    expect(view.running.map((row) => [row.item.childId, row.level])).toEqual([
      ['first', 0],
      ['second', 1],
      ['grandchild', 2],
      ['read-only', 0],
    ]);
    expect(
      view.running.find((row) => row.item.childId === 'read-only')?.stop,
    ).toBeUndefined();
    expect(view.running.find((row) => row.item.childId === 'first')?.stop).toBe(
      'delegate-interrupt',
    );
    expect(
      selectChatChildWork(source, 'first').running.map(
        (row) => row.item.childId,
      ),
    ).toEqual(['second', 'grandchild']);
  });
  test.each([
    '',
    '  ',
    'environment-peer',
    'https://station.invalid/api',
    'ssh://someone@host',
    'Studio',
  ])(
    'a peer dispatch ignores a stale stop and filters the name %j',
    (environmentName) => {
      const id = 'peer-delegation:abc';
      const view = selectChatChildWork(
        input(
          [
            delegate(
              id,
              { parent: { taskId: 'chat' }, controls: undefined },
              {
                provider: 'station-agent',
                delegation: {
                  environmentKind: 'peer',
                  environmentName,
                  environmentId: 'environment-peer',
                },
              },
            ),
          ],
          [],
          {
            entries: [
              {
                id,
                delegateThreadId: id,
                chatThreadId: 'chat',
                title: 'Peer review',
                kind: 'agent',
                source: 'delegate-session',
                state: 'running',
                stop: { kind: 'delegate-interrupt' },
              },
            ],
          },
        ),
        'chat',
      );
      expect(view.running).toHaveLength(1);
      const receipt = view.running[0]!;
      expect(receipt.peerReceipt).toBe(true);
      expect(receipt.stop).toBeUndefined();
      expect(receipt.provider).toBeUndefined();
      expect(receipt.remote).toEqual(
        environmentName === 'Studio'
          ? { kind: 'peer', name: 'Studio' }
          : { kind: 'peer' },
      );
    },
  );
  test('a native child uses its own reporter rather than the root chat’s destination', () => {
    const view = selectChatChildWork(
      input(
        [
          {
            threadId: 'chat',
            delegation: { environmentKind: 'ssh', environmentName: 'Root' },
          },
          delegate(
            'worker',
            { parent: { taskId: 'chat' } },
            {
              delegation: {
                environmentKind: 'ssh',
                environmentName: '  Builder  ',
              },
            },
          ),
          delegate(
            'local',
            { parent: { taskId: 'chat' } },
            {
              delegation: {
                environmentKind: 'current',
                environmentName: 'Wrong',
              },
            },
          ),
        ],
        [engineItem('worker', 'inspect'), engineItem('local', 'test')],
      ),
      'chat',
    );
    const byId = (id: string) =>
      view.running.find((row) => row.item.childId === id)!;
    expect(byId('worker').stop).toBe('delegate-interrupt');
    expect(byId('inspect').remote).toEqual({ kind: 'ssh', name: 'Builder' });
    expect(byId('test').remote).toBeUndefined();
  });
  test('one reported native child can share its id across chats', () => {
    const inputRows = input(
      [],
      [
        engineItem('chat', 'child', { title: 'Mine' }),
        engineItem('other', 'child', { title: 'Not mine' }),
      ],
    );
    expect(
      selectChatChildWork(inputRows, 'chat').running.map((row) => row.title),
    ).toEqual(['Mine']);
  });
});
