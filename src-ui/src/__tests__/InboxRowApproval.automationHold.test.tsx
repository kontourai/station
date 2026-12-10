/** @vitest-environment jsdom */

/**
 * #5869: an approval's inbox row shows the untrusted-content marker when its
 * chat is one an automation rule started and the chat is marked, read from
 * that chat's own Session.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import InboxRowApproval from '../components/chat-dock/InboxRowApproval';

const hold = vi.hoisted(() => ({ held: false, reads: [] as string[] }));
const scope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'host',
  isCurrent: () => true,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../components/attention/ExactRequestInline', () => ({
  ExactRequestInline: () => <div>Approval controls</div>,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchAttention: async () => ({
    items: [
      {
        kind: 'approval',
        requestReference: {
          threadId: 'session-1',
          requestId: 'request-1',
          requestEventId: 'event-1',
        },
      },
    ],
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  readSessionAutomationHold: async (_apiBase: string, sessionId: string) => {
    hold.reads.push(sessionId);
    return { ruleStarted: hold.held, held: hold.held };
  },
}));

afterEach(() => {
  cleanup();
  hold.held = false;
  hold.reads = [];
});

function mount() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <InboxRowApproval threadId="session-1" />
    </QueryClientProvider>,
  );
}

test('a held chat’s approval row carries the marker', async () => {
  hold.held = true;
  mount();
  expect(await screen.findByText('Approval controls')).toBeTruthy();
  expect(await screen.findByTestId('automation-untrusted-marker')).toBeTruthy();
  expect(hold.reads).toEqual(['session-1']);
});

test('any other chat’s approval row has none', async () => {
  mount();
  expect(await screen.findByText('Approval controls')).toBeTruthy();
  await waitFor(() => expect(hold.reads).toEqual(['session-1']));
  expect(screen.queryByTestId('automation-untrusted-marker')).toBeNull();
});
