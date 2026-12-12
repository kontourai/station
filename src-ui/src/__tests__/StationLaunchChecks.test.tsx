/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import StationLaunchChecks from '../components/StationLaunchChecks';

const release = vi.hoisted(() => vi.fn<() => string | null>());
vi.mock('../build-info', () => ({ readClientReleaseVersion: release }));
vi.mock('../hooks/useDeveloperFeatures', () => ({
  useDeveloperFeatures: () => ({ stationRoutes: false }),
}));
vi.mock('../components/connections/useStationRoutes', () => ({
  StationRouteLearning: () => null,
}));
vi.mock('../components/CoreUpdateLaunchCheck', () => ({
  CoreUpdateLaunchCheck: ({ apiBase }: { apiBase: string }) => <p>{apiBase}</p>,
}));
vi.mock('../components/ServerOlderLaunchCheck', () => ({
  ServerOlderLaunchCheck: ({ clientVersion }: { clientVersion: string }) => (
    <p>Compare {clientVersion}</p>
  ),
}));

test('checks local updates but only compares a stamped client with a different server', async () => {
  const local = window.location.origin;
  const remote = 'https://station.example.test';
  release.mockReturnValue('1.2.3');
  const view = render(<StationLaunchChecks apiBase={remote} />);
  await screen.findByText('Compare 1.2.3');
  view.rerender(<StationLaunchChecks apiBase={local} />);
  expect(screen.getByText(local)).toBeTruthy();
  expect(screen.queryByText('Compare 1.2.3')).toBeNull();
  release.mockReturnValue(null);
  view.rerender(<StationLaunchChecks apiBase={remote} />);
  expect(screen.getByText(remote)).toBeTruthy();
  expect(screen.queryByText(/^Compare /)).toBeNull();
});
