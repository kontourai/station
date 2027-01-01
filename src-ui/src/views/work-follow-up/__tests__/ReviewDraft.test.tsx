// @vitest-environment jsdom
import type { WorkReviewSelection } from '@kontourai/station-contracts/work-review';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UserMessageActionsMenu } from '../../../components/chat/TurnActionsMenu';
import ReviewDraft from '../ReviewDraft';

const copy = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock('../../../lib/clipboard', () => ({ copyToClipboard: copy }));
const flags = vi.hoisted(() => new Set<string>());
const host = vi.hoisted(() => ({
  apiBase: 'https://first.example',
  authorityKey: 'first',
  isCurrent: () => true,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => flags,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({ ...host }),
}));

const current = {
  order: 'oldest-first',
  scope: 'all',
  trigger: 'manual',
  coordinator: 'coordinate',
  reviewer: 'evidence-review',
  destination: 'plan',
  presentation: 'grouped',
};
const saved = { current, revision: 'one', previous: null };
beforeEach(() => {
  flags.add('work-follow-up');
  setClientCredentialResolver(() => ({
    origin: host.apiBase,
    requestAuthority: host,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
  host.authorityKey = 'first';
});

function open(
  responses: (
    | typeof saved
    | number
    | null
    | { current: null; previous: null; revision: null }
    | WorkReviewSelection
  )[],
  message?: string,
  inline = false,
) {
  const calls: unknown[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push([url, init?.body ? JSON.parse(String(init.body)) : null]);
    const response = responses.shift();
    if (response === undefined) throw new Error('Unexpected request');
    if (typeof response === 'number')
      return Response.json({ success: false }, { status: response });
    return Response.json({ success: true, data: response });
  });
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      {message ? (
        <UserMessageActionsMenu inline={inline} reviewMessage={message} />
      ) : (
        <ReviewDraft onClose={() => {}} />
      )}
    </QueryClientProvider>
  );
  const view = render(tree());
  if (message) {
    if (!inline)
      fireEvent.click(
        screen.getByRole('button', { name: 'More message actions' }),
      );
    fireEvent.click(
      screen.getByRole(inline ? 'button' : 'menuitem', {
        name: 'Draft review…',
      }),
    );
  }
  return { calls, refresh: () => view.rerender(tree()) };
}
const url =
  'https://first.example/api/pull-request-feedback/work-map/review-draft';
const press = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name }));
test('a message proposes three edits without sending private text or probing missing evidence', async () => {
  const draft = {
    ...current,
    order: 'customer-impact',
    scope: 'exclude-tooling',
    trigger: 'monday',
  };
  const { calls } = open(
    [saved, { ...saved, current: draft }],
    'Put customer-impacting blockers first, leave out internal tooling and show it to me every Monday. Confidential release.',
  );
  await press('Review changes');
  expect(
    await screen.findByText(/How should we identify customer impact/),
  ).toBeTruthy();
  expect(screen.getByText(/Neither is ranked/)).toBeTruthy();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  await press('Example, Two releases');
  fireEvent.click(
    await screen.findByRole('menuitemradio', { name: 'Blocked access' }),
  );
  expect(screen.getByText(/Project access missing/)).toBeTruthy();
  await press('Example, Blocked access');
  fireEvent.click(
    await screen.findByRole('menuitemradio', { name: 'Nothing to do' }),
  );
  expect(screen.getByText(/Nothing to follow up/)).toBeTruthy();
  expect(calls).toEqual([[url, null]]);
  await press('Save inactive');
  expect(await screen.findByText(/Saved privately/)).toBeTruthy();
  expect(calls).toEqual([
    [url, null],
    [url, { expectedRevision: 'one', draft }],
  ]);
});
test('a phone reviewer edit survives interruption and compares a competing edit without losing its other choices', async () => {
  const latest = {
    ...saved,
    revision: 'two',
    current: { ...current, destination: 'chat', reviewer: 'none' },
  };
  const draft = { ...latest.current, reviewer: 'release-review' };
  const { calls } = open(
    [saved, 503, 409, latest, { ...saved, current: draft }],
    'Use the release reviewer',
    true,
  );
  await press('Review changes');
  await press('Save inactive');
  expect(await screen.findByText('Save unconfirmed')).toBeTruthy();
  await press('Save inactive');
  await press('Compare latest');
  expect(
    await screen.findByText(/No reviewer → Release review Skill/),
  ).toBeTruthy();
  expect(calls).toHaveLength(4);
  expect(calls[1]).toEqual(calls[2]);
  await press('Save inactive');
  await waitFor(() =>
    expect(calls[4]).toEqual([url, { expectedRevision: 'two', draft }]),
  );
});
test('disabled preview and changed Station keep a saved review out of the next authority', async () => {
  flags.clear();
  const disabled = open([]);
  expect(disabled.calls).toHaveLength(0);
  cleanup();
  flags.add('work-follow-up');
  const { calls, refresh } = open([saved]);
  expect(
    await screen.findByRole('button', {
      name: 'Reviewer, Evidence review Skill',
    }),
  ).toBeTruthy();
  host.authorityKey = 'second';
  refresh();
  expect(
    screen.queryByRole('button', { name: 'Reviewer, Evidence review Skill' }),
  ).toBeNull();
  expect(calls).toEqual([[url, null]]);
});

