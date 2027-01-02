/** @vitest-environment jsdom */
import type { SessionGoalRead } from '@kontourai/station-contracts/session-goal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const fixtures = vi.hoisted(() => ({
  enabled: true,
  authority: 'owner',
  mutate: vi.fn(),
  refetch: vi.fn(),
  query: {
    data: undefined as SessionGoalRead | undefined,
    isFetching: false,
    isPending: false,
    error: null as Error | null,
  },
  mutationPending: false,
  chatDetails: false,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => {
    const authorityKey = fixtures.authority;
    return {
      apiBase: 'http://station.test',
      authorityKey,
      isCurrent: () => authorityKey === fixtures.authority,
    };
  },
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set([
      ...(fixtures.enabled ? ['session-goals'] : []),
      ...(fixtures.chatDetails ? ['chat-workspace'] : []),
    ]),
}));
vi.mock('@kontourai/station-sdk/session-goals', () => ({
  useSessionGoalQuery: () => ({ ...fixtures.query, refetch: fixtures.refetch }),
  useSessionGoalMutation: () => ({
    mutateAsync: fixtures.mutate,
    isPending: fixtures.mutationPending,
  }),
}));

import { SessionGoalControl } from '../components/chat/SessionGoalControl';

const available: SessionGoalRead = {
  state: 'available',
  capability: {
    implementation: 'engine',
    operations: ['read', 'set', 'pause', 'clear'],
    maxObjectiveChars: 4000,
    tokenBudget: 'enforced-by-implementation',
    completion: 'implementation-reported',
    saveState: 'paused',
  },
  goal: {
    objective: 'Finish the migration',
    status: 'paused',
    tokenBudget: 40000,
    tokensUsed: 120,
    timeUsedSeconds: 7,
  },
};

beforeEach(() => {
  fixtures.enabled = true;
  fixtures.chatDetails = false;
  fixtures.authority = 'owner';
  fixtures.mutationPending = false;
  fixtures.query = {
    data: available,
    isFetching: false,
    isPending: false,
    error: null,
  };
  fixtures.mutate.mockReset();
  fixtures.refetch.mockReset();
});
afterEach(() => vi.clearAllMocks());

test('the preview gate removes all goal controls', () => {
  fixtures.enabled = false;
  render(<SessionGoalControl sessionId="session" />);
  expect(screen.queryByRole('region', { name: 'Session goal' })).toBeNull();
  expect(fixtures.mutate).not.toHaveBeenCalled();
});

