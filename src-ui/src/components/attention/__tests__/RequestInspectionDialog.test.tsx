// @vitest-environment jsdom

import {
  attentionRequestQueryKey,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { storedEventDigest } from '../../../../../src-server/services/orchestration/event-content-spill';
import { RequestInspectionDialog } from '../RequestInspectionDialog';

const reference = {
  threadId: 'session-a',
  requestId: 'request-a',
  requestEventId: 'event-a',
};
let current = true;
const authority = {
  apiBase: 'https://station.test',
  authorityKey: 'fixture-a',
  isCurrent: () => current,
};
const open = {
  state: 'open',
  reference,
  requestType: 'permission',
  provider: 'claude',
  title: 'Exact request fixture',
  body: 'Tool args: {path}',
  openedAt: '2026-09-04T00:00:00Z',
  answerability: { answerable: true },
  canRespond: true,
  allowedDecisions: approvalDecisions(),
};
const response = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    headers: { 'Content-Type': 'application/json' },
  });
function mount(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const close = vi.fn();
  const view = render(
    <QueryClientProvider client={client}>
      <RequestInspectionDialog
        reference={reference}
        authority={authority}
        onClose={close}
      />
    </QueryClientProvider>,
  );
  return { ...view, close, client };
}
beforeEach(() => {
  current = true;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    credential: 'fixture',
    requestAuthority: authority,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});
test.each([
  { version: 'current', changesBeforeClick: false },
  { version: 'changed before click', changesBeforeClick: true },
])(
  'an exact inspector gates Allow once on the $version complete content binding',
  async ({ changesBeforeClick }) => {
    const request = {
      method: 'request.opened',
      eventId: reference.requestEventId,
      requestId: reference.requestId,
      threadId: reference.threadId,
      title: open.title,
      payload: { toolName: 'Bash' },
    };
    const tool = {
      method: 'tool.started',
      arguments: { command: 'fixture command shown in the inspector' },
    };
    const sha = storedEventDigest(request, [tool]);
    let actualDigest = sha;
    let release!: () => void;
    const bindingGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') return response(null);
      if (String(_url).endsWith('/content-binding')) {
        await bindingGate;
        return response({
          request,
          bound: [tool],
          required: true,
          requestEventId: reference.requestEventId,
          viewedContentDigest: sha,
        });
      }
      return response({ ...open, approvalContentDigest: actualDigest });
    });
    vi.stubGlobal('fetch', fetch);
    const { client } = mount();
    const approve = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Allow once',
    });
    expect(approve.disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Deny' }).disabled,
    ).toBe(false);
    fireEvent.click(approve);
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(
      false,
    );
    await act(async () => release());
    await screen.findByText(/fixture command shown in the inspector/);
    expect(approve.disabled).toBe(false);
    if (changesBeforeClick) {
      actualDigest = `sha256-${'0'.repeat(64)}`;
      await act(async () => {
        // The response is in the inspection cache before React has painted
        // its disabled state. This click still reaches the mounted handler.
        await client.refetchQueries({
          queryKey: attentionRequestQueryKey(reference, authority),
          exact: true,
        });
        expect(
          client.getQueryData(attentionRequestQueryKey(reference, authority)),
        ).toMatchObject({ approvalContentDigest: actualDigest });
        expect(approve.disabled).toBe(false);
        fireEvent.click(approve);
      });
      expect(client.getMutationCache().getAll()).toHaveLength(0);
      await screen.findByText('Open the chat to load the full request.');
      expect(approve.disabled).toBe(true);
      expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(
        false,
      );
      return;
    }
    fireEvent.click(approve);
    await waitFor(() => {
      const post = fetch.mock.calls.find(([, init]) => init?.method === 'POST');
      expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
        decision: 'accept',
        expectedRequestEventId: reference.requestEventId,
        viewedContentDigest: sha,
      });
    });
  },
);

