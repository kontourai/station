/** @vitest-environment jsdom */
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { UnfinishedProjectSetup } from './UnfinishedProjectSetup';

const prepare = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/project-identity', () => ({
  prepareProjectIdentity: prepare,
}));

test('a Project whose setup was cut off says so, and a person can finish it', async () => {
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
  const finish = screen.getByRole('button', { name: 'Finish setup' });
  prepare.mockRejectedValueOnce(
    new StationHttpError(503, 'Several remotes and none is called origin.'),
  );
  fireEvent.click(finish);
  await waitFor(() => expect(screen.queryByText(/Check that its/)).toBeNull());
  expect(onFinished).not.toHaveBeenCalled();
  prepare.mockResolvedValueOnce({});
  fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
  await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
  expect(prepare).toHaveBeenLastCalledWith('http://station', 'trail-notes', {
    requestScope: scope,
  });
});
