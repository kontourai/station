// @vitest-environment jsdom
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ChatMemoryDialog from '../ChatMemoryDialog';
import { useChatMemoryAction } from '../useChatMemoryAction';

const owner = {
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
const ok = (mode: string) =>
  new Response(JSON.stringify({ success: true, data: { mode } }));
function Harness({
  authority = owner,
  conversationId,
  currentSessionId,
  recordedThreadId,
}: {
  authority?: typeof owner;
  conversationId?: string;
  currentSessionId?: string;
  recordedThreadId?: string;
}) {
  const { actions, dialog } = useChatMemoryAction({
    authority,
    session: { conversationId, currentSessionId },
    recordedThreadId,
  });
  return (
    <>
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          onClick={(event) => action.onSelect(event.currentTarget)}
        >
          {action.label}
        </button>
      ))}
      {dialog && <ChatMemoryDialog {...dialog} />}
    </>
  );
}
function mount(fetch: typeof globalThis.fetch) {
  vi.stubGlobal('fetch', fetch);
  setClientCredentialResolver(() => ({
    origin: owner.apiBase,
    requestAuthority: owner,
  }));
  const client = new QueryClient();
  return render(<Harness />, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});
const open = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Private memory' }));
test('waits for a recorded chat, prefers its conversation ID, and confirms a write before closing', async () => {
  const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
    ok(init?.method === 'PUT' ? 'temporary' : 'normal'),
  );
  const view = mount(fetch);
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(<Harness conversationId="chat" currentSessionId="child" />);
  expect(fetch).not.toHaveBeenCalled();
  open();
  expect(
    (await screen.findByRole('radio', { name: 'Normal' })).hasAttribute(
      'checked',
    ),
  ).toBe(true);
  expect(screen.getByText(/Chat history stays saved/)).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: 'Temporary' }));
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    Array(2).fill(owner.apiBase + '/api/knowledge/memory/chats/chat'),
  );
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
    mode: 'temporary',
  });
});

test('retiring an account or chat closes the picker without carrying an unsaved choice to the next chat', async () => {
  const fetch = vi.fn(async (_url: RequestInfo | URL) => ok('read-only'));
  const view = mount(fetch);
  view.rerender(<Harness recordedThreadId="session-1" />);
  open();
  const selected = await screen.findByRole('radio', {
    name: 'Don’t remember this chat',
  });
  expect(selected).toHaveProperty('checked', true);
  fireEvent.click(screen.getByRole('radio', { name: 'Temporary' }));
  view.rerender(<Harness currentSessionId="session-2" />);
  expect(screen.queryByRole('dialog')).toBeNull();
  open();
  expect(
    await screen.findByRole('radio', { name: 'Temporary' }),
  ).toHaveProperty('checked', false);
  view.rerender(
    <Harness
      currentSessionId="session-2"
      authority={{
        ...owner,
        apiBase: 'http://other.test',
        authorityKey: 'other',
      }}
    />,
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    ['session-1', 'session-2'].map(
      (id) => owner.apiBase + '/api/knowledge/memory/chats/' + id,
    ),
  );
});

test.each([
  [403, /unavailable for this account/],
  [404, /isn’t supported for this chat/],
] as const)('does not offer changes on HTTP %s', async (status, message) => {
  const view = mount(async () => new Response('{}', { status }));
  view.rerender(<Harness conversationId="chat" />);
  open();
  expect(await screen.findByText(message)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('an uncertain write must be checked before trying another change', async () => {
  const fetch = vi
    .fn(async () => ok('read-only'))
    .mockResolvedValueOnce(ok('normal'))
    .mockResolvedValueOnce(new Response('{}', { status: 503 }));
  const view = mount(fetch);
  view.rerender(<Harness conversationId="chat" />);
  open();
  fireEvent.click(
    await screen.findByRole('radio', { name: 'Don’t remember this chat' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await screen.findByText('Couldn’t confirm the change.');
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(
    await screen.findByRole('radio', { name: 'Don’t remember this chat' }),
  ).toHaveProperty('checked', true);
  expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty(
    'disabled',
    true,
  );
});
