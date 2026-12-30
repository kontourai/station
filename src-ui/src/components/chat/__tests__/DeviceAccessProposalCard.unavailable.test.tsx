// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

// The card's lazy chunk cannot load (an offline reload, a stale deploy).
vi.mock('../DeviceAccessProposalActions', () => {
  throw new Error('chunk failed to load');
});

import { ConversationConnectionProvider } from '../../conversation/ConversationConnectionContext';
import { DeviceAccessProposalCard } from '../DeviceAccessProposalCard';

const SCOPE = {
  apiBase: 'http://device-approval.test',
  authorityKey: 'operator',
  isCurrent: () => true,
};

afterEach(cleanup);

test('a chat that cannot decide still says where to decide the request while the card loads and when it cannot load', async () => {
  // The boundary's caught error is expected here; keep the log quiet.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  render(
    <ConversationConnectionProvider
      value={{
        apiBase: SCOPE.apiBase,
        requestScope: SCOPE,
        record: { readOnly: true },
      }}
    >
      <DeviceAccessProposalCard id="device-1" />
    </ConversationConnectionProvider>,
  );
  const sentence =
    'Open the chat on this Station to decide the device access request.';
  // While the chunk is in flight.
  expect(screen.getByText(sentence)).toBeTruthy();
  // After it fails: still the sentence, not the generic "Couldn't load" row.
  await act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(screen.getByText(sentence)).toBeTruthy();
  expect(screen.queryByText(/couldn.t load/i)).toBeNull();
});
