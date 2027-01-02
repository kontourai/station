// @vitest-environment jsdom

/**
 * #2459: one child-work row. What it must never do is invent: a time, a
 * count or an outcome nobody reported, or a button wired to nothing.
 */

import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionEventWindow } from '@kontourai/station-contracts/orchestration';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../../app-shell/chat-workspace-preview';
import { conversationConnection } from '../../../components/conversation/__tests__/fixtures';
import { InfoGlyph } from '../../../components/icons/Glyph';
import type { StationConnection } from '../../../connections/station-connection';
import type { ChildWorkRowModel } from '../childWorkSelectors';

const useOrchestrationSessionQuery = vi.fn();
const useOrchestrationSessionActivityQuery = vi.fn();
const interruptMutate = vi.fn();
const stopMutate = vi.fn();
// #2486 review: a configurable mock so a test can drive the mutation's own
// `.data` (a real `ProviderTaskStopResult`, e.g. `no-active-task`) — every
// other test relies on the plain default shape set in `beforeEach`.
const useStopProviderTaskMutation = vi.fn();
// #3163: the transcript query, driven with the contract's page shape.
const useChildWorkTranscriptQuery = vi.fn();
const fetchNextPage = vi.fn();
const { FakeStationHttpError } = vi.hoisted(() => ({
  FakeStationHttpError: class extends Error {
    constructor(readonly status: number) {
      super(`HTTP ${status}`);
    }
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useOrchestrationSessionActivityQuery: (...args: unknown[]) =>
    useOrchestrationSessionActivityQuery(...args),
  useOrchestrationSessionQuery: (...args: unknown[]) =>
    useOrchestrationSessionQuery(...args),
  useInterruptDelegatedTaskMutation: () => ({
    mutate: interruptMutate,
    mutateAsync: interruptMutate,
    isPending: false,
    isSuccess: false,
    isError: false,
  }),
  useStopProviderTaskMutation: (...args: unknown[]) =>
    useStopProviderTaskMutation(...args),
  useChildWorkTranscriptQuery: (...args: unknown[]) =>
    useChildWorkTranscriptQuery(...args),
  StationHttpError: FakeStationHttpError,
}));

import { ChildWorkRow } from '../ChildWorkRow';

function row(
  item: Partial<ChildWorkItem> = {},
  model: Partial<ChildWorkRowModel> = {},
): ChildWorkRowModel {
  return {
    key: 'k',
    title: 'Survey the repo',
    provenance: { kind: 'none' },
    level: 0,
    ...model,
    item: {
      producer: 'engine-subagent',
      reporterThreadId: 'exec-1',
      childId: 'task-1',
      status: 'running',
      ...item,
    },
  };
}

const onOpenSession = vi.fn();

function mount(
  model: ChildWorkRowModel,
  now = 100_000,
  station?: StationConnection,
) {
  return render(
    <ul>
      <ChildWorkRow
        row={model}
        now={now}
        showProvenance={false}
        onOpenSession={onOpenSession}
        station={station}
      />
    </ul>,
  );
}

/** The row's right-hand column: its status words, then any elapsed time. */
const statusColumn = (container: HTMLElement) =>
  container.querySelector('.child-work-row__status');
/** The details panel a row that cannot open expands onto. */
const details = (container: ParentNode) =>
  container.querySelector<HTMLElement>('.child-work-row__detail');

beforeEach(() => {
  useOrchestrationSessionQuery.mockReturnValue({ data: undefined });
  useOrchestrationSessionActivityQuery
    .mockReset()
    .mockReturnValue({ data: undefined });
  useStopProviderTaskMutation.mockReturnValue({
    mutate: stopMutate,
    mutateAsync: stopMutate,
    isPending: false,
    isSuccess: false,
    isError: false,
    data: undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('a finished delegate whose latest reply was cut off reads Cut off, not Run finished', () => {
  const delegate = {
    producer: 'station-delegate' as const,
    status: 'completed' as const,
  };
  const cutOff = mount(row({ ...delegate, cutOff: true }));
  expect(statusColumn(cutOff.container)?.textContent).toBe('Cut off');
  expect(statusColumn(cutOff.container)?.getAttribute('data-status')).toBe(
    'cut-off',
  );
  // The neutral mark itself beside the word, not any icon.
  expect(statusColumn(cutOff.container)?.querySelector('svg')?.outerHTML).toBe(
    renderToStaticMarkup(<InfoGlyph />),
  );
  cleanup();
  const whole = mount(row(delegate));
  expect(statusColumn(whole.container)?.textContent).toBe('Run finished');
  expect(statusColumn(whole.container)?.querySelector('svg')).toBeNull();
});

test('an unreported start and unreported usage render absent, not as zero', () => {
  const { container } = mount(row());
  const meta = container.querySelector('.child-work-row__meta')?.textContent;
  // The model's absence is said once, after the kind. No usage clause.
  expect(meta).toBe('Subagent · Model not reported');
  // The status column carries the status alone: no start, so no elapsed.
  expect(statusColumn(container)?.textContent).toBe('Working');
  expect(statusColumn(container)?.querySelector('small')).toBeNull();
  expect(container.textContent).not.toMatch(/0 tokens|0s|tool use/);
});

test('a failed provider Stop is translated once by the shared control', async () => {
  const stop = vi
    .fn()
    .mockRejectedValue(new Error('private_stop_machine_failure'));
  useStopProviderTaskMutation.mockReturnValue({
    mutateAsync: stop,
    isPending: false,
    isSuccess: false,
    isError: true,
  });
  mount(row({}, { stop: 'provider-task-stop' }));
  fireEvent.click(screen.getByRole('button', { name: 'Stop Survey the repo' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Try again in a moment.');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(document.body.textContent).not.toContain(
    'private_stop_machine_failure',
  );
  expect(stop).toHaveBeenCalledWith({ threadId: 'exec-1', taskId: 'task-1' });
});

test('reported values print — including a reported zero', () => {
  const { container } = mount(
    row(
      {
        kindLabel: 'Explore',
        usage: { totalTokens: 0, toolUses: 1, durationMs: 61_000 },
      },
      { startedAtMs: 40_000 },
    ),
    100_000,
  );
  expect(container.querySelector('.child-work-row__meta')?.textContent).toBe(
    'Explore · Model not reported',
  );
  // The elapsed time is the status column's, measured from the reported start.
  expect(statusColumn(container)?.textContent).toBe('Working1m 0s');
  expect(statusColumn(container)?.querySelector('small')?.textContent).toBe(
    '1m 0s',
  );
  // A running row shows its activity, not its usage; the usage is a detail.
  expect(screen.queryByText('0 tokens · 1 tool use · ran 1m 1s')).toBeNull();
  const main = screen.getByRole('button', { name: /Survey the repo/ });
  expect(main.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(main);
  expect(main.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByText('0 tokens · 1 tool use · ran 1m 1s')).toBeTruthy();
});

test('a settled child with no reported end shows no elapsed', () => {
  const { container } = mount(
    row({ status: 'completed' }, { startedAtMs: 40_000 }),
  );
  expect(container.querySelector('.child-work-row__meta')?.textContent).toBe(
    'Subagent · Model not reported',
  );
  expect(statusColumn(container)?.textContent).toBe('Run finished');
  expect(statusColumn(container)?.querySelector('small')).toBeNull();
  // Nothing reported to preview: no invented summary line.
  expect(
    container.querySelector('.child-work-row__summary-preview'),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  expect(screen.getByText('No returned result was reported.')).toBeTruthy();
});

test('a settled child with a reported end shows the time it ran', () => {
  const { container } = mount(
    row({ status: 'completed' }, { startedAtMs: 40_000, endedAtMs: 70_000 }),
    999_000,
  );
  expect(statusColumn(container)?.querySelector('small')?.textContent).toBe(
    '30s',
  );
});

test('a settled child previews its reported usage when it reported no summary', () => {
  const { container } = mount(
    row({ status: 'completed', usage: { toolUses: 3 } }),
  );
  expect(
    container.querySelector('.child-work-row__summary-preview')?.textContent,
  ).toBe('3 tool uses');
});

test('unresolved and unconfirmed-stop terminals never read as Completed or Stopped', () => {
  mount(row({ status: 'unresolved' }));
  expect(screen.getByText('No result')).toBeTruthy();
  expect(screen.queryByText('Run finished')).toBeNull();
  cleanup();
  mount(row({ status: 'stopped-unconfirmed' }));
  expect(screen.getByText('Stop requested — not confirmed')).toBeTruthy();
  expect(screen.queryByText('Stopped')).toBeNull();
  expect(screen.queryByText('Run finished')).toBeNull();
});

test('a transcript-file handle gets no button; a session handle opens that session', () => {
  mount(
    row({
      status: 'completed',
      result: {
        summary: 'Found it',
        handle: { kind: 'transcript-file', path: '/tmp/out.jsonl' },
      },
    }),
  );
  expect(screen.queryByRole('button', { name: /open/i })).toBeNull();
  // It expands onto its details instead: a file handle opens nothing.
  const main = screen.getByRole('button', { expanded: false });
  fireEvent.click(main);
  expect(main.getAttribute('aria-expanded')).toBe('true');
  expect(onOpenSession).not.toHaveBeenCalled();
  cleanup();
  mount(
    row({
      producer: 'station-delegate',
      reporterThreadId: 'd-1',
      childId: 'd-1',
      result: { handle: { kind: 'session', threadId: 'd-1' } },
    }),
  );
  // The whole row opens the session; it is not also a disclosure.
  const open = screen.getByRole('button', { name: /^Open Survey the repo/ });
  expect(open.hasAttribute('aria-expanded')).toBe(false);
  expect(screen.queryByRole('button', { name: 'Open chat' })).toBeNull();
  fireEvent.click(open);
  expect(onOpenSession).toHaveBeenCalledWith('d-1');
});

test('only a running task on a paired Station needs a view-only label', () => {
  const peer = {
    peerReceipt: true,
    remote: { kind: 'peer', name: 'Studio' },
  } as const;
  const delegate = {
    producer: 'station-delegate',
    childId: 'peer-delegation:1',
  } as const;
  const active = mount(row(delegate, peer));
  const open = screen.getByRole('button', { name: /Open Survey the repo/ });
  expect(within(open).getByText('Studio')).toBeTruthy();
  expect(within(open).getByText('View only')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull();
  fireEvent.click(open);
  expect(onOpenSession).toHaveBeenCalledWith(delegate.childId);
  active.unmount();
  mount(row({ ...delegate, status: 'completed' }, peer));
  expect(screen.getByText('Studio')).toBeTruthy();
  expect(screen.queryByText('View only')).toBeNull();
});

test.each([false, true])(
  'the Work inspector shows the destination and only reads host activity with Chat workspace %s',
  (enabled) => {
    const work = (
      model: Partial<ChildWorkRowModel>,
      station?: StationConnection,
    ) => (
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled }}
      >
        <ul>
          <ChildWorkRow
            surface="inspector"
            stationName="Parent computer"
            station={station}
            row={row(
              { producer: 'station-delegate', childId: 'shared-id' },
              model,
            )}
            now={100_000}
            showProvenance={false}
            onOpenSession={onOpenSession}
          />
        </ul>
      </ChatWorkspacePreviewContext.Provider>
    );
    const view = render(
      work({ peerReceipt: true, remote: { kind: 'peer', name: 'Studio' } }),
    );
    expect(screen.getByText('Studio')).toBeTruthy();
    expect(screen.getByText('View only')).toBeTruthy();
    expect(screen.queryByText('Parent computer')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Stop / })).toBeNull();
    view.rerender(work({ peerReceipt: true }));
    expect(screen.getByText('Paired Station')).toBeTruthy();
    for (const station of [
      conversationConnection('relay'),
      { ...conversationConnection('host'), isCurrent: () => false },
    ]) {
      view.rerender(work({ stop: 'delegate-interrupt' }, station));
      expect(
        screen.getByRole('button', { name: /Survey the repo/ }),
      ).toHaveProperty('disabled', true);
      const stop = screen.getByRole('button', {
        name: /^Open on .+ to stop this work$/,
      });
      expect(stop).toHaveProperty('disabled', true);
    }
    expect(useOrchestrationSessionActivityQuery).not.toHaveBeenCalled();
    view.rerender(
      work({
        remote: { kind: 'ssh', name: 'Build server' },
        stop: 'delegate-interrupt',
      }),
    );
    expect(screen.getByText('Build server')).toBeTruthy();
    expect(screen.queryByText('Parent computer')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Stop Survey the repo' }),
    ).toHaveProperty('disabled', false);
    expect(useOrchestrationSessionActivityQuery.mock.calls[0]?.[0]).toBe(
      'shared-id',
    );
  },
);

test('a collapsed delegate polls one bounded turn, shows its own tool, and clears it on a new turn', async () => {
  vi.useFakeTimers();
  const sdk = await vi.importActual<typeof import('@kontourai/station-sdk')>(
    '@kontourai/station-sdk',
  );
  useOrchestrationSessionActivityQuery.mockImplementation(
    (threadId, _apiBase, config) =>
      sdk.useOrchestrationSessionActivityQuery(
        threadId,
        'http://station.test',
        config,
      ),
  );
  const base = {
    provider: 'codex' as const,
    createdAt: '2026-10-20T00:00:00.000Z',
    turnId: 'turn-old',
    threadId: 'delegate-live',
  };
  const events: CanonicalRuntimeEvent[] = [
    {
      ...base,
      eventId: 'start',
      method: 'turn.started',
      prompt: 'Check the source',
    },
    {
      ...base,
      eventId: 'old-tool',
      method: 'tool.started',
      toolName: 'OldTool',
      itemId: 'old-tool',
      toolCallId: 'old-tool',
      arguments: {},
    },
    {
      ...base,
      turnId: 'turn-new',
      eventId: 'next',
      method: 'turn.started',
      prompt: 'Continue',
    },
    {
      ...base,
      turnId: 'turn-new',
      eventId: 'tool',
      method: 'tool.started',
      toolName: 'Read',
      itemId: 'tool-1',
      toolCallId: 'tool-1',
      arguments: {},
    },
    ...['exec-1', 'sibling'].map(
      (threadId): CanonicalRuntimeEvent => ({
        ...base,
        eventId: threadId,
        method: 'tool.started',
        threadId,
        toolName: `${threadId}-tool`,
        itemId: threadId,
        toolCallId: threadId,
        arguments: {},
      }),
    ),
  ];
  let latestTool: OrchestrationSessionEventWindow['latestTool'];
  const fetcher = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({
      success: true,
      data: {
        protocolVersion: 1,
        latestTool,
        session: {
          threadId: 'delegate-live',
          provider: 'codex',
          status: 'running',
          createdAt: base.createdAt,
          updatedAt: base.createdAt,
          controlMode: 'station-owned',
          isLoaded: true,
          isPersisted: true,
          eventCount: 10_000,
          answerability: { answerable: true },
        },
        events: events.map((event, sequence) => ({ sequence, event })),
        hasMore: true,
        nextCursor: 'older-history',
        watermark: events.length,
      } satisfies OrchestrationSessionEventWindow,
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const model = row({
    producer: 'station-delegate',
    childId: 'delegate-live',
    progress: 'Checking the source',
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ul>
        <ChildWorkRow
          row={model}
          now={100_000}
          showProvenance={false}
          onOpenSession={onOpenSession}
        />
      </ul>
    </QueryClientProvider>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(
    screen.getByText('Read', { selector: '.child-work-activity__name' }),
  ).toBeTruthy();
  expect(screen.queryByText('OldTool')).toBeNull();
  expect(screen.queryByText('exec-1-tool')).toBeNull();
  expect(screen.queryByText('sibling-tool')).toBeNull();
  expect(useOrchestrationSessionQuery).not.toHaveBeenCalled();

  events.push({
    ...base,
    turnId: 'turn-new',
    eventId: 'steer',
    method: 'turn.started',
    prompt: 'Continue the same work',
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_050);
  });
  expect(
    screen.getByText('Read', { selector: '.child-work-activity__name' }),
  ).toBeTruthy();

  events.push({
    ...base,
    turnId: undefined,
    eventId: 'untagged-old-tool',
    method: 'tool.started',
    toolName: 'UntaggedOldTool',
    itemId: 'untagged-old',
    toolCallId: 'untagged-old',
    arguments: {},
  });
  events.push({
    ...base,
    turnId: 'turn-next',
    eventId: 'reset',
    method: 'turn.started',
    prompt: 'Next task',
  });
  events.push({
    ...base,
    turnId: 'turn-new',
    eventId: 'late-old-turn-tool',
    method: 'tool.started',
    toolName: 'LateOldTool',
    itemId: 'late-old',
    toolCallId: 'late-old',
    arguments: {},
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_050);
  });
  expect(screen.queryByText('Read')).toBeNull();
  expect(screen.queryByText('LateOldTool')).toBeNull();
  expect(screen.queryByText('UntaggedOldTool')).toBeNull();

  latestTool = { turnId: 'turn-next', name: 'Write' };
  events.length = 0;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_050);
  });
  expect(
    screen.getByText('Write', { selector: '.child-work-activity__name' }),
  ).toBeTruthy();
  expect(screen.queryByText('Read')).toBeNull();

  latestTool = null;
  events.push({
    ...base,
    eventId: 'capped-older-tool',
    method: 'tool.started',
    toolName: 'OlderTool',
    itemId: 'older-tool',
    toolCallId: 'older-tool',
    arguments: {},
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_050);
  });
  expect(
    screen.queryByText('Write', { selector: '.child-work-activity__name' }),
  ).toBeNull();
  expect(screen.queryByText('OlderTool')).toBeNull();
  expect(screen.getByText('Checking the source')).toBeTruthy();
  expect(useOrchestrationSessionQuery).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(5);
  for (const [url] of fetcher.mock.calls) {
    expect(url).toBe(
      'http://station.test/api/orchestration/sessions/delegate-live/event-window?direction=newest&turnLimit=1',
    );
  }
  view.unmount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4_000);
  });
  expect(fetcher).toHaveBeenCalledTimes(5);
  client.clear();
});

test('Stop renders only from the row model, and reaches the matching seam', () => {
  mount(row({ controls: { stop: 'provider-task-stop' } }));
  // The item has a seam, but the model derived no control (no wired cell).
  expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull();
  cleanup();
  mount(
    row(
      { controls: { stop: 'provider-task-stop' } },
      { stop: 'provider-task-stop' },
    ),
  );
  // An engine child's stop ends its turn: no confirmation stands between.
  fireEvent.click(screen.getByRole('button', { name: 'Stop Survey the repo' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(stopMutate).toHaveBeenCalledWith({
    threadId: 'exec-1',
    taskId: 'task-1',
  });
  expect(interruptMutate).not.toHaveBeenCalled();
});

test('#2486: Stop says it also ends the parent turn only when the row model says so — never a copy hardcoded for every engine', () => {
  mount(
    row(
      { controls: { stop: 'provider-task-stop' } },
      { stop: 'provider-task-stop', stopEndsParentTurn: true },
    ),
  );
  const both = screen.getByRole('button', {
    name: 'Stop Survey the repo and the turn that started it',
  });
  expect(both.title).toBe('Stop Survey the repo and the turn that started it');
  cleanup();
  mount(
    row(
      { controls: { stop: 'provider-task-stop' } },
      { stop: 'provider-task-stop' },
    ),
  );
  expect(
    screen.queryByRole('button', { name: /and the turn that started it/ }),
  ).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Stop Survey the repo' }).title,
  ).toBe('Stop Survey the repo');
});

test('#2486 review: a no-active-task response resets the row instead of leaving it stuck on "Stopping…", with an honest note — engine-generic, not Codex-specific copy', () => {
  useStopProviderTaskMutation.mockReturnValue({
    mutate: stopMutate,
    mutateAsync: stopMutate,
    // A mutation that resolved successfully — react-query's own shape for
    // "the call finished, without error" — but the ENGINE-neutral
    // `ProviderTaskStopResult` it resolved to says there was nothing to
    // stop (the child's own turn/started had not arrived yet).
    isPending: false,
    isSuccess: true,
    isError: false,
    data: { outcome: 'no-active-task', taskId: 'task-1' },
  });
  mount(
    row(
      { controls: { stop: 'provider-task-stop' } },
      { stop: 'provider-task-stop' },
    ),
  );
  // Never stuck on the pending label for a call that already finished.
  expect(
    screen.queryByRole('button', {
      name: 'Stop requested — waiting for the engine',
    }),
  ).toBeNull();
  const stopButton = screen.getByRole('button', {
    name: 'Stop Survey the repo',
  }) as HTMLButtonElement;
  expect(stopButton.disabled).toBe(false);
  expect(stopButton.getAttribute('aria-busy')).toBeNull();
  expect(screen.getByText('Nothing to stop yet — try again.')).toBeTruthy();
  // A delegate's stop (a different mutation entirely) is unaffected — the
  // reset is scoped to `provider-task-stop`, never assumed for every kind.
  cleanup();
  mount(
    row(
      {
        producer: 'station-delegate',
        controls: { stop: 'delegate-interrupt' },
      },
      { stop: 'delegate-interrupt' },
    ),
  );
  expect(screen.queryByText('Nothing to stop yet — try again.')).toBeNull();
});

test('a truncated summary says so once the row is expanded', () => {
  // A subagent with no transcript cannot open, so it expands.
  const { container } = mount(
    row({
      status: 'completed',
      result: { summary: 'Long report', summaryTruncated: true },
    }),
  );
  // The collapsed row previews the summary.
  expect(
    container.querySelector('.child-work-row__summary-preview')?.textContent,
  ).toBe('Long report');
  expect(screen.queryByText(/Summary cut at/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Survey the repo/ }));
  const panel = details(container) as HTMLElement;
  expect(within(panel).getByText('Long report')).toBeTruthy();
  expect(
    within(panel).getByText(/Summary cut at 4,000 characters/),
  ).toBeTruthy();
});

test('a running delegate opens its own session before any result names it', () => {
  // No result handle yet: the delegate's session is its child id.
  const { container } = mount(
    row(
      {
        producer: 'station-delegate',
        reporterThreadId: 'd-1',
        childId: 'd-1',
        controls: { stop: 'delegate-interrupt' },
      },
      { stop: 'delegate-interrupt' },
    ),
  );
  const open = screen.getByRole('button', { name: /^Open Survey the repo/ });
  expect(open.hasAttribute('aria-expanded')).toBe(false);
  fireEvent.click(open);
  expect(onOpenSession).toHaveBeenCalledWith('d-1');
  expect(details(container)).toBeNull();
  // Its Stop stays beside the row.
  expect(
    screen.getByRole('button', { name: 'Stop Survey the repo' }),
  ).toBeTruthy();
});

test('a background command shows a terminal, never its engine’s mark', () => {
  const { container } = mount(
    row({ workKind: 'command', title: 'npm test' }, { provider: 'claude' }),
  );
  const glyph = container.querySelector('.child-work-row__glyph');
  expect(glyph?.querySelector('.child-work-identity')).toBeNull();
  expect(glyph?.querySelector('svg')).toBeTruthy();
  expect(container.textContent).toContain('Background command');
  cleanup();
  // The same engine's subagent keeps the engine's mark.
  const agent = mount(row({ workKind: 'agent' }, { provider: 'claude' }));
  expect(
    agent.container.querySelector(
      '.child-work-row__glyph .child-work-identity',
    ),
  ).toBeTruthy();
});

test('a delegate with its own session opens it, and reads no usage on the way', () => {
  // An openable row has no details panel: its session shows its own usage.
  const { container } = mount(
    row({
      producer: 'station-delegate',
      reporterThreadId: 'd-2',
      childId: 'd-2',
      status: 'completed',
      result: {
        summary: 'Done',
        handle: { kind: 'session', threadId: 'd-2' },
      },
    }),
  );
  expect(useOrchestrationSessionQuery).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: /^Open Survey the repo/ }),
  );
  expect(onOpenSession).toHaveBeenCalledWith('d-2');
  expect(details(container)).toBeNull();
  expect(useOrchestrationSessionQuery).not.toHaveBeenCalled();
});

