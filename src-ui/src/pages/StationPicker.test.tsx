/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { StationPicker } from './StationPicker';

const state = vi.hoisted(() => ({
  switch: vi.fn(async (_id: string) => {}),
  navigate: vi.fn(),
  release: vi.fn(),
  observe: vi.fn(),
  intent: 0,
  guard: true,
}));
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    activeConnection: { id: 'one' },
    connections: [
      { id: 'one', name: 'Home' },
      { id: 'two', name: 'Studio', environmentId: 'studio' },
      { id: 'three', name: 'Lab', credentialState: 'required' },
    ],
    setActiveConnection: state.switch,
    captureSelectionIntent: () => state.intent,
  }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    authorityKey: 'home',
    isCurrent: () => true,
  }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  navigationStore: {
    runNavigationGuards: (accept: () => void, cancel: () => void) =>
      state.guard ? accept() : cancel(),
  },
  useNavigationActions: () => ({ navigate: state.navigate }),
}));
vi.mock('../connections/station-connection-authority', () => ({
  captureStationConnectionAuthority: async (id: string) => ({
    requestScope: { apiBase: id },
    isCurrent: () => true,
    release: state.release,
  }),
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: state.observe,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.guard = true;
});
function show(section: 'access' | 'usage') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StationPicker section={section} />
    </QueryClientProvider>,
  );
  expect(state.observe).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/Switch between Stations/));
  return screen.findByRole('button', { name: 'Switch to Studio' });
}
test.each(['access', 'usage'] as const)(
  'confirms a saved operator and opens %s after guarded switching',
  async (section) => {
    state.observe.mockResolvedValue({
      environmentId: 'studio',
      grant: { kind: 'operator' },
    });
    const button = await show(section);
    await screen.findByText('Operator');
    expect(state.observe).toHaveBeenCalledWith(
      'two',
      expect.objectContaining({ requestScope: { apiBase: 'two' } }),
    );
    expect(state.release).toHaveBeenCalledOnce();
    expect(screen.queryByText('Home')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Switch to Lab' })
        .hasAttribute('disabled'),
    ).toBe(true);
    state.guard = false;
    fireEvent.click(button);
    expect(state.switch).not.toHaveBeenCalled();
    state.guard = true;
    fireEvent.click(button);
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith(
        `/profile?section=${section}`,
      ),
    );
    expect(state.switch).toHaveBeenCalledWith('two');
  },
);
test('a different Station cannot inherit the saved role or switch target', async () => {
  state.observe.mockResolvedValue({
    environmentId: 'other',
    grant: { kind: 'operator' },
  });
  const button = await show('access');
  await screen.findByText('Different Station');
  fireEvent.click(button);
  expect(state.switch).not.toHaveBeenCalled();
  expect(screen.queryByText('Operator')).toBeNull();
});
test('a failed switch preserves the current page and shows recovery', async () => {
  state.observe.mockResolvedValue({
    environmentId: 'studio',
    grant: { kind: 'device' },
    principal: { id: 'viewer' },
  });
  state.switch.mockRejectedValueOnce(new Error('offline'));
  const button = await show('access');
  await screen.findByText('Member');
  fireEvent.click(button);
  await screen.findByText(/Could not switch to Studio/);
  expect(state.navigate).not.toHaveBeenCalled();
});
