// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationWorkStateProvider } from '../components/chat-dock/useConversationWorkState';
import { SettledConversationFooter } from '../components/conversation/SettledConversationNotes';

/**
 * #5105 (review 4, finding 10): the settled footer's "when its pull requests
 * merged" follows the previews as they are now, through the real work-state
 * provider and the real footer. The host answers as the route does: it
 * carries `autoSettled` only while both previews are on.
 */
const host = vi.hoisted(() => ({
  previews: new Set<string>(),
  settledAt: '',
  /** The Station holds an automatic mark for the chat. */
  marked: true,
  reads: 0,
  scope: {
    apiBase: 'http://localhost',
    authorityKey: 'owner',
    isCurrent: () => true,
  },
}));

vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  getConversationWorkState: vi.fn(async () => {
    host.reads += 1;
    return host.previews.has('conversation-resolution')
      ? {
          settled: { 'chat-1': host.settledAt },
          hidden: {},
          ...(host.previews.has('settle-when-done')
            ? {
                autoSettled: host.marked ? { 'chat-1': host.settledAt } : {},
              }
            : {}),
        }
      : null;
  }),
}));
vi.mock('../hooks/useGraduatedFeature', () => ({
  // An older Station lists the preview; absent from the set is its off choice.
  useGraduatedFeature: (id: string) =>
    id !== 'conversation-resolution' || host.previews.has(id),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(host.previews),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost' }),
  useHostRequestAuthorityScope: () => host.scope,
}));

function mount() {
  const client = new QueryClient({
    // A read stays fresh, as in the app: only an asked-for read is made.
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <ConversationWorkStateProvider>
        <SettledConversationFooter conversationId="chat-1" />
      </ConversationWorkStateProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    /** A preview was switched in Settings: the app renders again. */
    previewsChanged: () => view.rerender(tree()),
    footer: () =>
      view.container.querySelector('.settled-conversation-footer')?.textContent,
  };
}

const AUTOMATIC = 'Settled 2h ago when its pull requests merged·Reopen';
const BY_HAND = 'Settled 2h ago·Reopen';

beforeEach(() => {
  host.previews = new Set(['conversation-resolution', 'settle-when-done']);
  host.settledAt = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
  host.marked = true;
  host.reads = 0;
});
afterEach(cleanup);

describe('the settled footer follows the previews as they are now', () => {
  it('with both previews on, a chat the Station settled says so', async () => {
    const view = mount();
    await waitFor(() => expect(view.footer()).toBe(AUTOMATIC));
  });

  // Review 6: a chat settled by hand has no automatic mark on the Station,
  // whatever its settled time is.
  it('with both previews on, a chat the read carries no automatic mark for has the ordinary footer', async () => {
    host.marked = false;
    const view = mount();
    await waitFor(() => expect(view.footer()).toBe(BY_HAND));
  });

  it('the settle preview switched off: the wording goes at once, before any read, and the work state is read again', async () => {
    const view = mount();
    await waitFor(() => expect(view.footer()).toBe(AUTOMATIC));
    const reads = host.reads;

    host.previews = new Set(['conversation-resolution']);
    view.previewsChanged();
    // The cached read still carries the mark; the footer does not show it.
    expect(view.footer()).toBe(BY_HAND);
    await waitFor(() => expect(host.reads).toBe(reads + 1));
    expect(view.footer()).toBe(BY_HAND);
    expect(screen.getByRole('button', { name: 'Reopen' })).not.toBeNull();
  });

  it('switched on again: the work state is read again and the wording returns', async () => {
    host.previews = new Set(['conversation-resolution']);
    const view = mount();
    await waitFor(() => expect(view.footer()).toBe(BY_HAND));
    const reads = host.reads;

    host.previews = new Set(['conversation-resolution', 'settle-when-done']);
    view.previewsChanged();
    await waitFor(() => expect(host.reads).toBe(reads + 1));
    await waitFor(() => expect(view.footer()).toBe(AUTOMATIC));
  });

  it('a render with the previews unchanged reads nothing again', async () => {
    const view = mount();
    await waitFor(() => expect(view.footer()).toBe(AUTOMATIC));
    const reads = host.reads;
    view.previewsChanged();
    view.previewsChanged();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.reads).toBe(reads);
  });
});
