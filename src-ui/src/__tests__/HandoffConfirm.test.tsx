// @vitest-environment jsdom

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  type AgentModelHandoffInput,
  HandoffConfirm,
} from '../components/agent-model/HandoffConfirm';

const fence = vi.hoisted(() => vi.fn());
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
