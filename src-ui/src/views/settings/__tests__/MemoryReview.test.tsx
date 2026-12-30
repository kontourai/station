/** @vitest-environment jsdom */
import type { MemoryQueue } from '@kontourai/station-contracts/knowledge-memory';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { rightClickItems } from '../../../__tests__/helpers/overflow-menu';
import { toastStore } from '../../../contexts/ToastContext';
import { mountedDecisionSurfaces } from '../../../lib/custom-appearance/decision-surfaces';
import { MemoryReview } from '../MemoryReview';

// A fresh host per test: the capability handshake is cached per host.
const state = vi.hoisted(() => ({
  enabled: true,
  authorityKey: 'owner',
  apiBase: 'https://station-0.example.test',
  hosts: 0,
}));
const show = vi.spyOn(toastStore, 'show');
/** The card a decision is about is gone, so its result is a toast. */
const toasted = (message: string | RegExp) =>
  waitFor(() =>
    expect(show).toHaveBeenCalledWith(
      typeof message === 'string' ? message : expect.stringMatching(message),
      undefined,
      4000,
      undefined,
      undefined,
      expect.any(String),
    ),
  );

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'private-memory', enabled: state.enabled }],
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => {
    const key = state.authorityKey;
    return {
      apiBase: state.apiBase,
      authorityKey: key,
      isCurrent: () => state.authorityKey === key,
    };
  },
}));

const clients: QueryClient[] = [];
beforeEach(() => {
  show.mockClear();
  state.enabled = true;
  state.authorityKey = 'owner';
  state.hosts += 1;
  state.apiBase = `https://station-${state.hosts}.example.test`;
  setClientCredentialResolver(() => {
    const key = state.authorityKey;
    return {
      origin: state.apiBase,
      requestAuthority: {
        apiBase: state.apiBase,
        authorityKey: key,
        isCurrent: () => state.authorityKey === key,
      },
    };
  });
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

const view = (claimId: string, value: string, excerpt: string) => ({
  claimId,
  itemId: `memory-change.${claimId}`,
  proposalId: `p-${claimId}`,
  text: `[stated · unreviewed] Widget service: database = ${value}`,
  subject: 'Widget service',
  property: 'database',
  value,
  posture: 'stated' as const,
  speaker: 'user',
  source: { ref: 'sitting:1', excerpt, observedAt: '2026-11-03T10:00:00.000Z' },
});

const QUEUE: MemoryQueue = {
  recallableWithoutReview: 3,
  items: [
    {
      itemId: 'memory-change.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      question: 'Which version should Station remember?',
      reasons: [
        {
          rule: 'contested-by-accumulation',
          plain: 'It disagrees with something already remembered.',
        },
      ],
      proposed: view('new', 'MySQL', 'We moved the widget service to MySQL.'),
      current: view('old', 'Postgres', 'The widget service runs on Postgres.'),
      status: 'pending',
      decision: null,
      annotations: 0,
    },
  ],
};

const handshake = (capabilities: Record<string, boolean>) => ({
  schemaVersion: 1,
  environmentId: '00000000-0000-4000-8000-000000000000',
  authentication: { scheme: 'bearer', protocolVersion: 1 },
  transports: { http: 1, sse: 1, websocket: 1 },
  compatibility: {
    serverVersion: '0.1.11',
    protocolVersion: 3,
    minClientProtocol: 1,
    capabilities: {
      productTelemetryAcknowledgement: 2,
      remoteAuth: 1,
      devicePairing: 1,
      environmentProof: 1,
      clientProtocolHeader: 1,
    },
  },
  capabilities,
});

const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function mount(review = <MemoryReview />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}>{review}</QueryClientProvider>,
  );
}

function host(
  routes: Partial<
    Record<
      'queue' | 'decision' | 'proposals' | 'recall' | 'deletion' | 'remove',
      () => Response
    >
  >,
  capabilities: Record<string, boolean> = { privateMemoryReview: true },
) {
  const calls: {
    url: string;
    method: string;
    body?: Record<string, unknown>;
  }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (url.includes('/.well-known/station/v1'))
        return reply(handshake(capabilities));
      if (url.endsWith('/proposals') && routes.proposals)
        return routes.proposals();
      if (url.includes('/recall?') && routes.recall) return routes.recall();
      if (url.endsWith('/deletion') && routes.deletion)
        return routes.deletion();
      if (init?.method === 'DELETE' && routes.remove) return routes.remove();
      if (url.endsWith('/queue') && routes.queue) return routes.queue();
      if (url.endsWith('/open'))
        return reply({ success: true, data: { itemId: 'x' } });
      if (url.endsWith('/decision') && routes.decision)
        return routes.decision();
      return reply({ success: false }, 404);
    }),
  );
  return calls;
}

