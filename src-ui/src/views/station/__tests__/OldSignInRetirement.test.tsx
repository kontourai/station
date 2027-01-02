// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const STATION = 'https://127.0.0.1:41000';
const OTHER_STATION = 'https://127.0.0.1:42000';
const UPDATE =
  'This Station cannot retire the old sign-in yet. Update this Station where it runs, then try again.';

const state = vi.hoisted(() => ({
  pinned: true,
  apiBase: 'https://127.0.0.1:41000',
  query: {
    data: { kind: 'active' } as
      | { kind: 'active' }
      | { kind: 'retired'; at: number }
      | { kind: 'damaged' }
      | undefined,
    isPending: false,
    isError: false,
    error: undefined as unknown,
  },
  mutation: {
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: undefined as unknown,
  },
  queryFn: undefined as
    | undefined
    | ((signal?: AbortSignal) => Promise<unknown>),
  queryConfig: undefined as undefined | { enabled?: boolean },
  mutationFn: undefined as undefined | ((base: string) => Promise<unknown>),
  mutationOptions: undefined as
    | undefined
    | {
        onError?: (error: unknown, base: string) => void;
        onSuccess?: () => void;
      },
  refetch: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  StationHttpError: (
    await importOriginal<typeof import('@kontourai/station-sdk')>()
  ).StationHttpError,
  authenticatedFetch: state.fetch,
  useApiQuery: (
    _key: unknown,
    queryFn: (signal?: AbortSignal) => Promise<unknown>,
    config: { enabled?: boolean },
  ) => {
    state.queryFn = queryFn;
    state.queryConfig = config;
    return { ...state.query, refetch: state.refetch };
  },
  useApiMutation: (
    mutationFn: (base: string) => Promise<unknown>,
    options: {
      onError?: (error: unknown, base: string) => void;
      onSuccess?: () => void;
    },
  ) => {
    state.mutationFn = mutationFn;
    state.mutationOptions = options;
    return state.mutation;
  },
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({
    apiBase: state.apiBase,
    pinnedConnection: state.pinned,
  }),
}));

import { StationHttpError } from '@kontourai/station-sdk';
import { OldSignInRetirement } from '../OldSignInRetirement';

/** The retire request failed with `error` for the Station at `base`. */
function failWith(error: unknown, base = STATION) {
  act(() => state.mutationOptions?.onError?.(error, base));
}

function readAnswer(body: string) {
  state.fetch.mockResolvedValue(new Response(body, { status: 200 }));
  return state.queryFn?.();
}

beforeEach(() => {
  state.pinned = true;
  state.apiBase = STATION;
  state.query = {
    data: { kind: 'active' },
    isPending: false,
    isError: false,
    error: undefined,
  };
  state.mutation = {
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: undefined,
  };
  state.fetch.mockReset();
  state.refetch.mockReset();
});
afterEach(cleanup);

it('is offered only for a Station reached over its private connection', () => {
  state.pinned = false;
  const { container } = render(<OldSignInRetirement />);
  expect(container.textContent).toBe('');
  // Nothing is read for a Station without one.
  expect(state.queryConfig?.enabled).toBe(false);
});

it('asks the app to retire it with one long-waiting POST and shows the wait', async () => {
  const { rerender } = render(<OldSignInRetirement />);
  fireEvent.click(screen.getByRole('button', { name: 'Retire…' }));
  // For the Station shown when it was pressed.
  expect(state.mutation.mutate).toHaveBeenCalledWith(STATION);

  // The request the page sends: the cutover route, no body, and a wait long
  // enough for the app's own confirmation dialog.
  state.fetch.mockResolvedValue(new Response('{}', { status: 200 }));
  await state.mutationFn?.(STATION);
  expect(state.fetch).toHaveBeenCalledWith(
    'https://127.0.0.1:41000/api/pairing/local-host/cutover',
    { method: 'POST', timeoutMs: 600_000 },
  );

  state.mutation.isPending = true;
  rerender(<OldSignInRetirement />);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(
    screen.getByRole('button', { name: 'Waiting for confirmation…' }),
  ).toHaveProperty('disabled', true);
});