test('a delegate’s Stop confirms before it interrupts the task', () => {
  mount(
    row(
      {
        producer: 'station-delegate',
        reporterThreadId: 'd-3',
        childId: 'd-3',
        controls: { stop: 'delegate-interrupt' },
      },
      { stop: 'delegate-interrupt' },
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop Survey the repo' }));
  const confirm = screen.getByRole('alertdialog');
  expect(confirm.textContent).toContain('Stop “Survey the repo”');
  expect(interruptMutate).not.toHaveBeenCalled();
  fireEvent.click(within(confirm).getByRole('button', { name: 'Stop' }));
  expect(interruptMutate).toHaveBeenCalledWith({ taskId: 'd-3' });
  expect(stopMutate).not.toHaveBeenCalled();
});

test('on a peer Station the row neither opens nor stops, and says where to', () => {
  mount(
    row(
      {
        transcript: { kind: 'codex-thread', threadId: 'child' },
        controls: { stop: 'provider-task-stop' },
      },
      { stop: 'provider-task-stop' },
    ),
    100_000,
    conversationConnection('relay'),
  );
  expect(
    screen.queryByRole('button', { name: /^Open Survey the repo/ }),
  ).toBeNull();
  const stop = screen.getByRole('button', {
    name: 'Open on Receiver to stop this work',
  }) as HTMLButtonElement;
  expect(stop.disabled).toBe(true);
  fireEvent.click(stop);
  expect(stopMutate).not.toHaveBeenCalled();
  expect(onOpenSession).not.toHaveBeenCalled();
  cleanup();
  // A host Station that is no longer current waits the same way.
  mount(
    row(
      { controls: { stop: 'provider-task-stop' } },
      { stop: 'provider-task-stop' },
    ),
    100_000,
    { ...conversationConnection('host'), isCurrent: () => false },
  );
  expect(
    (
      screen.getByRole('button', {
        name: 'Open on Source to stop this work',
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  cleanup();
  // The current host keeps both.
  const onOpenChild = vi.fn();
  render(
    <ul>
      <ChildWorkRow
        row={row(
          {
            transcript: { kind: 'codex-thread', threadId: 'child' },
            controls: { stop: 'provider-task-stop' },
          },
          { stop: 'provider-task-stop' },
        )}
        now={100_000}
        showProvenance={false}
        onOpenSession={onOpenSession}
        onOpenChild={onOpenChild}
        station={conversationConnection('host')}
      />
    </ul>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: /^Open Survey the repo/ }),
  );
  expect(onOpenChild).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Stop Survey the repo' }));
  expect(stopMutate).toHaveBeenCalledWith({
    threadId: 'exec-1',
    taskId: 'task-1',
  });
});

const refetch = vi.fn();
const transcriptQuery = (overrides: Record<string, unknown> = {}) => ({
  refetch,
  isRefetching: false,
  data: undefined,
  error: null,
  isPending: false,
  isError: false,
  isSuccess: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  isFetchNextPageError: false,
  fetchNextPage,
  ...overrides,
});

test('#3163: an engine subagent shows its own reported model, with where it came from', () => {
  const { container } = mount(
    row({
      kindLabel: 'general-purpose',
      model: { id: 'claude-sonnet-4-5-20250929', source: 'subagent-reply' },
    }),
  );
  const meta = container.querySelector('.child-work-row__meta');
  // The agent name precedes the model in the composer's words.
  expect(meta?.textContent).toBe(
    'general-purpose · Claude Sonnet 4.5 20250929',
  );
  expect(meta?.getAttribute('title')).toBe(
    "Reported on the subagent's own reply",
  );
  expect(container.textContent).not.toContain('Model not reported');
});

test('#3163: an unreported model says so, and nothing else stands in for it', () => {
  const { container } = mount(row({ kindLabel: 'general-purpose' }));
  const meta = container.querySelector('.child-work-row__meta');
  expect(meta?.textContent).toBe('general-purpose · Model not reported');
  // No provenance claimed for a model nobody reported.
  expect(meta?.getAttribute('title')).toBeNull();
});

test('#3163: a Station delegate claims no model on its row (its session shows its own)', () => {
  const { container } = mount(
    row({ producer: 'station-delegate', childId: 'delegate-1' }),
  );
  expect(container.querySelector('.child-work-row__meta')).toBeNull();
  expect(container.textContent).not.toContain('Model not reported');
});

test('#3163: a child without a transcript offers none', () => {
  useChildWorkTranscriptQuery.mockReturnValue(transcriptQuery());
  mount(row());
  expect(screen.queryByRole('button', { name: 'View transcript' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
  expect(useChildWorkTranscriptQuery).not.toHaveBeenCalled();
});

test('an engine transcript opens in Chat without mounting an inline reader', () => {
  const onOpenChild = vi.fn();
  const model = row({
    transcript: { kind: 'codex-thread', threadId: 'child' },
  });
  render(
    <ul>
      <ChildWorkRow
        row={model}
        now={100_000}
        showProvenance={false}
        onOpenSession={onOpenSession}
        onOpenChild={onOpenChild}
      />
    </ul>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: /^Open Survey the repo/ }),
  );
  expect(onOpenChild).toHaveBeenCalledWith(model.item, model.title);
  expect(onOpenSession).not.toHaveBeenCalled();
  expect(useChildWorkTranscriptQuery).not.toHaveBeenCalled();
});

test('a provider summary is labeled as a report rather than a verified returned artifact', () => {
  mount(
    row({
      status: 'completed',
      result: {
        summary: 'I will investigate next.',
        source: 'provider-summary',
      },
    }),
  );
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  const panel = details(document) as HTMLElement;
  expect(
    within(panel).getByText('Provider summary').closest('p')?.textContent,
  ).toBe('Provider summary · I will investigate next.');
  expect(
    within(panel).getByText('No returned result was reported.'),
  ).toBeTruthy();
});

test('returned report text is labeled separately from completion and provider summaries', () => {
  mount(
    row({
      status: 'completed',
      result: { summary: 'Found the cause.', source: 'tool-return' },
    }),
  );
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  const panel = details(document) as HTMLElement;
  expect(
    within(panel).getByText('Returned result').closest('p')?.textContent,
  ).toBe('Returned result · Found the cause.');
  expect(screen.queryByText('No returned result was reported.')).toBeNull();
});

test('a completed child without report or usage still exposes the missing-result disclosure', () => {
  mount(row({ status: 'completed', result: undefined, usage: undefined }));
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  expect(screen.getByText('No returned result was reported.')).toBeTruthy();
});
