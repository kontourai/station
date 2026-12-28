/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render as renderInDom,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { AnswerDetailsContext } from '../../chat-dock/answerDetails';

const mocks = vi.hoisted(() => ({
  useProjectQuery: vi.fn(),
  openBasis: vi.fn(),
  authority: {
    apiBase: 'http://station.test',
    authorityKey: 'authority-a',
    isCurrent: () => true,
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useProjectQuery: mocks.useProjectQuery,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => mocks.authority,
}));
vi.mock('../../../workspace-panes/BasisPaneLauncher', () => ({
  useBasisPaneLauncher: () => ({ openBasis: mocks.openBasis, fallback: null }),
}));
function render(ui: ReactNode) {
  return renderInDom(
    <QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>,
  );
}

const { ConnectedAnswerBasisAffordance } = await import(
  '../ConnectedAnswerBasisAffordance'
);

describe('ConnectedAnswerBasisAffordance', () => {
  beforeEach(() => {
    mocks.useProjectQuery.mockReset();
    mocks.openBasis.mockReset();
  });

  test('in the dock, the chip opens Details › Work at its answer and no Pane', async () => {
    mocks.useProjectQuery.mockReturnValue({
      data: { id: 'project-canonical-id', slug: 'project-route-slug' },
    });
    const openAnswerDetails = vi.fn(() => true);
    render(
      <AnswerDetailsContext.Provider value={openAnswerDetails}>
        <ConnectedAnswerBasisAffordance
          projectSlug="project-route-slug"
          chatStoreId="chat-a"
          sessionId="agent:1792425046978"
          turnId="turn-a"
        />
      </AnswerDetailsContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /^Basis/ }));
    await waitFor(() => expect(openAnswerDetails).toHaveBeenCalledTimes(1));
    expect(openAnswerDetails).toHaveBeenCalledWith(
      {
        chatStoreId: 'chat-a',
        sessionId: 'agent:1792425046978',
        turnId: 'turn-a',
      },
      expect.any(HTMLButtonElement),
    );
    expect(mocks.openBasis).not.toHaveBeenCalled();
  });

  test('an answer the dock does not show opens the Basis pane for its canonical Project', async () => {
    mocks.useProjectQuery.mockReturnValue({
      data: { id: 'project-canonical-id', slug: 'project-route-slug' },
    });
    render(
      <ConnectedAnswerBasisAffordance
        projectSlug="project-route-slug"
        sessionId="agent:1792425046978"
        turnId="turn-a"
      />,
    );
    expect(mocks.useProjectQuery).toHaveBeenLastCalledWith(
      'project-route-slug',
      expect.objectContaining({ enabled: false }),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Basis/ }));
    await waitFor(() =>
      expect(mocks.useProjectQuery).toHaveBeenLastCalledWith(
        'project-route-slug',
        expect.objectContaining({ enabled: true }),
      ),
    );
    await waitFor(() => expect(mocks.openBasis).toHaveBeenCalledTimes(1));
    const [instance, inventory] = mocks.openBasis.mock.calls[0]!;
    expect(JSON.stringify(instance)).toContain('project-canonical-id');
    expect(JSON.stringify(instance)).not.toContain('project-route-slug');
    expect(inventory).toMatchObject({
      kind: 'session-inventory',
      initialScope: {
        kind: 'current-answer',
        sessionId: 'agent:1792425046978',
        turnId: 'turn-a',
      },
    });
  });

  test('settles into the responsive fallback when the canonical Project id is unavailable', async () => {
    // An answer can outlive the dock host that rendered it. That path must
    // retain the exact answer scope in a local fallback, rather than opening
    // an arbitrary host or requiring another click.
    mocks.useProjectQuery.mockReturnValue({
      data: undefined,
      isLoading: false,
      isFetching: false,
    });
    render(
      <ConnectedAnswerBasisAffordance
        projectSlug="project-route-slug"
        sessionId="agent:1792425046978"
        turnId="turn-a"
      />,
    );
    expect(mocks.useProjectQuery).toHaveBeenLastCalledWith(
      'project-route-slug',
      expect.objectContaining({ enabled: false }),
    );
    fireEvent.click(screen.getByRole('button', { name: /^Basis/ }));
    await waitFor(() =>
      expect(mocks.useProjectQuery).toHaveBeenLastCalledWith(
        'project-route-slug',
        expect.objectContaining({ enabled: true }),
      ),
    );
    expect(mocks.openBasis).toHaveBeenCalledWith(
      null,
      expect.objectContaining({
        kind: 'session-inventory',
        initialScope: expect.objectContaining({ turnId: 'turn-a' }),
      }),
      expect.any(HTMLButtonElement),
    );
  });
});