test('shows the conflict with both pieces of evidence and records a decision without naming a reviewer', async () => {
  const calls = host({
    queue: () => reply({ success: true, data: QUEUE }),
    decision: () =>
      reply(
        {
          success: true,
          data: {
            itemId: QUEUE.items[0]?.itemId,
            outcome: 'accept',
            reviewerKind: 'agent',
            promoted: false,
            reviewSeconds: null,
          },
        },
        201,
      ),
  });
  mount();
  expect(
    await screen.findByText('Which version should Station remember?'),
  ).toBeTruthy();
  // docs/guides/knowledge.md quotes this heading as the place to look.
  expect(
    screen.getByRole('heading', { name: 'Your saved memories' }),
  ).toBeTruthy();
  expect(screen.getByText(/3 more memories didn’t need checking/)).toBeTruthy();
  // Custom CSS is held off while this grant UI is on screen.
  expect(mountedDecisionSurfaces()).toContain('memory-review');
  fireEvent.click(screen.getByRole('button', { name: 'Review' }));
  expect(
    await screen.findByText(/We moved the widget service to MySQL/),
  ).toBeTruthy();
  expect(document.activeElement?.getAttribute('aria-label')).toBe(
    'Which version should Station remember?',
  );
  expect(screen.getByText(/The widget service runs on Postgres/)).toBeTruthy();
  await waitFor(() =>
    expect(calls.some((call) => call.url.endsWith('/open'))).toBe(true),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Use new' }));
  await toasted(/^Saved as a note\. Decide this directly/);
  expect(document.activeElement?.getAttribute('aria-label')).toBe(
    'Review memory',
  );
  const posted = calls.find((call) => call.url.endsWith('/decision'));
  expect(posted?.method).toBe('POST');
  expect(Object.keys(posted?.body ?? {}).sort()).toEqual([
    'outcome',
    'requestKey',
  ]);
});

test('retrying Remember after a lost reply reuses the key until the choice changes', async () => {
  const item = { ...QUEUE.items[0]!, current: undefined };
  let attempts = 0;
  const calls = host({
    queue: () => reply({ success: true, data: { ...QUEUE, items: [item] } }),
    decision: () => {
      if (++attempts < 3) throw new TypeError('Reply lost');
      return reply(
        {
          success: true,
          data: {
            itemId: item.itemId,
            outcome: 'reject',
            reviewerKind: 'human',
            promoted: true,
            reviewSeconds: null,
          },
        },
        201,
      );
    },
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
  for (let attempt = 1; attempt <= 2; attempt++) {
    fireEvent.click(screen.getByRole('button', { name: 'Remember' }));
    await screen.findByText('Couldn’t confirm that decision');
    expect(attempts).toBe(attempt);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  }
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Don’t save',
      description: /Don’t save.*keeps the text in Decided.*Delete/,
    }),
  );
  await toasted('Not remembered. You can delete the text in Decided.');
  expect(calls.some(({ method }) => method === 'DELETE')).toBe(false);
  const writes = calls.filter(({ url }) => url.endsWith('/decision'));
  expect(writes).toHaveLength(3);
  expect(writes[0]?.body).toEqual({
    outcome: 'accept',
    requestKey: expect.any(String),
  });
  expect(writes[1]?.body).toEqual(writes[0]?.body);
  expect(writes[2]?.body).toEqual({
    outcome: 'reject',
    requestKey: expect.any(String),
  });
  expect(writes[2]?.body?.requestKey).not.toBe(writes[0]?.body?.requestKey);
});

