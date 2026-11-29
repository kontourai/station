// @vitest-environment jsdom

/**
 * The chat's Agents sheet: the Agents pane, in the shared dialog surface, for
 * the chat's own Station. Opening a subagent covers the chat, which ends the
 * sheet's job. The pane itself is covered by its own tests; here it is a
 * stand-in that records the Station it was given.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushHistoryTraversals } from '../../../__tests__/fixtures/history-traversals';
import type { StationConnection } from '../../../connections/station-connection';
import { ChildChatCoveredContext } from '../../chat-dock/ChildChatNavigationContext';
import { conversationConnection } from '../../conversation/__tests__/fixtures';

const paneStations: (StationConnection | undefined)[] = [];
vi.mock('../../../workspace-panes/AgentsWorkspacePane', () => ({
  AgentsWorkspacePane: ({ station }: { station?: StationConnection }) => {
    paneStations.push(station);
    return <p>Agents pane for {station?.stationName ?? 'this host'}</p>;
  },
}));

import { ChatAgentsSheet } from '../ChatAgentsSheet';

beforeEach(() => {
  paneStations.length = 0;
  window.history.replaceState({}, '', '/agents-sheet-test');
});

afterEach(async () => {
  cleanup();
  await flushHistoryTraversals();
});

test('opens an "Agents" dialog holding the pane for the chat’s Station', async () => {
  const station = conversationConnection('relay');
  const onClose = vi.fn();
  render(<ChatAgentsSheet station={station} onClose={onClose} />);
  const dialog = screen.getByRole('dialog', { name: 'Agents' });
  // The pane is lazy: its chunk lands inside the dialog.
  expect(await screen.findByText('Agents pane for Receiver')).toBeTruthy();
  expect(dialog.contains(screen.getByText('Agents pane for Receiver'))).toBe(
    true,
  );
  expect(paneStations.at(-1)).toBe(station);
  act(() => screen.getByRole('button', { name: 'Close agents' }).click());
  expect(onClose).toHaveBeenCalledOnce();
});

test('closes itself once a subagent covers the chat', async () => {
  const onClose = vi.fn();
  const sheet = (covered: boolean) => (
    <ChildChatCoveredContext.Provider value={covered}>
      <ChatAgentsSheet onClose={onClose} />
    </ChildChatCoveredContext.Provider>
  );
  const { rerender } = render(sheet(false));
  await screen.findByText('Agents pane for this host');
  expect(onClose).not.toHaveBeenCalled();
  rerender(sheet(true));
  expect(onClose).toHaveBeenCalledOnce();
});
