// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  type AgentModelHandoffInput,
  HandoffConfirm,
} from '../components/agent-model/HandoffConfirm';

const { fence, handoffExecutionMessage } = vi.hoisted(() => ({
  fence: vi.fn(),
  handoffExecutionMessage: vi.fn(),
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  handoffExecutionMessage,
}));
vi.mock('../lib/outboundQueue', () => ({
  outboundDispatch: { fenceConversationHandoff: fence },
}));

const target = { slug: agentId('codex'), name: 'Codex' };
function mount(overrides: Partial<AgentModelHandoffInput> = {}) {
  const run: AgentModelHandoffInput = {
    apiBase: 'http://station.test',
    conversationId: 'chat',
    sessionId: 'session',
    initialMessage: 'Read my draft',
    hasAttachments: false,
    targetId: target.slug,
    target,
    executionTarget: target,
    candidates: [target],
    targetModels: [{ id: 'model', name: 'Model' }],
    modelId: 'model',
    modelOptions: {},
    targetName: target.name,
    engineLabel: 'Codex',
    onAccepted: vi.fn(),
    onDispatchStarted: vi.fn(),
    onDefiniteFailure: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const onDetails = vi.fn();
  render(<HandoffConfirm run={run} onCancel={vi.fn()} onDetails={onDetails} />);
  return { run, onDetails };
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  fence.mockReset();
  handoffExecutionMessage.mockReset();
});

test('the confirm step stages the selected model and leaves the existing draft', () => {
  const stage = vi.fn();
  mount({ onStage: stage });
  expect(screen.getByText(/switches when you send/)).toBeTruthy();
  expect(stage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Use on send' }));
  expect(stage).toHaveBeenCalledOnce();
  expect(fence).not.toHaveBeenCalled();
});

test('attachment and turn fences leave an explanation beside the disabled action', () => {
  mount({
    hasAttachments: true,
    blockedReason: 'Wait for the current turn to finish.',
  });
  expect(screen.getByRole('status').textContent).toBe(
    'Wait for the current turn to finish.',
  );
  expect(
    (screen.getByRole('button', { name: 'Switch' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(fence).not.toHaveBeenCalled();
});

test('a prepareDraft refusal reaches the inline footer before dispatch', async () => {
  const prepareDraft = vi.fn(async () => ({
    refused: 'Remove the unavailable quote.',
  }));
  mount({ prepareDraft });
  fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
  expect((await screen.findByRole('status')).textContent).toBe(
    'Remove the unavailable quote.',
  );
  expect(prepareDraft).toHaveBeenCalledOnce();
  expect(fence).not.toHaveBeenCalled();
});

test('a refused engine change returns the chosen agent and the verified refusal', async () => {
  fence.mockImplementation(async (_context, dispatch: () => Promise<void>) =>
    dispatch(),
  );
  const error = Object.assign(new Error('Could not change engine'), {
    status: 409,
    stationEnvelope: true,
    code: 'conversation_start_unconfirmed',
  });
  handoffExecutionMessage.mockRejectedValueOnce(error);
  const { run } = mount({ executionAgentId: 'other-engine' });
  fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
  await waitFor(() =>
    expect(run.onDefiniteFailure).toHaveBeenCalledWith(
      expect.any(String),
      error,
      target.slug,
      true,
    ),
  );
  expect(run.onAccepted).not.toHaveBeenCalled();
});

test('a retained switch offers Details and preserves the previous request', () => {
  sessionStorage.setItem(
    'station.conversation-handoff.pending.v1:http%3A%2F%2Fstation.test:chat',
    JSON.stringify({
      idempotencyKey: 'prior',
      targetId: 'codex',
      message: 'Previous draft',
    }),
  );
  const { onDetails } = mount();
  expect(screen.getByRole('status').textContent).toContain("hasn't finished");
  expect(screen.queryByRole('button', { name: 'Switch' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  expect(onDetails).toHaveBeenCalledOnce();
  expect(fence).not.toHaveBeenCalled();
});

test.each([undefined, 'engine-override'])(
  'dispatches the exact target and reuses the idempotency key on retry (%s)',
  async (executionAgentId) => {
    fence.mockImplementation(
      async (_context, dispatch: () => Promise<void>) => {
        await dispatch();
        return { status: 'sent' };
      },
    );
    handoffExecutionMessage
      .mockRejectedValueOnce(new TypeError('Reply lost'))
      .mockResolvedValueOnce({ handoff: { sessionId: 'next-session' } });
    const { run } = mount({
      executionAgentId,
      target: { ...target, definitionFingerprint: 'sha256:preset' },
      modelOptions: { effort: 'high' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Switch' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Retry safely' }),
    );
    await waitFor(() => expect(run.onAccepted).toHaveBeenCalledOnce());
    const expectedAgent = executionAgentId
      ? {
          kind: 'agent-execution-override',
          agent: 'codex',
          executionAgent: executionAgentId,
          expectedDefinitionFingerprint: 'sha256:preset',
        }
      : 'codex';
    expect(handoffExecutionMessage).toHaveBeenCalledTimes(2);
    const first = handoffExecutionMessage.mock.calls[0]?.[2];
    expect(first).toMatchObject({
      idempotencyKey: expect.any(String),
      target: {
        agent: expectedAgent,
        model: { override: 'model', options: { effort: 'high' } },
      },
    });
    expect(handoffExecutionMessage.mock.calls[1]?.[2]).toEqual(first);
  },
);