test('a session grant waits for the full content and sends its typed scope with the digest', async () => {
  const request = {
    method: 'request.opened',
    eventId: reference.requestEventId,
    requestId: reference.requestId,
    threadId: reference.threadId,
    title: open.title,
    payload: { toolName: 'Bash' },
  };
  const tool = { method: 'tool.started', arguments: { command: 'ls' } };
  const sha = storedEventDigest(request, [tool]);
  let release!: () => void;
  const bindingGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') return response(null);
    if (String(_url).endsWith('/content-binding')) {
      await bindingGate;
      return response({
        request,
        bound: [tool],
        required: true,
        requestEventId: reference.requestEventId,
        viewedContentDigest: sha,
      });
    }
    return response({
      ...open,
      approvalContentDigest: sha,
      allowedDecisions: approvalDecisions({
        sessionGrantLabel: 'Allow all Bash calls for this session',
        allGrantLabel: 'Allow everything for this session',
      }),
    });
  });
  vi.stubGlobal('fetch', fetch);
  mount();
  const grantMenu = await screen.findByRole('button', {
    name: 'Allow for this session',
  });
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
  fireEvent.click(grantMenu);
  const everything = await screen.findByRole<HTMLButtonElement>('menuitem', {
    name: 'Allow everything for this session',
  });
  expect(everything.disabled).toBe(true);
  fireEvent.click(everything);
  expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(
    false,
  );
  await act(async () => release());
  await screen.findByText(/"command": "ls"/);
  if (!screen.queryByRole('menuitem', { name: /Allow everything/ }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Allow for this session' }),
    );
  const enabled = await screen.findByRole<HTMLButtonElement>('menuitem', {
    name: 'Allow everything for this session',
  });
  await waitFor(() => expect(enabled.disabled).toBe(false));
  fireEvent.click(enabled);
  await waitFor(() => {
    const posts = fetch.mock.calls.filter(
      ([, init]) => init?.method === 'POST',
    );
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0]?.[1]?.body))).toMatchObject({
      decision: 'acceptForSession',
      sessionGrantScope: 'all',
      expectedRequestEventId: reference.requestEventId,
      viewedContentDigest: sha,
    });
  });
});

