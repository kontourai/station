// @vitest-environment jsdom

import type {
  ConversationPullRequestLinkObservation,
  PullRequestLinkIdentity,
} from '@kontourai/station-contracts/conversation-pull-request-links';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { stationQueryDefaults } from '../../../lib/queryDefaults';

/**
 * #6604: a chat's pull request links are one shared cache entry. Mounting
 * more of its consumers reads that entry instead of the server, a link or
 * unlink refreshes every consumer at once, and a status the server's poller
 * has refreshed reaches the screen on one poll, however many consumers are up.
 */

vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'k',
    isCurrent: () => true,
  }),
}));

/** The server's view of chat `c1`: its links and each one's last status. */
const server = vi.hoisted(() => ({
  links: [] as Array<{ ref: string; state: string }>,
}));
const getLinks = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/conversation-pull-request-links', () => ({
  getConversationPullRequestLinks: (...args: unknown[]) => getLinks(...args),
  linkConversationPullRequest: vi.fn(
    async (_base: string, _id: string, identity: PullRequestLinkIdentity) => {
      server.links.push({ ref: identity.ref, state: 'OPEN' });
      return {};
    },
  ),
  unlinkConversationPullRequest: vi.fn(
    async (_base: string, _id: string, identity: PullRequestLinkIdentity) => {
      server.links = server.links.filter((link) => link.ref !== identity.ref);
      return {};
    },
  ),
}));

import { PullRequestLinkState } from '../../chat/ChatLinkChip';
import {
  CONVERSATION_PULL_REQUEST_LINKS_REFETCH_MS,
  CONVERSATION_PULL_REQUEST_LINKS_STALE_MS,
  useConversationPullRequestLinks,
} from '../useConversationPullRequestLinks';

const EPOCH = new Date('2026-12-01T12:00:00Z');
const identity = (ref: string): PullRequestLinkIdentity => ({
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'team', name: 'repo' },
  ref,
});

function readServer() {
  return {
    conversationId: 'c1',
    observedAt: new Date().toISOString(),
    links: server.links.map(
      (link): ConversationPullRequestLinkObservation => ({
        ...identity(link.ref),
        source: 'explicit',
        observedAt: new Date().toISOString(),
        status: {
          state: 'current',
          title: `PR ${link.ref}`,
          pullRequestState: link.state,
        },
      }),
    ),
  };
}

let mutate: ReturnType<typeof useConversationPullRequestLinks>['mutate'];

/** One consumer of the hook, showing what it read. */
function Consumer({ name }: { name: string }) {
  const { links, mutate: write } = useConversationPullRequestLinks('c1');
  mutate = write;
  const shown = links.data?.links
    .map((link) =>
      link.status.state === 'current'
        ? `${link.ref}:${link.status.pullRequestState}`
        : link.ref,
    )
    .join(',');
  return <output aria-label={name}>{shown ?? 'loading'}</output>;
}

