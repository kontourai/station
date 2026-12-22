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

const readTurns = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', () => ({
  requestServerUpdateRunningTurns: readTurns,
}));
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

test('turning the preview on restarts when idle by default', async () => {
  render(
    <ManagedHostUpdate apiBase="https://test.invalid" isCurrent={() => true} />,
  );
  const enabled = await screen.findByRole('switch', {
    name: /Local server updates/,
  });
  const policy = screen.getByRole('combobox', {
    name: 'When an update is ready',
  }) as HTMLSelectElement;
  expect(enabled.getAttribute('aria-checked')).toBe('false');
  expect(policy.value).toBe('idle');
  expect(screen.getByText(/restart when turns finish/)).toBeTruthy();
  fireEvent.click(enabled);
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'enable',
      sequence: 1,
    }),
  );
  // Native owns the policy: the switch stays off until it reports a change.
  expect(enabled.getAttribute('aria-checked')).toBe('false');
  publish({ ...start, policy: 'idle', state: 'checking', sequence: 2 });
  expect(enabled.getAttribute('aria-checked')).toBe('true');
  expect(policy.value).toBe('idle');
});

test('only native observations advance the policy, signed download and idle restart', async () => {
  let current = true;
  const panel = render(
    <ManagedHostUpdate
      apiBase="https://test.invalid"
      isCurrent={() => current}
    />,
  );
  const enabled = await screen.findByRole('switch', {
    name: /Local server updates/,
  });
  const policy = screen.getByRole('combobox', {
    name: 'When an update is ready',
  }) as HTMLSelectElement;
  expect(native.invoke.mock.calls).toEqual([
    ['managed_host_update', { action: 'status' }],
  ]);
  // Ask me can be the first policy. Choosing it while off stays local, so
  // an idle restart is never requested on the way to Ask me.
  fireEvent.change(policy, { target: { value: 'ask' } });
  expect(native.invoke).toHaveBeenCalledOnce();
  expect(screen.getByText(/waits for you to restart/)).toBeTruthy();
  fireEvent.click(enabled);
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'ask',
      sequence: 1,
    }),
  );
  expect(native.invoke.mock.calls.map(([, request]) => request.action)).toEqual(
    ['status', 'ask'],
  );
  expect(enabled.getAttribute('aria-checked')).toBe('false');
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
  expect(policy.value).toBe('ask');
  fireEvent.click(enabled);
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
  render(
    <ManagedHostUpdate apiBase="https://test.invalid" isCurrent={() => true} />,
  );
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
  render(
    <ManagedHostUpdate apiBase="https://test.invalid" isCurrent={() => true} />,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(
    ((await screen.findByRole('switch')) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(
    true,
  );
  expect(screen.getByText(/Update it manually/)).toBeTruthy();
  expect(native.invoke).toHaveBeenCalledOnce();
});

const staged = {
  ...start,
  canReview: true,
  policy: 'ask' as const,
  version: '0.2.1',
  current: '0.2.0',
  state: 'ready' as const,
};

async function review(isCurrent = () => true) {
  native.invoke.mockResolvedValue(staged);
  render(
    <ManagedHostUpdate apiBase="https://test.invalid" isCurrent={isCurrent} />,
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restart Station now' }),
  );
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'review',
      sequence: 1,
    }),
  );
  publish({ ...staged, sequence: 2, state: 'review-requested' });
  expect(readTurns).not.toHaveBeenCalled();
  publish({ ...staged, sequence: 3, state: 'reviewing', turns: 2 });
}

test('reads the current user’s turns only after admission pauses and confirms the reviewed sequence', async () => {
  let current = true;
  let resolve!: (data: unknown) => void;
  readTurns.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await review(() => current);
  expect(readTurns).toHaveBeenCalledWith(
    'https://test.invalid',
    expect.any(AbortSignal),
  );
  const next = screen.getByRole('button', {
    name: 'Continue',
  }) as HTMLButtonElement;
  expect(next.disabled).toBe(true);
  await act(async () =>
    resolve({
      turns: [
        { sessionId: 'work', title: 'Draft release notes', engine: 'claude' },
      ],
      hiddenCount: 1,
    }),
  );
  expect(screen.getByText('Draft release notes (claude)')).toBeTruthy();
  expect(screen.getByText('1 turn you cannot see')).toBeTruthy();
  expect(next.disabled).toBe(false);
  current = false;
  fireEvent.click(next);
  expect(native.invoke).toHaveBeenCalledTimes(2);
  current = true;
  fireEvent.click(next);
  await waitFor(() =>
    expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
      action: 'confirm',
      sequence: 3,
    }),
  );
  publish({ ...staged, state: 'restarting', sequence: 4 });
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

test.each(['error', 'incomplete'])(
  'blocks confirmation on %s and releases the reservation on dismissal',
  async (failure) => {
    if (failure === 'error') readTurns.mockRejectedValue(new Error('offline'));
    else readTurns.mockResolvedValue({ turns: [], hiddenCount: 1 });
    await review();
    expect(await screen.findByText(/couldn’t verify the list/)).toBeTruthy();
    const next = screen.getByRole('button', {
      name: 'Continue',
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    await waitFor(() =>
      expect(native.invoke).toHaveBeenLastCalledWith('managed_host_update', {
        action: 'cancel',
        sequence: 3,
      }),
    );
    expect(native.invoke).toHaveBeenCalledTimes(3);
  },
);

test('expiry aborts the outstanding read and closes the review without a restart', async () => {
  readTurns.mockReturnValue(new Promise(() => {}));
  await review();
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  const signal = readTurns.mock.calls[0][1] as AbortSignal;
  publish({ ...staged, sequence: 4, error: 'The restart review ended.' });
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(native.invoke).toHaveBeenCalledTimes(2);
  expect(screen.getByText('The restart review ended.')).toBeTruthy();
});
