/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileInboxPanel } from '../components/chat-dock/MobileInboxPanel';
import type { ListRefresh } from '../components/refresh/ListRefresh';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

/**
 * The phone's inbox asks again in three places: the sheet's overflow menu
 * ("Refresh chats"), the pull-to-refresh gesture and the held note's Refresh.
 * All three take eligibility from the one shared decision, so a refusal that
 * asking again cannot change offers none of them, and a transport failure
 * offers all three.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function render(
  retryable: boolean,
  options: {
    tasks?: never[];
    heldSince?: number;
    phase?: ListRefresh['phase'];
  } = {},
) {
  const run = vi.fn();
  const refresh = {
    run,
    phase: options.phase ?? 'idle',
    recovering: false,
  } as ListRefresh;
  renderWithIsolatedConnections(
    <QueryClientProvider client={new QueryClient()}>
      <MobileInboxPanel
        open
        heldSince={options.heldSince}
        tasks={
          options.tasks ?? [
            {
              id: 'chat:one',
              kind: 'chat',
              kindLabel: 'Direct chat',
              title: 'A chat',
              projectLabel: 'Project',
              agentLabel: 'Agent',
              status: 'idle',
              chatSessionId: 'one',
              updatedAt: Date.parse('2026-08-18T11:00:00Z'),
            } as never,
          ]
        }
        activeChatSessionId={null}
        triggerRef={createRef<HTMLButtonElement>()}
        onClose={vi.fn()}
        onFocusChat={vi.fn()}
        onOpenConversation={vi.fn()}
        onOpenSession={vi.fn()}
        now={Date.parse('2026-08-18T12:00:00Z')}
        loadError
        retryable={retryable}
        refresh={refresh}
      />
    </QueryClientProvider>,
  );
  return run;
}

async function openOverflow() {
  fireEvent.click(screen.getByRole('button', { name: 'Actions for Chats' }));
  return screen.findAllByRole('menuitem');
}

describe('the phone inbox asks again only when that can help', () => {
  it('a transport failure offers the overflow Refresh, the pull gesture and the held Refresh', async () => {
    const run = render(true);
    const items = await openOverflow();
    expect(items.map((item) => item.textContent)).toContain('Refresh chats');
    expect(document.querySelector('.list-refresh__pull')).not.toBeNull();
    const note = document.querySelector('.held-read-note') as HTMLElement;
    expect(within(note).getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it('a refusal offers none of the three', async () => {
    render(false);
    const items = await openOverflow();
    expect(items.map((item) => item.textContent)).not.toContain(
      'Refresh chats',
    );
    expect(document.querySelector('.list-refresh__pull')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  });

  it('offline with nothing on screen says exactly "Offline", with no time', () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    render(true, { tasks: [], heldSince: Date.parse('2026-08-17T16:52:00Z') });
    expect(document.querySelector('.held-read-note')?.textContent).toBe(
      'Offline',
    );
  });

  it('a refresh that failed is said once, in the list: the toolbar status stays empty', () => {
    render(true, { phase: 'failed' });
    const status = document.querySelector('.list-refresh__status');
    expect(status).not.toBeNull();
    expect(status?.textContent).toBe('');
    expect(document.querySelector('.list-refresh__pill')).toBeNull();
  });

  it('offline with rows held says Offline with the time they are from', () => {
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    render(true, { heldSince: Date.parse('2026-08-17T16:52:00Z') });
    expect(document.querySelector('.held-read-note')?.textContent).toMatch(
      /^Offline · from /,
    );
  });
});