test('does not expose a cached approval before fresh exact inspection', async () => {
  let resolve!: (value: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    ),
  );
  const client = new QueryClient();
  client.setQueryData(attentionRequestQueryKey(reference, authority), open);
  mount(client);
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  await waitFor(() => expect(resolve).toBeTypeOf('function'));
  await act(async () =>
    resolve(
      response({
        state: 'changed',
        reference,
        message: 'Request was replaced',
      }),
    ),
  );
  expect(await screen.findByText('Request was replaced')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
});
test('one decision sends expected event and shows its returned receipt', async () => {
  let settle!: (value: Response) => void;
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
    init?.method === 'POST'
      ? new Promise<Response>((done) => {
          settle = done;
        })
      : response(open),
  );
  vi.stubGlobal('fetch', fetch);
  mount();
  const approve = await screen.findByRole('button', { name: 'Allow once' });
  fireEvent.click(approve);
  fireEvent.click(approve);
  await waitFor(() => expect(settle).toBeTypeOf('function'));
  expect(
    fetch.mock.calls.filter((call) => call[1]?.method === 'POST'),
  ).toHaveLength(1);
  const write = fetch.mock.calls.find((call) => call[1]?.method === 'POST');
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({
    expectedRequestEventId: 'event-a',
    decision: 'accept',
  });
  await act(async () =>
    settle(
      new Response(
        JSON.stringify({
          success: true,
          data: null,
          receipt: { commandId: 'receipt-a' },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
  expect(await screen.findByText('Decision accepted.')).toBeTruthy();
  expect(screen.getByText('receipt-a')).toBeTruthy();
});
// #2708: a refused decision shows the server's reason from the error the REAL
// `respondToRequest` throws for the commands route's validation body, not
// "Validation failed: …" with the schema key.
test('a refused decision shows the server reason, not the field key', async () => {
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
    init?.method === 'POST'
      ? new Response(
          JSON.stringify({
            success: false,
            error: 'Validation failed',
            details: {
              formErrors: [],
              fieldErrors: {
                expectedRequestEventId: ['Expected a request event id.'],
              },
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      : response(open),
  );
  vi.stubGlobal('fetch', fetch);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));

  await screen.findByText("Couldn't confirm the decision");
  expect(screen.getByText('Expected a request event id.')).toBeTruthy();
  expect(screen.queryByText(/Validation failed/)).toBeNull();
});
test("a request in a chat with a part of somebody else's says why, with no second look offered", async () => {
  const words =
    'Somebody else started all or part of this chat, so this request can’t be approved. You can still deny it.';
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method !== 'POST') return response(open);
      const { decision } = JSON.parse(String(init.body)) as {
        decision: string;
      };
      sent.push(decision);
      return decision === 'decline'
        ? new Response(JSON.stringify({ success: true, data: null }), {
            headers: { 'Content-Type': 'application/json' },
          })
        : new Response(
            JSON.stringify({
              success: false,
              error: words,
              code: 'chat-part-somebody-elses',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } },
          );
    }),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));

  await screen.findByText('Not approved');
  expect(screen.getByText(words)).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Check request again' }),
  ).toBeNull();
  expect(
    (screen.getByRole('button', { name: 'Allow once' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
  expect(await screen.findByText('Decision accepted.')).toBeTruthy();
  expect(sent).toEqual(['accept', 'decline']);
});

test('authority revocation withholds late read data and decisions', async () => {
  let resolve!: (value: Response) => void;
  vi.stubGlobal(
    'fetch',
    vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    ),
  );
  const view = mount();
  await waitFor(() => expect(resolve).toBeTypeOf('function'));
  current = false;
  view.rerender(
    <QueryClientProvider client={view.client}>
      <RequestInspectionDialog
        reference={reference}
        authority={authority}
        onClose={view.close}
      />
    </QueryClientProvider>,
  );
  await act(async () =>
    resolve(response({ ...open, title: 'PRIVATE_LATE_CONTENT' })),
  );
  expect(screen.queryByText('PRIVATE_LATE_CONTENT')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(
    'authorization changed',
  );
});
test('read failures offer retry and unanswerable requests never offer decisions', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
    .mockResolvedValue(response({ ...open, canRespond: false }));
  vi.stubGlobal('fetch', fetch);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(
    await screen.findByText(/can’t answer the request right now/),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
});

test('uncertain decision stays latched after failed and successful refresh and reopening', async () => {
  let reads = 0;
  let finish!: (value: Response) => void;
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    if (init?.method === 'POST')
      return new Response('ambiguous response', { status: 503 });
    reads += 1;
    if (reads === 1) return response(open);
    if (reads === 2) return new Response('read unavailable', { status: 503 });
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  vi.stubGlobal('fetch', fetch);
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Check request again' }),
  );
  await screen.findByText("Couldn't load this request");
  expect(screen.getByText("Couldn't confirm the decision")).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check request again' }));
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(
    fetch.mock.calls.filter((call) => call[1]?.method === 'POST'),
  ).toHaveLength(1);
  await act(async () => finish(response(open)));
  expect(await screen.findByText(/A decision was already tried/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  view.unmount();
  const retained = view.client.getMutationCache().findAll({
    mutationKey: [
      'attention-request-response',
      authority.apiBase,
      authority.authorityKey,
    ],
  });
  expect(retained).toHaveLength(1);
  expect(retained[0].options.mutationFn).toBeUndefined();
  expect(retained[0].meta?.isAuthorityCurrent).toBe(authority.isCurrent);

  fetch.mockImplementation(async () => response(open));
  mount(view.client);
  expect(await screen.findByText(/A decision was already tried/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(
    fetch.mock.calls.filter((call) => call[1]?.method === 'POST'),
  ).toHaveLength(1);
  fetch.mockImplementation(async () =>
    response({
      state: 'resolved',
      reference,
      message: 'The exact request is resolved.',
    }),
  );
  await act(async () => {
    await view.client.invalidateQueries({
      queryKey: attentionRequestQueryKey(reference, authority),
    });
  });
  expect(
    await screen.findByText('The exact request is resolved.'),
  ).toBeTruthy();
  await waitFor(() =>
    expect(
      view.client.getMutationCache().findAll({
        mutationKey: [
          'attention-request-response',
          authority.apiBase,
          authority.authorityKey,
        ],
        exact: false,
      }),
    ).toHaveLength(0),
  );
});

test('uncertainty capacity refuses rather than evicts and excludes another authority', async () => {
  const client = new QueryClient();
  const seed = async (scope: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const mutation = client.getMutationCache().build(client, {
        mutationKey: [
          'attention-request-response',
          authority.apiBase,
          scope,
          `session-${i}`,
          `request-${i}`,
          `event-${i}`,
        ],
        mutationFn: async () => {
          throw new Error('uncertain fixture');
        },
        gcTime: Infinity,
      });
      await mutation.execute(undefined).catch(() => {});
    }
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response(open)),
  );
  await seed('other-authority', 64);
  const view = mount(client);
  expect(
    await screen.findByRole('button', { name: 'Allow once' }),
  ).toBeTruthy();
  await act(async () => seed(authority.authorityKey, 64));
  expect(
    await screen.findByText(/Too many decisions are still unconfirmed/),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(
    client.getMutationCache().findAll({
      mutationKey: [
        'attention-request-response',
        authority.apiBase,
        authority.authorityKey,
      ],
    }),
  ).toHaveLength(64);
  view.unmount();
  client.clear();
});

test('overlapping inspectors share immediate exact-event dispatch admission', async () => {
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) =>
    init?.method === 'POST' ? new Promise<Response>(() => {}) : response(open),
  );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  mount(client);
  mount(client);
  const buttons = await screen.findAllByRole('button', {
    name: 'Allow once',
  });
  expect(buttons).toHaveLength(2);
  act(() => {
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
  });
  await waitFor(() =>
    expect(
      fetch.mock.calls.filter((call) => call[1]?.method === 'POST'),
    ).toHaveLength(1),
  );
});

test('a harness question opens its session instead of offering an empty approval', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response({ ...open, requiresAnswers: true })),
  );
  mount();
  expect(
    await screen.findByText('Respond to this request in the chat.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Allow|Approve/ })).toBeNull();
});