/** The pull requests pane, a session's Details and its inspector, and a chip. */
function Consumers({ chip = true }: { chip?: boolean }) {
  return (
    <>
      <Consumer name="pane" />
      <Consumer name="details" />
      <Consumer name="inspector" />
      {chip ? (
        <PullRequestLinkState
          conversationId="c1"
          host="github.com"
          owner="team"
          repository="repo"
          pullRequestRef="7"
        />
      ) : null}
    </>
  );
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const shown = (name: string) => screen.getByLabelText(name).textContent;

let client: QueryClient;
beforeEach(() => {
  vi.useFakeTimers({ now: EPOCH });
  server.links = [{ ref: '7', state: 'OPEN' }];
  getLinks.mockReset();
  getLinks.mockImplementation(async () => readServer());
  // The production client's defaults (no mount refetch, 5-minute staleTime),
  // so the hook's own options are what the tests prove.
  client = new QueryClient({
    defaultOptions: { queries: stationQueryDefaults() },
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
});

const renderConsumers = (chip?: boolean) =>
  render(
    <QueryClientProvider client={client}>
      <Consumers chip={chip} />
    </QueryClientProvider>,
  );

describe('conversation pull request links cache', () => {
  test('several consumers of one chat, mounted and remounted within the stale window, issue one read', async () => {
    const first = renderConsumers();
    await advance(0);
    expect(shown('pane')).toBe('7:OPEN');
    expect(shown('details')).toBe('7:OPEN');
    expect(shown('inspector')).toBe('7:OPEN');
    expect(screen.getByText('Open')).toBeTruthy();
    expect(getLinks).toHaveBeenCalledTimes(1);

    // A hover card or a pane opening again inside the window reads the cache.
    first.unmount();
    await advance(CONVERSATION_PULL_REQUEST_LINKS_STALE_MS - 1_000);
    renderConsumers();
    await advance(0);
    expect(shown('pane')).toBe('7:OPEN');
    expect(getLinks).toHaveBeenCalledTimes(1);
  });

  test('a mount after the stale window reads once more, for all its consumers', async () => {
    const first = renderConsumers(false);
    await advance(0);
    first.unmount();
    await advance(CONVERSATION_PULL_REQUEST_LINKS_STALE_MS + 1_000);
    renderConsumers(false);
    await advance(0);
    expect(getLinks).toHaveBeenCalledTimes(2);
  });

  test('linking refreshes every consumer at once, without waiting out the stale window', async () => {
    renderConsumers(false);
    await advance(0);
    expect(getLinks).toHaveBeenCalledTimes(1);

    let linked = false;
    await act(async () => {
      linked = await mutate('link', identity('9'));
    });
    await advance(0);
    expect(linked).toBe(true);
    expect(getLinks).toHaveBeenCalledTimes(2);
    expect(shown('pane')).toBe('7:OPEN,9:OPEN');
    expect(shown('details')).toBe('7:OPEN,9:OPEN');
    expect(shown('inspector')).toBe('7:OPEN,9:OPEN');
  });

  test('unlinking refreshes every consumer at once, without waiting out the stale window', async () => {
    renderConsumers(false);
    await advance(0);

    await act(async () => {
      await mutate('unlink', identity('7'));
    });
    await advance(0);
    expect(getLinks).toHaveBeenCalledTimes(2);
    expect(shown('pane')).toBe('');
    expect(shown('details')).toBe('');
    expect(shown('inspector')).toBe('');
  });

  test('a status the server refreshed reaches every consumer on one poll per interval', async () => {
    renderConsumers();
    await advance(0);
    expect(screen.getByText('Open')).toBeTruthy();

    // The feedback poller observed the merge; nothing pushes it to the page.
    server.links = [{ ref: '7', state: 'MERGED' }];
    await advance(CONVERSATION_PULL_REQUEST_LINKS_REFETCH_MS);
    // The poll's response and its batched notification land just after.
    await advance(100);
    expect(getLinks).toHaveBeenCalledTimes(2);
    expect(shown('pane')).toBe('7:MERGED');
    expect(shown('details')).toBe('7:MERGED');
    expect(shown('inspector')).toBe('7:MERGED');
    expect(screen.getByText('Merged')).toBeTruthy();

    await advance(CONVERSATION_PULL_REQUEST_LINKS_REFETCH_MS);
    expect(getLinks).toHaveBeenCalledTimes(3);
  });

  test('consumers mounted at different moments still poll once per interval', async () => {
    const view = (late: boolean) => (
      <QueryClientProvider client={client}>
        <Consumer name="pane" />
        {late ? <Consumer name="hover" /> : null}
      </QueryClientProvider>
    );
    const { rerender } = render(view(false));
    await advance(0);
    // A second consumer opens 20s later, inside the stale window.
    await advance(20_000);
    rerender(view(true));
    await advance(0);
    expect(shown('hover')).toBe('7:OPEN');
    expect(getLinks).toHaveBeenCalledTimes(1);

    // Its own interval would fire 20s after the first one's; it does not.
    await advance(CONVERSATION_PULL_REQUEST_LINKS_REFETCH_MS * 3);
    expect(getLinks).toHaveBeenCalledTimes(4);
  });
});
