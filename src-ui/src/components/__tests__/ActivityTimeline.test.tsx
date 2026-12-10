// @vitest-environment jsdom

import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setShowEstimatedCosts } from '../../lib/cost-formatting';
import { ActivityTimeline } from '../ActivityTimeline';

let queryData: unknown;
let isLoading = false;
let isError = false;
let error: unknown;
const refetch = vi.fn();

vi.mock('@kontourai/station-sdk', () => ({
  useActivityUsageQuery: () => ({
    data: queryData,
    isLoading,
    isError,
    error,
    refetch,
  }),
}));

/**
 * archive#771 regression. `ActivityTimeline` used to destructure only
 * `{ data, isLoading }` and gate on `loading && !data` / `!data?.byDate` — a
 * settled error left both false, so the component returned `null`: no chart,
 * no message, no console trace.
 */
describe('ActivityTimeline (#771)', () => {
  beforeEach(() => {
    queryData = undefined;
    isLoading = false;
    isError = false;
    error = undefined;
    refetch.mockReset();
  });

  test('renders a skeleton while loading', () => {
    isLoading = true;
    const { container } = render(<ActivityTimeline />);
    expect(container.querySelector('.skeleton-block')).toBeTruthy();
  });

  test('renders an error state with retry instead of vanishing when the query fails', () => {
    isError = true;
    error = new Error('activity unavailable');

    render(<ActivityTimeline />);

    expect(screen.getByText("Couldn't load activity")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  test('shows reported cost and hides legacy estimates when this device turns estimates off', () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    queryData = {
      byDate: {
        [today]: {
          messages: 1,
          cost: 1,
          reportedCostUsd: 1,
          byAgent: { claude: 1 },
        },
        [yesterday]: { messages: 1, cost: 2, byAgent: { claude: 1 } },
      },
      rangeSummary: { totalMessages: 2, totalCost: 3 },
    };
    setShowEstimatedCosts(true);
    try {
      render(<ActivityTimeline />);
      expect(screen.getByText('$1.00 · $2.00 est.')).toBeTruthy();
      act(() => setShowEstimatedCosts(false));
      expect(screen.getByText('$1.00')).toBeTruthy();
      expect(screen.queryByText(/\$2.00 est/)).toBeNull();
    } finally {
      act(() => setShowEstimatedCosts(true));
    }
  });

  test('renders nothing when the query settles with no data and no error (genuinely no activity yet)', () => {
    const { container } = render(<ActivityTimeline />);
    expect(container.firstChild).toBeNull();
  });
});
