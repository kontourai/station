/** @vitest-environment jsdom */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  EXECUTION_RESOLUTION_RECEIPT_SCHEMA_VERSION,
  environmentId,
} from '@kontourai/station-contracts/execution-target';
import {
  DEFAULT_CLIENT_REQUEST_TIMEOUT_MS,
  type ForegroundMessageReceipt,
} from '@kontourai/station-sdk/client';
import { afterEach, expect, test, vi } from 'vitest';
import { readStartChatSelection } from '../../chat-start/startChatSelection';
import { runSeveralModelStart } from '../severalModelStart';

const agent = { slug: agentId('sample-agent'), name: 'Sample Agent' };
const selection = readStartChatSelection([agent, 'sample']);
const starts = ['A', 'B', 'C'].map((letter) => ({
  label: `Model ${letter}`,
  selection,
}));

function worktreeReceipt(sessionId: string): ForegroundMessageReceipt {
  return {
    conversationId: sessionId,
    sessionId,
    providerTurnId: 'sample-turn',
    target: { kind: 'agent', id: agent.slug },
    resolution: {
      schemaVersion: EXECUTION_RESOLUTION_RECEIPT_SCHEMA_VERSION,
      resolvedAt: '2026-01-01T00:00:00Z',
      environmentId: environmentId('sample-station'),
      agentId: agent.slug,
      engine: { kind: 'station' },
      provider: 'station',
      modelLaunchPlan: {
        kind: 'engine-selected',
        evidence: 'adapter-declared',
      },
      workspace: {
        kind: 'project',
        projectSlug: 'sample',
        cwd: '/work/sample',
        workspaceIsolation: { mode: 'worktree' },
      },
    },
  };
}

function setup(
  send: Parameters<typeof runSeveralModelStart>[1]['send'],
  selection = starts,
) {
  const lifetime = new AbortController();
  let opened = 0;
  const open = vi.fn(() => ({
    sessionId: `chat-${++opened}`,
    agentSlug: agent.slug,
  }));
  const onStopped = vi.fn();
  const onSummary = vi.fn();
  const finished = runSeveralModelStart(selection, {
    open,
    send,
    canStart: () => true,
    lifetime: lifetime.signal,
    onStopped,
    onSummary,
    onLateResult: vi.fn(),
  });
  return { finished, open, lifetime, onSummary, onStopped };
}

afterEach(() => vi.useRealTimers());

test.each(['timeout', 'unmount'] as const)(
  'reports a held first message as not sent when it is retired by %s',
  async (retire) => {
    vi.useFakeTimers();
    const send = vi.fn(() => new Promise<boolean>(() => {}));
    const { open, lifetime, onSummary, onStopped, finished } = setup(send);
    if (retire === 'unmount') lifetime.abort();
    else await vi.advanceTimersByTimeAsync(DEFAULT_CLIENT_REQUEST_TIMEOUT_MS);
    await finished;
    expect(open).toHaveBeenCalledOnce();
    expect(send.mock.calls).toHaveLength(1);
    expect(onSummary).toHaveBeenCalledWith(
      'Started 0 of 3 chats. Model B, Model C did not start. The first chat was not sent.',
    );
    expect(onStopped).toHaveBeenCalledWith(
      'chat-1',
      'Model B, Model C did not start. The first chat was not sent.',
    );
  },
);

test('a timed-out start with a worktree receipt counts as started', async () => {
  vi.useFakeTimers();
  const { open, onSummary, finished } = setup(async (chat, first, observe) => {
    observe.onSending();
    observe.onAdmission?.('accepted');
    observe.onAccepted?.(worktreeReceipt(chat.sessionId));
    return first || new Promise<boolean>(() => {});
  });
  await vi.advanceTimersByTimeAsync(DEFAULT_CLIENT_REQUEST_TIMEOUT_MS);
  await finished;
  expect(open).toHaveBeenCalledTimes(2);
  expect(onSummary).toHaveBeenCalledWith(
    'Started 2 of 3 chats. Model C did not start. Station did not finish the start in time.',
  );
});

test('the runner rejects more than four starts before opening a chat', async () => {
  const send = vi.fn(async () => true);
  const selection = [
    ...starts,
    { ...starts[0], label: 'Model D' },
    { ...starts[0], label: 'Model E' },
  ];
  const { finished, open } = setup(send, selection);
  await expect(finished).rejects.toThrow('Choose up to four models.');
  expect(open).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