it('reads the current state and shows when it was retired, with nothing left to press', async () => {
  const { rerender } = render(<OldSignInRetirement />);
  expect(screen.getByRole('button', { name: 'Retire…' })).toBeTruthy();
  await expect(
    readAnswer('{"cutOver":true,"cutoverAt":1766000000000}'),
  ).resolves.toEqual({ kind: 'retired', at: 1_766_000_000_000 });

  // The same row, now that the Station reports a cutover time.
  state.query.data = { kind: 'retired', at: 1_766_000_000_000 };
  rerender(<OldSignInRetirement />);
  expect(screen.getByText(/^Retired /)).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each([
  [
    Object.assign(new Error('declined'), {
      code: 'pinned_decision_declined',
    }),
    null,
  ],
  [
    Object.assign(new Error('busy'), { code: 'pinned_decision_busy' }),
    'Finish the confirmation that is already open, then try again.',
  ],
  [
    Object.assign(new Error('late'), { code: 'pinned_decision_abandoned' }),
    'Nothing was sent: the confirmation took too long or the Station connection changed. Try again.',
  ],
  [
    Object.assign(new Error('lost'), { code: 'pinned_decision_uncertain' }),
    'The answer from Station did not arrive, so the change may or may not have been made. The current state is shown here.',
  ],
  [
    // The renderer's own timeout cannot know whether the write had left.
    Object.assign(new Error('aborted'), { code: 'cancelled' }),
    'The answer from Station did not arrive, so the change may or may not have been made. The current state is shown here.',
  ],
  [
    // An older Station without the cutover route, or without device proofs.
    new StationHttpError(404, undefined),
    'This Station cannot retire the old sign-in yet. Update this Station where it runs, then try again.',
  ],
  [
    Object.assign(new Error('old'), { code: 'pinned_decision_unsupported' }),
    'This Station cannot retire the old sign-in yet. Update this Station where it runs, then try again.',
  ],
  [
    new StationHttpError(409, 'pinned_local_host_required'),
    'Turn on the private connection first. The old sign-in can be retired only while it is on.',
  ],
])('says what happened when it was not retired: %s', (error, message) => {
  render(<OldSignInRetirement />);
  failWith(error);
  if (message === null) expect(screen.getByRole('status').textContent).toBe('');
  else expect(screen.getByRole('status').textContent).toBe(message);
});

it('reads the state again after any failure, since a lost answer may still have retired it', () => {
  render(<OldSignInRetirement />);
  failWith(
    Object.assign(new Error('lost'), { code: 'pinned_decision_uncertain' }),
  );
  expect(state.refetch).toHaveBeenCalledTimes(1);
});

it.each([
  new StationHttpError(404, undefined),
  Object.assign(new Error('old'), { code: 'pinned_decision_unsupported' }),
])(
  'keeps Retire unavailable after only the retire request says the Station is too old, though its state read worked: %s',
  (error) => {
    const { rerender } = render(<OldSignInRetirement />);
    const retire = () => screen.getByRole('button', { name: 'Retire…' });
    expect(retire()).toHaveProperty('disabled', false);
    failWith(error);
    rerender(<OldSignInRetirement />);
    expect(state.query.isError).toBe(false);
    expect(screen.getByRole('status').textContent).toBe(UPDATE);
    expect(retire()).toHaveProperty('disabled', true);

    // Another Station carries none of it over.
    state.apiBase = OTHER_STATION;
    rerender(<OldSignInRetirement />);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(retire()).toHaveProperty('disabled', false);
  },
);

it('never shows or acts on an answer that came back for a Station no longer shown', () => {
  const { rerender } = render(<OldSignInRetirement />);
  state.apiBase = OTHER_STATION;
  rerender(<OldSignInRetirement />);
  failWith(
    Object.assign(new Error('old'), { code: 'pinned_decision_unsupported' }),
    STATION,
  );
  expect(screen.getByRole('status').textContent).toBe('');
  expect(screen.getByRole('button', { name: 'Retire…' })).toHaveProperty(
    'disabled',
    false,
  );
});

it('reads the cutover state only as its exact contract', async () => {
  render(<OldSignInRetirement />);
  await expect(
    readAnswer('{"cutOver":false,"cutoverAt":null}'),
  ).resolves.toEqual({ kind: 'active' });
  await expect(
    readAnswer('{"cutOver":true,"cutoverAt":1766000000000}'),
  ).resolves.toEqual({ kind: 'retired', at: 1_766_000_000_000 });
  await expect(
    readAnswer('{"cutOver":true,"cutoverAt":null}'),
  ).resolves.toEqual({ kind: 'damaged' });
  await expect(
    readAnswer('{"cutOver":true,"cutoverAt":8640000000000000}'),
  ).resolves.toEqual({ kind: 'retired', at: 8_640_000_000_000_000 });
  for (const malformed of [
    // Missing fields, or the shape before `cutOver` existed.
    '{}',
    'null',
    '[]',
    '"retired"',
    'not json',
    '{"cutoverAt":null}',
    '{"cutoverAt":1766000000000}',
    '{"cutOver":false}',
    '{"cutOver":true}',
    // A time while not cut over is an impossible combination.
    '{"cutOver":false,"cutoverAt":1766000000000}',
    // Malformed fields.
    '{"cutOver":"false","cutoverAt":null}',
    '{"cutOver":0,"cutoverAt":null}',
    '{"cutOver":true,"cutoverAt":"2026-12-21"}',
    '{"cutOver":true,"cutoverAt":0}',
    '{"cutOver":true,"cutoverAt":-1}',
    '{"cutOver":true,"cutoverAt":1.5}',
    // Out of any calendar, such as the host's internal sentinel.
    '{"cutOver":true,"cutoverAt":8640000000000001}',
    `{"cutOver":true,"cutoverAt":${Number.MAX_SAFE_INTEGER}}`,
  ])
    await expect(readAnswer(malformed), malformed).rejects.toMatchObject({
      code: 'malformed_response',
    });
});

it('offers a retry but prevents retirement while the state cannot be read', () => {
  state.query = {
    data: undefined,
    isPending: false,
    isError: true,
    error: Object.assign(new Error('unreadable'), {
      code: 'malformed_response',
    }),
  };
  render(<OldSignInRetirement />);
  expect(screen.getByRole('status').textContent).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(state.refetch).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Retire…' })).toHaveProperty(
    'disabled',
    true,
  );
});

it.each([
  new StationHttpError(404, undefined),
  Object.assign(new Error('old'), { code: 'pinned_decision_unsupported' }),
])(
  'offers no retirement on an older Station and says to update it: %s',
  async (error) => {
    // The read itself reports 404 for a Station without the route.
    state.fetch.mockResolvedValue(new Response('Not Found', { status: 404 }));
    render(<OldSignInRetirement />);
    await expect(state.queryFn?.()).rejects.toMatchObject({ status: 404 });
    cleanup();

    state.query = { data: undefined, isPending: false, isError: true, error };
    render(<OldSignInRetirement />);
    expect(screen.getByRole('status').textContent).toBe(UPDATE);
    expect(screen.getByRole('button', { name: 'Retire…' })).toHaveProperty(
      'disabled',
      true,
    );
  },
);

it('offers to repair a damaged record, worded as a repair, through the same request', async () => {
  state.query.data = { kind: 'damaged' };
  const { container, rerender } = render(<OldSignInRetirement />);
  expect(container.textContent).not.toContain('Invalid Date');
  expect(
    screen.getByText(
      'Retired, but Station cannot read when, so it refuses all browser sign-ins. Repair keeps old access retired and lets browsers sign in again.',
    ),
  ).toBeTruthy();
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Repair…' }));
  expect(state.mutation.mutate).toHaveBeenCalledWith(STATION);
  // The app words its own confirmation for a repair; the page sends the one
  // cutover request either way.
  state.fetch.mockResolvedValue(new Response('{}', { status: 200 }));
  await state.mutationFn?.(STATION);
  expect(state.fetch).toHaveBeenCalledWith(
    'https://127.0.0.1:41000/api/pairing/local-host/cutover',
    { method: 'POST', timeoutMs: 600_000 },
  );

  state.mutation.isPending = true;
  rerender(<OldSignInRetirement />);
  expect(
    screen.getByRole('button', { name: 'Waiting for confirmation…' }),
  ).toHaveProperty('disabled', true);
});
