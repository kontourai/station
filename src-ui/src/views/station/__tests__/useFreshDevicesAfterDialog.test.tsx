// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CONNECTIONS_MODAL_CLOSED_EVENT } from '../../../lib/connectionModalEvents';
import { useFreshDevicesAfterDialog } from '../useStationData';

it('reads every device list again when the dialog that adds a phone closes, and nothing else', async () => {
  const reads = { devices: vi.fn(() => []), people: vi.fn(() => []) };
  function Page() {
    useFreshDevicesAfterDialog();
    useQuery({
      queryKey: ['paired-devices', 'http://station.test', 'a'],
      queryFn: reads.devices,
      staleTime: Number.POSITIVE_INFINITY,
    });
    useQuery({
      queryKey: ['station-people'],
      queryFn: reads.people,
      staleTime: Number.POSITIVE_INFINITY,
    });
    return null;
  }
  const { unmount } = render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(reads.people).toHaveBeenCalledOnce());
  expect(reads.devices).toHaveBeenCalledOnce();
  const closed = () =>
    act(async () => {
      window.dispatchEvent(new Event(CONNECTIONS_MODAL_CLOSED_EVENT));
    });
  await closed();
  await waitFor(() => expect(reads.devices).toHaveBeenCalledTimes(2));
  expect(reads.people).toHaveBeenCalledOnce();
  unmount();
  await closed();
  expect(reads.devices).toHaveBeenCalledTimes(2);
});
