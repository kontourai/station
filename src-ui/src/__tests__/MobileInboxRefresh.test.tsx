/** @vitest-environment jsdom */
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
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
  onlineManager.setOnline(true);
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

  it('a search over held chats distinguishes no matches from a load error', () => {
    render(true);
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'harbor' },
    });
    expect(screen.getByText('No chats match “harbor”')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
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

  it('offline with nothing on screen the list says nothing of its own', () => {
    onlineManager.setOnline(false);
    render(true, { tasks: [], heldSince: Date.parse('2026-08-17T16:52:00Z') });
    expect(document.querySelector('.held-read-note')).toBeNull();
    expect(screen.queryByText('No chats yet')).toBeNull();
  });

  it('a refresh that failed is said once, in the list: the toolbar status stays empty', () => {
    render(true, { phase: 'failed' });
    const status = document.querySelector('.list-refresh__status');
    expect(status).not.toBeNull();
    expect(status?.textContent).toBe('');
    expect(document.querySelector('.list-refresh__pill')).toBeNull();
  });

  it('offline with rows held the first heading says how old they are', () => {
    onlineManager.setOnline(false);
    render(true, { heldSince: Date.parse('2026-08-17T16:52:00Z') });
    const notes = document.querySelectorAll('.held-read-note');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toMatch(/^As of /);
    expect(
      notes[0]?.closest('.chat-dock-inbox__section-header'),
    ).not.toBeNull();
  });
});