test('copying a ranking and view leaves local choices private and works in another chat', async () => {
  const { calls } = open(
    [saved],
    'Keep this private and share only my ranking and view.',
  );
  await press('Copy ranking and view');
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
  expect(copy.mock.calls).toEqual([
    ['Oldest block first. Show results in the Project plan.'],
  ]);
  expect(calls).toEqual([[url, null]]);
  cleanup();
  const recipient = {
    ...current,
    order: 'downstream-impact',
    destination: 'chat',
    trigger: 'friday',
    reviewer: 'none',
  };
  const next = open([{ ...saved, current: recipient }], copy.mock.calls[0][0]);
  await press('Review changes');
  expect(
    screen.getByText(/Most waiting chats first → Oldest block first/),
  ).toBeTruthy();
  expect(screen.getByText(/Chat → Project plan/)).toBeTruthy();
  await press('Back');
  expect(screen.getByRole('button', { name: 'When, Fridays' })).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Reviewer, No reviewer' }),
  ).toBeTruthy();
  await press('Cancel');
  await press('Discard');
  expect(next.calls).toEqual([[url, null]]);
});

test('a weekly request from chat copies only an optional ranking into the inactive choices', async () => {
  const draft = {
    ...current,
    trigger: 'weekly',
    destination: 'chat',
    coordinator: 'none',
    presentation: 'compact',
  };
  const { calls } = open(
    [
      { current: null, previous: null, revision: null },
      null,
      {
        name: 'age',
        author: 'Library',
        version: '1.0.0',
        question: 'Which wait began first?',
        order: 'oldest-first',
        packageDigest: `sha256:${'a'.repeat(64)}`,
      },
      { ...saved, current: draft },
    ],
    'A private weekly digest with a check of the evidence. Note A has 12 responses.',
  );
  await press('Check suggestion');
  await screen.findByRole('button', { name: 'No suggestion · Recheck' });
  expect(screen.queryByRole('button', { name: 'Copy ranking' })).toBeNull();
  await press('No suggestion · Recheck');
  expect(await screen.findByText(/Library · age/)).toBeTruthy();
  await press('Copy ranking');
  await press('Review changes');
  expect(screen.getByText(/On request → Weekly/)).toBeTruthy();
  expect(screen.getByText(/No reviewer → Evidence review Skill/)).toBeTruthy();
  expect(calls).toHaveLength(3);
  await press('Save inactive');
  expect(await screen.findByText(/Saved privately/)).toBeTruthy();
  expect(calls[3]).toEqual([url, { expectedRevision: null, draft }]);
});