test('editing uses the shared typed operation and saves paused without a resume action', async () => {
  fixtures.mutate.mockResolvedValue({ state: 'applied', goal: available.goal });
  render(<SessionGoalControl sessionId="session" />);
  expect(screen.getByText(/120 tokens used/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /resume/i })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit goal' }));
  fireEvent.change(screen.getByLabelText('Objective'), {
    target: { value: 'Keep the context useful' },
  });
  fireEvent.change(screen.getByLabelText('Token budget (optional)'), {
    target: { value: '2500' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save paused goal' }));
  await waitFor(() =>
    expect(fixtures.mutate).toHaveBeenCalledExactlyOnceWith({
      operation: 'set',
      objective: 'Keep the context useful',
      tokenBudget: 2500,
    }),
  );
  expect(await screen.findByRole('status')).toHaveProperty(
    'textContent',
    'Goal updated.',
  );
});

test('a goal whose engine reports no token or time figures shows none, never zero, and no save copy without set', () => {
  fixtures.query.data = {
    state: 'available',
    capability: {
      implementation: 'engine',
      operations: ['read', 'pause', 'clear'],
      maxObjectiveChars: 4000,
      tokenBudget: 'unsupported',
      completion: 'implementation-reported',
      saveState: 'paused',
    },
    goal: { objective: 'Ship the parity slice', status: 'active' },
  };
  render(<SessionGoalControl sessionId="session" />);
  const region = screen.getByRole('region', { name: 'Session goal' });
  expect(screen.getByText('Ship the parity slice')).toBeTruthy();
  expect(region.textContent).not.toMatch(/tokens used|token budget|\b0s\b/);
  expect(region.textContent).not.toMatch(/Saves as paused/);
  expect(screen.queryByRole('button', { name: /goal$/ })).toBeNull();
});

test('an uncertain mutation stays visible without retrying', async () => {
  fixtures.mutate.mockResolvedValue({ state: 'indeterminate' });
  render(<SessionGoalControl sessionId="session" />);
  fireEvent.click(screen.getByRole('button', { name: 'More goal actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Clear goal' }));
  expect(await screen.findByRole('status')).toHaveProperty(
    'textContent',
    'Couldn’t confirm the change. Check the current goal before trying again.',
  );
  expect(fixtures.mutate).toHaveBeenCalledTimes(1);
});

test('an authority change retires the captured edit draft', () => {
  const view = render(<SessionGoalControl sessionId="session" />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit goal' }));
  fireEvent.change(screen.getByLabelText('Objective'), {
    target: { value: 'Private unsent draft' },
  });
  fixtures.authority = 'different-owner';
  view.rerender(<SessionGoalControl sessionId="session" />);
  expect(screen.queryByDisplayValue('Private unsent draft')).toBeNull();
  expect(fixtures.mutate).not.toHaveBeenCalled();
});

test('loading and refused observations do not leave actionable stale goal controls', () => {
  fixtures.query = {
    data: undefined,
    isFetching: true,
    isPending: false,
    error: null,
  };
  const view = render(<SessionGoalControl sessionId="session" />);
  expect(screen.queryByRole('button', { name: 'Edit goal' })).toBeNull();
  fixtures.query = {
    data: { state: 'unsupported' },
    isFetching: false,
    isPending: false,
    error: null,
  };
  view.rerender(<SessionGoalControl sessionId="session" />);
  expect(
    screen.getByText('Session goals are not available here.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Clear goal' })).toBeNull();
});

test('a read-only conversation shows the goal with no actions', () => {
  fixtures.query.data = {
    ...available,
    goal: { ...available.goal!, status: 'active' },
  };
  render(<SessionGoalControl sessionId="session" canMutate={false} />);
  expect(screen.getByText('Finish the migration')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: /^(Edit goal|Set goal)$/ }),
  ).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More goal actions' }));
  expect(screen.getByRole('menuitem', { name: 'Refresh goal' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Pause goal' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: 'Clear goal' })).toBeNull();
  expect(fixtures.mutate).not.toHaveBeenCalled();
});

test('with Chat workspace on, the goal uses its words, and the budget names no hardcoded engine', () => {
  fixtures.chatDetails = true;
  fixtures.query.data = {
    ...available,
    goal: {
      ...available.goal!,
      status: 'active',
      tokenBudget: 2_000,
      tokensUsed: 120,
    },
  };
  render(<SessionGoalControl sessionId="session" inInspector />);
  const region = screen.getByRole('region', { name: 'Goal' });
  expect(region.textContent).toContain('The engine enforces the budget.');
  expect(region.textContent).not.toContain('Codex');
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('button', { name: 'Save goal' })).toBeTruthy();
  expect(region.textContent).toContain('Saves as paused.');
});

test('with Chat workspace on, an engine that cannot set a goal draws no Goal at all', () => {
  fixtures.chatDetails = true;
  fixtures.query.data = {
    ...available,
    goal: undefined,
    capability: { ...available.capability, operations: [] },
  } as unknown as SessionGoalRead;
  render(<SessionGoalControl sessionId="session" />);
  expect(screen.queryByRole('region', { name: 'Goal' })).toBeNull();
});

test('with Chat workspace off, an engine that cannot set a goal still shows its Session goal, as on main', () => {
  fixtures.query.data = {
    ...available,
    goal: undefined,
    capability: { ...available.capability, operations: [] },
  } as unknown as SessionGoalRead;
  render(<SessionGoalControl sessionId="session" />);
  expect(screen.getByRole('region', { name: 'Session goal' })).toBeTruthy();
});

/** What the SDK hook answers while it reads the goal again: no data at all. */
const reading = {
  data: undefined,
  isFetching: true,
  isPending: false,
  error: null,
};
const settled = { ...reading, data: available, isFetching: false };

test('a refused save keeps the open editor, its draft and focus through the re-read it causes', async () => {
  fixtures.mutate.mockRejectedValueOnce(new Error('refused'));
  const view = render(<SessionGoalControl sessionId="session" />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit goal' }));
  const objective = screen.getByLabelText('Objective');
  expect(document.activeElement).toBe(objective);
  fireEvent.change(objective, { target: { value: 'Keep this draft' } });
  const save = screen.getByRole('button', { name: 'Save paused goal' });
  save.focus();
  fireEvent.click(save);
  await screen.findByText(/Couldn’t confirm the change/);

  fixtures.query = reading;
  view.rerender(<SessionGoalControl sessionId="session" />);
  // The same nodes, not a second editor holding the same text.
  expect(screen.getByLabelText('Objective')).toBe(objective);
  expect(screen.getByRole('button', { name: 'Save paused goal' })).toBe(save);
  expect(document.activeElement).toBe(save);
  expect(save.getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(save);
  expect(fixtures.mutate).toHaveBeenCalledTimes(1);

  fixtures.query = settled;
  view.rerender(<SessionGoalControl sessionId="session" />);
  expect(screen.getByText('Current goal: Finish the migration')).toBeTruthy();
  fixtures.mutate.mockResolvedValueOnce({ state: 'applied' });
  fireEvent.click(save);
  await screen.findByText('Goal updated.');
  expect(fixtures.mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({ objective: 'Keep this draft' }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Edit goal' }),
  );
});

test('an editor open over a failed or withdrawn goal read cannot save, and keeps the draft', () => {
  const view = render(<SessionGoalControl sessionId="session" />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit goal' }));
  fireEvent.change(screen.getByLabelText('Objective'), {
    target: { value: 'Keep this draft' },
  });
  for (const query of [
    { ...settled, data: undefined, error: new Error('refused') },
    { ...settled, data: { state: 'unsupported' as const } },
  ]) {
    fixtures.query = query;
    view.rerender(<SessionGoalControl sessionId="session" />);
    expect(screen.getByDisplayValue('Keep this draft')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save paused goal' }));
  }
  expect(fixtures.mutate).not.toHaveBeenCalled();
});

test('Cancel drops the message about the abandoned draft and returns focus to Edit goal', async () => {
  fixtures.mutate.mockResolvedValue({ state: 'indeterminate' });
  render(<SessionGoalControl sessionId="session" />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit goal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save paused goal' }));
  await screen.findByText(/Couldn’t confirm the change/);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('status')).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole('button', { name: 'Edit goal' }),
  );
});

test('a save that settles after the reader moved on leaves their focus alone', async () => {
  let settle!: (result: unknown) => void;
  fixtures.mutate.mockReturnValue(new Promise((done) => (settle = done)));
  render(
    <>
      <SessionGoalControl sessionId="session" />
      <input aria-label="Message" />
    </>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit goal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save paused goal' }));
  const message = screen.getByLabelText('Message');
  message.focus();
  settle({ state: 'applied' });
  await screen.findByText('Goal updated.');
  expect(document.activeElement).toBe(message);
});
