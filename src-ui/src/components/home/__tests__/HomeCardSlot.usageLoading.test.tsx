/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

// The question is its own chunk: each request for it waits
// for `release` and can be refused once, the way an unreachable asset is.
const chunk = vi.hoisted(() => {
  let release = () => {};
  return {
    requests: 0,
    failNext: false,
    ready: new Promise<void>((resolve) => {
      release = resolve;
    }),
    release: () => release(),
  };
});
vi.mock('../../UsageNumbersCard', async () => {
  chunk.requests += 1;
  await chunk.ready;
  if (chunk.failNext) {
    chunk.failNext = false;
    throw new Error('Failed to fetch dynamically imported module');
  }
  return {
    UsageNumbersCard: ({ question }: { question: readonly string[] }) => (
      <div data-testid="usage-numbers-card">{question.join()}</div>
    ),
  };
});
vi.mock('../../../hooks/useUsageSharing', () => ({
  useUsageSharing: () => ({
    data: undefined,
    readError: false,
    settled: true,
    question: ['kontour'],
    askedAgain: false,
    questionId: 'r1:kontour',
  }),
}));
vi.mock('@kontourai/station-sdk/setup-imports-query', () => ({
  useSetupImportSourcesQuery: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

import { HomeCardSlot } from '../HomeCardSlot';

afterEach(cleanup);

test('the question draws nothing while it loads, and a failed load says so with Retry', async () => {
  chunk.failNext = true;
  const { container } = render(<HomeCardSlot fresh onNavigate={() => {}} />);
  // It is quiet: nothing announces a question nobody asked for.
  expect(container.textContent).toBe('');

  chunk.release();
  expect((await screen.findByRole('alert')).textContent).toContain(
    "Couldn't load the question about usage.",
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect((await screen.findByTestId('usage-numbers-card')).textContent).toBe(
    'kontour',
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(chunk.requests).toBe(2);
});
