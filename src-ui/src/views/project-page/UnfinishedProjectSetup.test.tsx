/** @vitest-environment jsdom */
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { UnfinishedProjectSetup } from './UnfinishedProjectSetup';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), navigate: vi.fn() }));
vi.mock('@kontourai/station-sdk/project-identity', () => ({
  prepareProjectIdentity: mocks.prepare,
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: mocks.navigate }),
}));
vi.mock('../../contexts/ProjectsContext', () => ({
  useScopedProjectQuery: () => ({ data: { workingDirectory: '/code/trail' } }),
}));
vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Studio Mac',
}));

const refusal = (obstacle: string) =>
  new StationHttpError(409, 'refused', {
    code: 'project_setup_unfinished',
    details: { obstacle },
  });

test('a Project whose setup was cut off can be finished, and says what is in the way', async () => {
  const scope = {
    apiBase: 'http://station',
    authorityKey: 'owner',
    isCurrent: () => true,
  };
  const onFinished = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UnfinishedProjectSetup
        scope={scope as never}
        slug="trail-notes"
        onFinished={onFinished}
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText(/setup isn’t finished/)).toBeTruthy();
  const press = async (outcome: Error | object) => {
    if (outcome instanceof Error) mocks.prepare.mockRejectedValueOnce(outcome);
    else mocks.prepare.mockResolvedValueOnce(outcome);
    const calls = mocks.prepare.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    await waitFor(() => expect(mocks.prepare).toHaveBeenCalledTimes(calls + 1));
  };

  await press(refusal('folder_missing'));
  await screen.findByText(/Its folder isn’t there\. Put it back, or choose/);
  expect(screen.getByTitle('Studio Mac: /code/trail')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
  expect(mocks.navigate).toHaveBeenCalledWith('/projects/trail-notes/settings');

  await press(refusal('source_repository_missing'));
  await screen.findByText(/a repository that isn’t the one in its folder/);

  // The settings can't help here, so they aren't offered.
  await press(refusal('origin_unclear'));
  await screen.findByText(/none is called origin\. Rename the one to use/);
  expect(screen.queryByRole('button', { name: 'Open settings' })).toBeNull();
  expect(onFinished).not.toHaveBeenCalled();

  await press({});
  await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(/none is called origin/)).toBeNull();
  expect(mocks.prepare).toHaveBeenLastCalledWith(
    'http://station',
    'trail-notes',
    { requestScope: scope },
  );
});
