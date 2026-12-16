/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ManagedUpdateView } from '../../../platform/native/managedUpdate';
import { ManagedHostUpdate } from '../ManagedHostUpdate';

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));

const start: ManagedUpdateView = {
  sequence: 1,
  state: 'idle',
  current: null,
  version: null,
  error: null,
  turns: null,
  policy: 'disabled',
  supported: true,
};
let publish: (payload: ManagedUpdateView) => void;
const stop = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  native.listen.mockImplementation(async (name, onEvent) => {
    expect(name).toBe('station://managed-update');
    publish = (payload) => act(() => onEvent({ payload }));
    return stop;
  });
  native.invoke.mockResolvedValue(start);
});
afterEach(cleanup);

test('only native observations advance the policy, signed download and idle restart', async () => {
  let current = true;
  const panel = render(<ManagedHostUpdate isCurrent={() => current} />);
  const policy = await screen.findByRole('combobox', {
    name: /Local server updates/,
  });
  expect(native.invoke.mock.calls).toEqual([
    ['managed_host_update', { action: 'status' }],
  ]);
  fireEvent.change(policy, { target: { value: 'ask' } });
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'ask',
      sequence: 1,
    }),
  );
  expect((policy as HTMLSelectElement).value).toBe('disabled');
  const offered = {
    ...start,
    policy: 'ask' as const,
    current: '0.2.0',
    version: '0.2.1',
  };
  publish({ ...offered, state: 'downloading', sequence: 2 });
  expect(screen.getByText('Downloading')).toBeTruthy();
  expect(
    screen.queryByText('Restart when idle', { selector: 'button' }),
  ).toBeNull();
  publish({ ...offered, state: 'ready', sequence: 3 });
  publish({ ...offered, state: 'checking', sequence: 2 });
  const apply = screen.getByRole('button', { name: 'Restart when idle' });
  current = false;
  fireEvent.click(apply);
  expect(native.invoke).toHaveBeenCalledTimes(2);
  current = true;
  fireEvent.click(apply);
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'apply',
      sequence: 3,
    }),
  );
  publish({ ...offered, state: 'waiting', turns: 2, sequence: 4 });
  expect(
    screen.getByText('Waiting for 2 running turns to finish.'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel restart' }));
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'ask',
      sequence: 4,
    }),
  );
  publish({ ...offered, state: 'ready', sequence: 5 });
  fireEvent.change(policy, { target: { value: 'disabled' } });
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'disable',
      sequence: 5,
    }),
  );
  panel.unmount();
  expect(stop).toHaveBeenCalledOnce();
});

test('a late initial read cannot undo an app-first hold and a rollback stays visible offline', async () => {
  let resolveSnapshot!: (view: ManagedUpdateView) => void;
  native.invoke.mockReturnValue(
    new Promise<ManagedUpdateView>((resolve) => {
      resolveSnapshot = resolve;
    }),
  );
  render(<ManagedHostUpdate isCurrent={() => true} />);
  await waitFor(() => expect(native.invoke).toHaveBeenCalledOnce());
  const offer = {
    ...start,
    policy: 'idle' as const,
    current: '0.2.0',
    version: '0.2.1',
  };
  publish({ ...offer, state: 'app-first', sequence: 2 });
  await act(async () => resolveSnapshot(start));
  expect(screen.getByText(/Update the Station app first/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /restart/i })).toBeNull();
  publish({
    ...offer,
    state: 'rolled-back',
    sequence: 3,
    error: 'Could not reach the update service.',
  });
  expect(screen.getByText('Rolled back')).toBeTruthy();
  expect(screen.getByText(/restored your previous server/)).toBeTruthy();
  expect(screen.getByText(/Could not reach/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /restart/i })).toBeNull();
});

test('a failed subscription can be retried and an older server cannot opt in', async () => {
  native.listen.mockRejectedValueOnce(new Error('closed'));
  native.invoke.mockResolvedValue({ ...start, supported: false });
  render(<ManagedHostUpdate isCurrent={() => true} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(
    ((await screen.findByRole('combobox')) as HTMLSelectElement).disabled,
  ).toBe(true);
  expect(screen.getByText(/Update it manually/)).toBeTruthy();
  expect(native.invoke).toHaveBeenCalledOnce();
});
