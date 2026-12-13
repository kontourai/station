/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  availability: undefined as undefined | { hasBuilderRun: boolean },
  removeView: vi.fn(),
  removeOptions: null as null | { onSuccess?: () => void },
  setProject: vi.fn(),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useBoardAvailabilityQuery: () => ({ data: hoisted.availability }),
  useDeleteProjectLayoutMutation: (
    _slug: string,
    options?: { onSuccess?: () => void },
  ) => {
    hoisted.removeOptions = options ?? null;
    return { mutate: hoisted.removeView, isPending: false, isError: false };
  },
}));

vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ setProject: hoisted.setProject }),
}));

const consoleBoardView = vi.fn((_props: unknown) => (
  <div>Canonical console board</div>
));

vi.mock('../views/ConsoleBoardView', () => ({
  ConsoleBoardView: (props: unknown) => consoleBoardView(props),
}));

import { SessionBoardLayout } from '../components/session/SessionBoardLayout';

beforeEach(() => {
  hoisted.availability = undefined;
  hoisted.removeView.mockClear();
  hoisted.setProject.mockClear();
  consoleBoardView.mockClear();
});

test('adapts the published Console board view instead of re-implementing it', () => {
  render(
    <SessionBoardLayout
      projectSlug="demo"
      layoutSlug="session-board"
      config={{}}
    />,
  );

  expect(screen.getByText('Canonical console board')).toBeTruthy();
  expect(consoleBoardView).toHaveBeenCalledWith(
    expect.objectContaining({ projectSlug: 'demo', requireBuilderRun: false }),
  );
});

test('with no Builder run the view shows only its notice: no board is mounted under it', () => {
  hoisted.availability = { hasBuilderRun: false };
  render(
    <SessionBoardLayout
      projectSlug="demo"
      layoutSlug="session-board"
      config={{}}
    />,
  );

  // One state, one look: the board (and its own empty card) is not mounted.
  expect(screen.queryByText('Canonical console board')).toBeNull();
  expect(consoleBoardView).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Remove view' })).toBeTruthy();
});

test('an existing view says "Needs a Builder run" and removes itself back to the project', () => {
  hoisted.availability = { hasBuilderRun: false };
  render(
    <SessionBoardLayout
      projectSlug="demo"
      layoutSlug="session-board"
      config={{}}
    />,
  );

  expect(screen.getByText('Needs a Builder run')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove view' }));
  expect(hoisted.removeView).toHaveBeenCalledWith('session-board');

  // Once the view is gone the person lands on the project, not a dead route.
  hoisted.removeOptions?.onSuccess?.();
  expect(hoisted.setProject).toHaveBeenCalledWith('demo');
});

test('a project with a Builder run shows its board with no notice', () => {
  hoisted.availability = { hasBuilderRun: true };
  render(
    <SessionBoardLayout
      projectSlug="demo"
      layoutSlug="session-board"
      config={{}}
    />,
  );

  expect(screen.getByText('Canonical console board')).toBeTruthy();
  expect(screen.queryByText('Needs a Builder run')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove view' })).toBeNull();
});
