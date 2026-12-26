/** @vitest-environment jsdom */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const observation = vi.hoisted(() => ({
  value: undefined as number | undefined,
  source: 'engine-events' as 'engine-events' | 'station-memory',
  notFound: false,
  byConversation: {} as Record<string, number>,
  error: null as Error | null,
  refetch: vi.fn(),
}));
vi.mock('../contexts/StatsContext', () => ({
  useStats: (_agentSlug: string, conversationId: string) => ({
    stats: {
      contextWindowPercentage:
        observation.byConversation[conversationId] ?? observation.value,
      measurement: { source: observation.source },
      ...(observation.notFound ? { notFound: true } : {}),
    },
    error: observation.error,
    loading: false,
    refetch: observation.refetch,
  }),
}));

import { ContextDiagnostics } from '../views/monitoring/ContextDiagnostics';

const session: OrchestrationSessionSummary = {
  provider: 'codex',
  threadId: 'context-session',
  status: 'ready',
  controlMode: 'station-owned',
  answerability: { answerable: true },
  isLoaded: true,
  isPersisted: true,
  eventCount: 3,
  createdAt: '2026-10-07T12:00:00Z',
  updatedAt: '2026-10-07T12:00:00Z',
  assignedAgentSlug: agentId('analyst'),
  conversationId: 'context-conversation',
  displayTitle: 'Context investigation',
};

test('context occupancy distinguishes unreported values from a reported zero', () => {
  const mounted = render(
    <ContextDiagnostics sessions={[session]} readStatus="success" />,
  );
  expect(screen.queryByText('0.0%')).toBeNull();
  observation.value = 0;
  mounted.rerender(
    <ContextDiagnostics sessions={[session]} readStatus="success" />,
  );
  expect(screen.getByText('0.0%')).toBeTruthy();
  observation.value = Number.NaN;
  mounted.rerender(
    <ContextDiagnostics sessions={[session]} readStatus="success" />,
  );
  expect(screen.queryByText('NaN%')).toBeNull();
  expect(screen.queryByText('0.0%')).toBeNull();
});

beforeEach(() => {
  observation.value = undefined;
  observation.source = 'engine-events';
  observation.notFound = false;
  observation.byConversation = {};
  observation.error = null;
  observation.refetch.mockReset();
});
test('context names Station estimates and suppresses missing-conversation values', () => {
  observation.value = 1.5;
  observation.source = 'station-memory';
  const mounted = render(
    <ContextDiagnostics sessions={[session]} readStatus="success" />,
  );
  expect(screen.getByText('Estimated context occupancy')).toBeTruthy();
  expect(screen.getByText('1.5%')).toBeTruthy();
  expect(screen.queryByText('Reported context occupancy')).toBeNull();
  observation.notFound = true;
  mounted.rerender(
    <ContextDiagnostics sessions={[session]} readStatus="success" />,
  );
  expect(screen.queryByText('1.5%')).toBeNull();
});

test('choosing a conversation shows its own occupancy, engine and model until it leaves the list', () => {
  observation.byConversation = {
    'context-conversation': 12,
    'other-conversation': 64,
  };
  const other: OrchestrationSessionSummary = {
    ...session,
    provider: 'claude',
    threadId: 'other-session',
    conversationId: 'other-conversation',
    displayTitle: 'Other investigation',
    reportedModel: 'reported-model',
  };
  const mounted = render(
    <ContextDiagnostics sessions={[session, other]} readStatus="success" />,
  );
  expect(screen.getByText('12.0%')).toBeTruthy();
  expect(screen.getByText('codex')).toBeTruthy();

  fireEvent.click(screen.getByLabelText('Conversation'));
  fireEvent.click(screen.getByRole('button', { name: 'Other investigation' }));
  expect(screen.getByText('64.0%')).toBeTruthy();
  expect(screen.getByText('claude')).toBeTruthy();
  expect(screen.getByText('reported-model')).toBeTruthy();

  mounted.rerender(
    <ContextDiagnostics sessions={[session]} readStatus="success" />,
  );
  expect(screen.getByText('12.0%')).toBeTruthy();
  expect(screen.queryByText('reported-model')).toBeNull();
});

test('a failed context read hides the last figure and can be retried', () => {
  observation.value = 37.2;
  observation.error = new Error('read refused');
  render(<ContextDiagnostics sessions={[session]} readStatus="success" />);
  expect(screen.getByText('Context could not be read')).toBeTruthy();
  expect(screen.queryByText('37.2%')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(observation.refetch).toHaveBeenCalledOnce();
});
