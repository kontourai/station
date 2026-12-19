/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

// The usage-sharing prompt is the card's own chunk: each request for it waits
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
vi.mock('../../UsageSharingPrompt', async () => {
  chunk.requests += 1;
  await chunk.ready;
  if (chunk.failNext) {
    chunk.failNext = false;
    throw new Error('Failed to fetch dynamically imported module');
  }
  return {
    UsageSharingPrompt: ({ card }: { card?: boolean }) => (
      <div data-testid="usage-sharing-card">{card ? 'card' : 'prompt'}</div>
    ),
  };
});
vi.mock('../../UsageTelemetryDisclosure', () => ({
  USAGE_TELEMETRY_SNOOZE_DURATION_MS: 7 * 24 * 60 * 60 * 1000,
  useUsageTelemetryDisclosureState: () => ({
    data: { inventoryRevision: 'r1' },
    isError: false,
    readError: false,
    settled: true,
    pendingChoice: true,
    dntActive: false,
    outstanding: true,
    askable: true,
    dismissalRevision: 'r1',
  }),
}));
vi.mock('@kontourai/station-sdk/setup-imports-query', () => ({
  useSetupImportSourcesQuery: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

import { HomeCardSlot } from '../HomeCardSlot';

afterEach(cleanup);

test('a due usage-sharing choice holds its place while its prompt loads, and a failed load says so with Retry', async () => {
  chunk.failNext = true;
  render(<HomeCardSlot fresh onNavigate={() => {}} />);

  // Due, not yet loaded: the card's place says it is loading, nothing else.
  expect(
    screen.getByRole('status', { name: 'Loading usage sharing' }),
  ).toBeTruthy();
  expect(screen.queryByTestId('usage-sharing-card')).toBeNull();

  chunk.release();
  expect((await screen.findByRole('alert')).textContent).toContain(
    "Couldn't load the usage-sharing choice.",
  );
  expect(screen.queryByTestId('usage-sharing-card')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect((await screen.findByTestId('usage-sharing-card')).textContent).toBe(
    'card',
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(chunk.requests).toBe(2);
});