test('an empty queue says so, and a failed load offers a retry', async () => {
  let fail = true;
  host({
    queue: () =>
      fail
        ? reply(
            { success: false, error: 'Private memory is unavailable.' },
            503,
          )
        : reply({
            success: true,
            data: { items: [], recallableWithoutReview: 0 },
          }),
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  fail = false;
  expect(await screen.findByText('Nothing is waiting for you')).toBeTruthy();
});

test('a host without the capability sends no memory request', async () => {
  const calls = host(
    { queue: () => reply({ success: true, data: QUEUE }) },
    { sshEnvironments: true },
  );
  mount();
  expect(
    await screen.findByText('This Station can’t review memory yet'),
  ).toBeTruthy();
  expect(calls.some((call) => call.url.includes('/api/knowledge/memory'))).toBe(
    false,
  );
});

test('a disabled preview renders nothing and asks for nothing', async () => {
  state.enabled = false;
  const calls = host({});
  const { container } = mount();
  await waitFor(() => expect(container.textContent).toBe(''));
  expect(calls).toEqual([]);
});

test('a correction is sent as the value the person typed, from the overflow menu', async () => {
  let attempts = 0;
  const calls = host({
    queue: () => reply({ success: true, data: QUEUE }),
    decision: () => {
      if (++attempts === 1) throw new TypeError('Reply lost');
      return reply(
        {
          success: true,
          data: {
            itemId: QUEUE.items[0]?.itemId,
            outcome: 'correct',
            reviewerKind: 'human',
            promoted: true,
            reviewSeconds: null,
          },
        },
        201,
      );
    },
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Review' }));
  await screen.findByRole('button', { name: /More ways to decide/ });
  expect(
    screen.getByRole('button', {
      name: 'Keep current',
      description: /Keep current.*keeps the text in Decided.*Delete/,
    }),
  ).toBeTruthy();
  // A right-click on the card starts with its two decisions.
  expect(
    (
      await rightClickItems(
        screen.getByText('Which version should Station remember?'),
      )
    ).map(({ name }) => name),
  ).toEqual(['Use new', 'Keep current', 'Correct it', 'Not sure', 'Delete']);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  fireEvent.click(
    await screen.findByRole('button', { name: /More ways to decide/ }),
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Correct it' }));
  fireEvent.change(await screen.findByLabelText('What is right?'), {
    target: { value: 'SQLite' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
  await screen.findByText('Couldn’t confirm that decision');
  fireEvent.change(await screen.findByLabelText('What is right?'), {
    target: { value: 'MariaDB' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
  await toasted('Saved.');
  const writes = calls.filter((call) => call.url.endsWith('/decision'));
  expect(writes[0]?.body?.correctedValue).toBe('SQLite');
  expect(writes[1]?.body?.requestKey).not.toBe(writes[0]?.body?.requestKey);
  expect(writes[1]?.body).toMatchObject({
    outcome: 'correct',
    correctedValue: 'MariaDB',
  });
});

test('the first memory can be retried without creating a second draft or deciding it', async () => {
  let submitted = false;
  let attempts = 0;
  const calls = host({
    queue: () =>
      submitted
        ? reply({ success: true, data: QUEUE })
        : reply({ success: false }, 404),
    proposals: () => {
      if (++attempts === 1) return reply({ success: false }, 503);
      submitted = true;
      return reply({ success: true, data: { id: 'proposal' } }, 201);
    },
  });
  mount();
  await screen.findByText('Nothing saved yet');
  fireEvent.click(screen.getByRole('button', { name: 'Add memory' }));
  fireEvent.change(await screen.findByLabelText('Topic'), {
    target: { value: 'Tone' },
  });
  fireEvent.change(screen.getByLabelText('What should Station remember?'), {
    target: { value: ' Be concise. ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send for review' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await screen.findByRole('button', { name: 'Review' });
  expect(screen.queryByRole('dialog')).toBeNull();
  const writes = calls.filter((call) => call.method === 'POST');
  expect(writes).toHaveLength(2);
  expect(writes[0]?.body).toEqual({
    requestKey: expect.any(String),
    draft: { topic: 'Tone', value: 'Be concise.' },
  });
  expect(writes[1]?.body).toEqual(writes[0]?.body);
});

test('a repeated routine requires review and a fresh owner read before exporting only the edited skill', async () => {
  const routine = 'run tests before committing';
  let eligible = true;
  const calls = host({
    queue: () =>
      reply({
        success: true,
        data: {
          ...QUEUE,
          items: [
            {
              ...QUEUE.items[0],
              status: 'decided',
              proposed: {
                ...view(
                  'routine',
                  routine,
                  'Remember to run tests before committing.',
                ),
                property: 'Routine',
              },
              canDraftSkill: eligible,
              decision: { outcome: 'accept', reviewerKind: 'human' },
            },
          ],
        },
      }),
  });
  const create = vi.fn((_blob: Blob) => 'blob:skill');
  const revoke = vi.fn();
  const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  const files: string[] = [];
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(function (this: HTMLAnchorElement) {
      files.push(this.download);
    });
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
  try {
    mount();
    const draft = await screen.findByRole('button', { name: 'Draft skill' });
    fireEvent.click(draft);
    expect(
      ((await screen.findByLabelText('Instructions')) as HTMLTextAreaElement)
        .value,
    ).toBe(routine);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(draft);
    fireEvent.change(await screen.findByLabelText('Instructions'), {
      target: { value: 'Run the focused tests' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Download SKILL.md' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(files).toEqual(['SKILL.md']);
    const reader = new FileReader();
    const contents = new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
    });
    reader.readAsText(create.mock.calls[0]![0]);
    expect(await contents).toBe(
      '---\nname: "run-tests-before-committing"\ndescription: "Run the focused tests"\n---\n\nRun the focused tests',
    );
    expect(revoke).toHaveBeenCalledWith('blob:skill');
    eligible = false;
    fireEvent.click(draft);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Download SKILL.md' }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(click).toHaveBeenCalledTimes(1);
    await toasted('This routine has changed.');
    expect(screen.queryByRole('button', { name: 'Draft skill' })).toBeNull();
    expect(calls.filter((call) => call.url.endsWith('/queue'))).toHaveLength(3);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
  } finally {
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
    click.mockRestore();
  }
});

const recalled = () =>
  reply({
    success: true,
    data: {
      entries: [
        {
          ...view('old', 'Postgres', 'We use Postgres.'),
          canCorrect: true,
          review: { label: 'confirmed' },
          replaces: [],
          replacedBy: [],
          conflictsWith: [],
        },
      ],
      notes: [],
    },
  });

test.each([
  ['queue', 403],
  ['queue', 404],
  ['recall', 401],
  ['recall', 404],
] as const)(
  'a %s refresh refused with %i clears private results, counts and the open correction',
  async (resource, status) => {
    let response = 200;
    const read = (ok: () => Response) =>
      response === 200 ? ok() : reply({ success: false }, response);
    let restored = false;
    const queue = () =>
      reply({
        success: true,
        data: restored ? { items: [], recallableWithoutReview: 0 } : QUEUE,
      });
    const calls = host({
      queue: () => (resource === 'queue' ? read(queue) : queue()),
      recall: () => (resource === 'recall' ? read(recalled) : recalled()),
    });
    const cachedResources = () =>
      ['queue', 'recall'].filter(
        (key) =>
          clients[0]!.getQueriesData({ queryKey: ['memory', key] }).length,
      );
    let cachedAtRefusal: string[] | undefined;
    mount(
      <Profiler
        id="memory-review"
        onRender={() => {
          if (screen.queryByText('Private memory is unavailable'))
            cachedAtRefusal ??= cachedResources();
        }}
      >
        <MemoryReview />
      </Profiler>,
    );
    const client = clients[0]!;
    await screen.findByText(/3 more memories/);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Correct' }));
    const editor = await screen.findByLabelText('What’s changed?');
    fireEvent.change(editor, { target: { value: 'Private edit' } });
    const refresh = (code: number) =>
      act(async () => {
        response = code;
        await client.invalidateQueries({ queryKey: ['memory', resource] });
      });
    await refresh(503);
    await screen.findByText(
      resource === 'queue'
        ? "Couldn't load your memories"
        : 'Couldn’t search memory',
    );
    expect(screen.getByDisplayValue('Private edit')).toBeTruthy();
    expect(cachedResources()).toEqual(['queue', 'recall']);
    await refresh(status);
    await screen.findByText('Private memory is unavailable');
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(screen.queryByText(/Postgres|MySQL|3 more memories/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add memory' })).toBeNull();
    expect(cachedAtRefusal).toEqual([]);
    expect(cachedResources()).toEqual([]);
    response = 200;
    restored = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('Nothing is waiting for you');
    expect(screen.queryByDisplayValue('Private edit')).toBeNull();
    expect(screen.queryByText(/Postgres|MySQL/)).toBeNull();
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  },
);

test('a refused correction closes the editor and clears the previous memory', async () => {
  const calls = host({
    queue: () => reply({ success: true, data: QUEUE }),
    recall: recalled,
    proposals: () => reply({ success: false }, 403),
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Correct' }));
  fireEvent.change(await screen.findByLabelText('What’s changed?'), {
    target: { value: 'MariaDB' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send for review' }));
  await screen.findByText('Private memory is unavailable');
  expect(screen.queryByDisplayValue('MariaDB')).toBeNull();
  expect(screen.queryByText(/Postgres|MySQL|3 more memories/)).toBeNull();
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
});

test('correcting a search result binds it to the current claim and a change of owner discards unsent words', async () => {
  const calls = host({
    queue: () =>
      reply({ success: true, data: { items: [], recallableWithoutReview: 0 } }),
    recall: recalled,
    proposals: () => reply({ success: true, data: { id: 'proposal' } }, 201),
  });
  const panel = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Correct' }));
  const editor = await screen.findByLabelText('What’s changed?');
  expect((editor as HTMLTextAreaElement).value).toBe('Postgres');
  fireEvent.change(editor, { target: { value: 'MariaDB' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send for review' }));
  await toasted('Ready for review.');
  expect(calls.find((call) => call.url.endsWith('/proposals'))?.body).toEqual({
    requestKey: expect.any(String),
    draft: { replaces: 'old', value: 'MariaDB' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add memory' }));
  fireEvent.change(await screen.findByLabelText('Topic'), {
    target: { value: 'Private topic' },
  });
  state.authorityKey = 'another';
  panel.rerender(
    <QueryClientProvider client={clients[0]!}>
      <MemoryReview />
    </QueryClientProvider>,
  );
  expect(screen.queryByDisplayValue('Private topic')).toBeNull();
  expect(screen.queryByText('Postgres')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});

/** Decided items keep their text too, so they can be deleted as well. */
const DECIDED: MemoryQueue = {
  recallableWithoutReview: 0,
  items: [
    {
      ...QUEUE.items[0]!,
      status: 'decided',
      decision: { outcome: 'reject' } as never,
    },
  ],
};
const deletion = (revision: string, more: object = {}) =>
  reply({
    success: true,
    data: { title: 'MySQL', revision, alsoDeleted: [], kept: [], ...more },
  });

test('Delete says what goes, what stays and who keeps a copy, and then the memory is gone', async () => {
  let deleted = false;
  const calls = host({
    queue: () =>
      reply({
        success: true,
        data: deleted ? { ...DECIDED, items: [] } : DECIDED,
      }),
    deletion: () =>
      deletion('rev/1', {
        alsoDeleted: ['Widget backups run on MySQL'],
        kept: ['Which services moved in November'],
      }),
    remove: () => {
      deleted = true;
      return reply({ success: true, data: { cleaned: true } });
    },
  });
  mount();
  fireEvent.click(await screen.findByText('Decided (1)'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const question = await screen.findByRole('alertdialog');
  expect(question.textContent).toContain('Delete this memory?');
  expect(question.textContent).toContain('Widget service · database: MySQL');
  await within(question).findByText('Widget backups run on MySQL');
  expect(question.textContent).toContain('Which services moved in November');
  expect(question.textContent).toContain(
    'Chats that already used it keep what they wrote.',
  );
  expect(calls.some(({ method }) => method === 'DELETE')).toBe(false);
  fireEvent.click(within(question).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(
    calls.find(({ method }) => method === 'DELETE')?.url.split('/memory/')[1],
  ).toBe('proposals/p-new?revision=rev%2F1');
  await waitFor(() => expect(screen.queryByText('Decided (1)')).toBeNull());
});

test('a changed memory is asked about again, and nothing is deleted meanwhile', async () => {
  let asked = 0;
  const calls = host({
    queue: () => reply({ success: true, data: DECIDED }),
    deletion: () => deletion(`rev-${++asked}`),
    remove: () =>
      reply({ success: false, error: 'x', code: 'memory_changed' }, 409),
  });
  mount();
  fireEvent.click(await screen.findByText('Decided (1)'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const question = await screen.findByRole('alertdialog');
  const confirm = within(question).getByRole('button', {
    name: 'Delete',
  }) as HTMLButtonElement;
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await within(question).findByText(/nothing was deleted/);
  await waitFor(() => expect(confirm.disabled).toBe(false));
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(
      calls
        .filter(({ method }) => method === 'DELETE')
        .map(({ url }) => url.split('revision=')[1]),
    ).toEqual(['rev-1', 'rev-2']),
  );
});

test.each([
  [
    'lost connection',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
  [
    'timeout',
    () => {
      throw new DOMException('Timed out', 'TimeoutError');
    },
  ],
  ['bad gateway', () => new Response('Bad Gateway', { status: 502 })],
  ['gateway timeout', () => reply({ success: false }, 504)],
  ['unknown conflict', () => reply({ success: false }, 409)],
  ['incomplete confirmation', () => reply({ success: true })],
] as const)(
  'Delete leaves the result open after a %s and retries the same revision',
  async (_, firstReply) => {
    let answers = 0;
    const calls = host({
      queue: () => reply({ success: true, data: DECIDED }),
      deletion: () => deletion('rev-1'),
      remove: () =>
        ++answers === 1
          ? firstReply()
          : reply({ success: true, data: { cleaned: false } }),
    });
    mount();
    fireEvent.click(await screen.findByText('Decided (1)'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const question = await screen.findByRole('alertdialog');
    const confirm = within(question).getByRole<HTMLButtonElement>('button', {
      name: 'Delete',
    });
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    await within(question).findByText(
      'Couldn’t confirm whether this memory was deleted. Try again.',
    );
    expect(question.textContent).not.toMatch(/still there|nothing was deleted/);
    expect(answers).toBe(1);
    expect(calls.filter(({ url }) => url.endsWith('/deletion'))).toHaveLength(
      1,
    );
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(
      calls
        .filter(({ method }) => method === 'DELETE')
        .map(({ url }) => url.split('revision=')[1]),
    ).toEqual(['rev-1', 'rev-1']);
  },
);

test.each(['changed', 'unavailable'] as const)(
  'reconnecting after a lost reply keeps the confirmed revision when the preview is %s',
  async (outcome) => {
    let previews = 0;
    let attempts = 0;
    const calls = host({
      queue: () => reply({ success: true, data: DECIDED }),
      deletion: () => {
        if (++previews === 1)
          return deletion('rev-1', { alsoDeleted: ['Reviewed title'] });
        return outcome === 'changed'
          ? deletion('rev-2', { alsoDeleted: ['New dependent title'] })
          : reply({ success: false }, 404);
      },
      remove: () => {
        if (++attempts === 1) return reply({ success: false }, 504);
        if (attempts === 2)
          return reply({ success: false, code: 'memory_changed' }, 409);
        return reply({ success: true, data: { cleaned: true } });
      },
    });
    mount();
    fireEvent.click(await screen.findByText('Decided (1)'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const question = within(await screen.findByRole('alertdialog'));
    const confirm = question.getByRole<HTMLButtonElement>('button', {
      name: 'Delete',
    });
    await question.findByText('Reviewed title');
    fireEvent.click(confirm);
    await question.findByText(/Couldn’t confirm/);
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    if (outcome === 'unavailable') {
      await question.findByText('This memory is unavailable');
      expect(question.queryByRole('button', { name: 'Delete' })).toBeNull();
      expect(question.queryByText('Reviewed title')).toBeNull();
      expect(attempts).toBe(1);
      return;
    }
    // The live query really did move ahead while the dialog was open.
    await waitFor(() =>
      expect(
        clients[0]!.getQueryData([
          'memory',
          'deletion',
          state.apiBase,
          state.authorityKey,
          'p-new',
        ]),
      ).toMatchObject({ revision: 'rev-2' }),
    );
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(question.getByText('Reviewed title')).toBeTruthy();
    expect(question.queryByText('New dependent title')).toBeNull();
    fireEvent.click(confirm);
    await question.findByText(/nothing was deleted/);
    await question.findByText('New dependent title');
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(previews).toBe(3);
    expect(attempts).toBe(2);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(
      calls
        .filter(({ method }) => method === 'DELETE')
        .map(({ url }) => url.split('revision=')[1]),
    ).toEqual(['rev-1', 'rev-1', 'rev-2']);
  },
);

test('an incomplete preview cannot authorize deletion', async () => {
  const calls = host({
    queue: () => reply({ success: true, data: DECIDED }),
    deletion: () => deletion('rev-1', { kept: [null] }),
  });
  mount();
  fireEvent.click(await screen.findByText('Decided (1)'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const question = await screen.findByRole('alertdialog');
  await within(question).findByText(/Couldn't check/);
  const confirm = within(question).getByRole<HTMLButtonElement>('button', {
    name: 'Delete',
  });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(calls.some(({ method }) => method === 'DELETE')).toBe(false);
});

test('an unavailable preview only offers to close', async () => {
  host({
    queue: () => reply({ success: true, data: DECIDED }),
    deletion: () => reply({ success: false, error: 'gone' }, 404),
  });
  mount();
  fireEvent.click(await screen.findByText('Decided (1)'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  const question = await screen.findByRole('alertdialog');
  await within(question).findByText('This memory is unavailable');
  expect(within(question).queryByRole('button', { name: 'Delete' })).toBeNull();
  fireEvent.click(within(question).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  // The rest of the page is still there.
  expect(
    screen.getByRole('heading', { name: 'Your saved memories' }),
  ).toBeTruthy();
});
