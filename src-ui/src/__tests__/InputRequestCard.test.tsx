// @vitest-environment jsdom
import type { InputRequestForm } from '@kontourai/station-contracts/input-request';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { inputRequestFromMcpElicitation } from '@kontourai/station-shared/mcp-elicitation';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import legacy from '../../../packages/shared/src/__tests__/fixtures/legacy-harness-question-events.json' with {
  type: 'json',
};
import { unansweredApprovalRequests } from '../hooks/orchestration/pendingRequestRows';

const storage = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
}));
vi.mock('idb-keyval', () => ({
  createStore: () => undefined,
  get: storage.get,
  set: storage.set,
  del: storage.del,
  keys: async () => [...storage.values.keys()],
}));

const requestScope = {
  apiBase: 'https://input-request-station.test',
  authorityKey: 'epoch-a',
  isCurrent: () => true,
};
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => requestScope,
}));
vi.mock('../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    status: 'verified',
    namespace: 'stable-user-scope',
    observation: null,
  }),
}));

import { InputRequestCard } from '../components/chat/InputRequestCard';
import { InputRequestRecordRow } from '../components/chat/InputRequestRecordRow';
import { InputRequestRequest } from '../components/chat/InputRequestRequest';

const HARNESS: InputRequestForm = {
  schema: 'station.input-request/v1',
  source: 'harness:claude',
  requester: 'Claude',
  message: 'The agent has questions for you',
  body: {
    kind: 'form',
    fields: [
      {
        name: 'colour',
        header: 'Colour',
        title: 'Which colour?',
        required: true,
        kind: 'choice',
        options: [
          { value: 'blue', label: 'Blue', description: 'Cool' },
          { value: 'green', label: 'Green' },
        ],
        allowCustom: true,
      },
      {
        name: 'features',
        title: 'Which features?',
        required: true,
        kind: 'multi-choice',
        options: [
          { value: 'fast', label: 'Fast' },
          { value: 'small', label: 'Small' },
        ],
        minItems: 1,
        allowCustom: true,
      },
    ],
  },
};

const respond = vi.fn();
beforeEach(() => {
  requestScope.authorityKey = 'epoch-a';
  setClientCredentialResolver(undefined);
  storage.values.clear();
  vi.clearAllMocks();
  storage.get.mockImplementation(async (key) => storage.values.get(key));
  storage.set.mockImplementation(async (key, value) => {
    storage.values.set(key, value);
  });
  storage.del.mockImplementation(async (key) => {
    storage.values.delete(key);
  });
  respond.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
});

function postedCommands() {
  const posted: unknown[] = [];
  setClientCredentialResolver(() => ({
    origin: requestScope.apiBase,
    requestAuthority: requestScope,
    transport: async (_url, init) => {
      if (init?.method !== 'POST') throw new Error('Unexpected read');
      posted.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify({
          success: true,
          data: { result: null, receipt: { status: 'accepted' } },
        }),
        { headers: { 'Content-Type': 'application/json' } },
      );
    },
  }));
  return posted;
}

test('a guided round validates each step locally and sends the reviewed answers together', async () => {
  const card = (guided: boolean) => (
    <InputRequestCard form={HARNESS} guided={guided} onRespond={respond} />
  );
  const view = render(card(true));
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  expect(screen.getByText('Question 1 of 2')).toBeTruthy();
  expect(screen.queryByRole('checkbox')).toBeNull();
  click('Next');
  expect(screen.getByText('Choose an answer.')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: /Blue/ }));
  fireEvent.submit(screen.getByRole('form'));
  expect(screen.getByText('Question 2 of 2')).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole('checkbox', { name: 'Fast' }),
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'Small' }));
  click('Back');
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: /Blue/ }).checked,
  ).toBe(true);
  click('Next');
  view.rerender(card(false));
  expect(
    screen.getByRole<HTMLInputElement>('checkbox', { name: 'Small' }).checked,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: /Blue/ }).checked,
  ).toBe(true);
  view.rerender(card(true));
  click('Review');
  expect(respond).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('radio', { name: 'Green' }));
  click('Send');
  await waitFor(() => expect(respond).toHaveBeenCalledOnce());
  expect(respond).toHaveBeenCalledWith('accept', {
    colour: 'green',
    features: ['small'],
  });
});

test('a refused Send marks every invalid field, ties its message to it, and focuses the first', async () => {
  render(<InputRequestCard form={HARNESS} onRespond={respond} />);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  const colour = screen.getByRole('group', { name: /Which colour\?/ });
  const features = screen.getByRole('group', { name: /Which features\?/ });
  expect(colour.getAttribute('aria-invalid')).toBe('true');
  expect(features.getAttribute('aria-invalid')).toBe('true');
  const message = document.getElementById(
    colour.getAttribute('aria-describedby')!.split(' ').at(-1)!,
  );
  expect(message?.textContent).toBe('Choose an answer.');
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('radio', { name: /Blue/ }),
    ),
  );
  expect(respond).not.toHaveBeenCalled();
  // Answering the field clears its mark; the other stays.
  fireEvent.click(screen.getByRole('radio', { name: /Blue/ }));
  expect(colour.getAttribute('aria-invalid')).toBeNull();
  expect(features.getAttribute('aria-invalid')).toBe('true');
});

test('a saved draft never implies that an empty Other was accepted', async () => {
  render(
    <InputRequestCard
      form={{
        ...HARNESS,
        body: { kind: 'form', fields: [HARNESS.body.fields[0]] },
      }}
      draftKey="draft"
      onRespond={respond}
    />,
  );
  fireEvent.click(screen.getByRole('radio', { name: /Other/ }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
  await screen.findByText('Saved');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.queryByText('Saved')).toBeNull();
  expect(
    screen.getByText('Write your answer, or choose an option.'),
  ).toBeTruthy();
  expect(respond).not.toHaveBeenCalled();
});

test('an own answer rides in the option slot, and a blank one is refused on its field', async () => {
  render(<InputRequestCard form={HARNESS} onRespond={respond} />);
  fireEvent.click(
    screen.getAllByRole('radio', { name: /Other/ })[0] as HTMLElement,
  );
  fireEvent.click(screen.getByRole('checkbox', { name: /Fast/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  const own = screen.getByRole('textbox', {
    name: 'Your answer to Which colour?',
  });
  expect(own.getAttribute('aria-invalid')).toBe('true');
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('radio', { name: /Blue/ }),
    ),
  );
  fireEvent.change(own, { target: { value: 'Teal' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /Other/ }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Your answer to Which features?' }),
    { target: { value: 'Search' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(respond).toHaveBeenCalledOnce());
  expect(respond).toHaveBeenCalledWith('accept', {
    colour: { custom: 'Teal' },
    features: ['fast', { custom: 'Search' }],
  });
});

const MCP = inputRequestFromMcpElicitation('fixture', {
  message: 'Who should the report be addressed to?',
  requestedSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', title: 'Name', default: 'Ada' },
      age: { type: 'integer', title: 'Age', default: 36 },
      subscribe: { type: 'boolean', title: 'Subscribe', default: true },
      color: {
        type: 'string',
        title: 'Color',
        oneOf: [
          { const: 'red', title: 'Red' },
          { const: 'blue', title: 'Blue' },
        ],
        default: 'blue',
      },
      tags: {
        type: 'array',
        title: 'Tags',
        items: { type: 'string', enum: ['a', 'b'] },
        default: ['b'],
      },
    },
    required: ['name'],
  },
})!;

test('a missing date receives focus and the answer preserves private dates and time zones', async () => {
  const form: InputRequestForm = {
    ...HARNESS,
    body: {
      kind: 'form',
      fields: [
        {
          kind: 'string',
          name: 'day',
          title: 'Report date',
          format: 'date',
          required: true,
        },
        {
          kind: 'string',
          name: 'privateDay',
          title: 'Private date',
          format: 'date',
          secret: true,
          required: true,
        },
        {
          kind: 'string',
          name: 'start',
          title: 'Start',
          format: 'date-time',
          required: true,
        },
      ],
    },
  };
  render(<InputRequestCard form={form} onRespond={respond} />);
  const day = screen.getByLabelText('Report date');
  const privateDay = screen.getByLabelText('Private date');
  const start = screen.getByRole('textbox', { name: 'Start' });
  const send = screen.getByRole('button', { name: 'Send' });
  expect(day.getAttribute('type')).toBe('date');
  expect(privateDay.getAttribute('type')).toBe('password');
  const timestamp = '2028-02-29T23:15:00-07:00';
  fireEvent.change(privateDay, { target: { value: '2028-02-28' } });
  fireEvent.change(start, { target: { value: timestamp } });
  fireEvent.click(send);
  expect(respond).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(day);
  expect(day.getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(day, { target: { value: '2028-02-29' } });
  expect(day.getAttribute('aria-invalid')).toBeNull();
  fireEvent.click(send);
  await waitFor(() =>
    expect(respond).toHaveBeenCalledWith('accept', {
      day: '2028-02-29',
      privateDay: '2028-02-28',
      start: timestamp,
    }),
  );
});

test('every `default` is pre-selected and sent unchanged', async () => {
  render(<InputRequestCard form={MCP} onRespond={respond} />);
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: /Name/ }).value,
  ).toBe('Ada');
  expect(
    screen.getByRole<HTMLInputElement>('spinbutton', { name: /Age/ }).value,
  ).toBe('36');
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: 'Yes' }).checked,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: 'Blue' }).checked,
  ).toBe(true);
  expect(
    screen.getByRole<HTMLInputElement>('checkbox', { name: 'b' }).checked,
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(respond).toHaveBeenCalledWith('accept', {
      name: 'Ada',
      age: 36,
      subscribe: true,
      color: 'blue',
      tags: ['b'],
    }),
  );
});

test('Decline and Cancel return exactly that action, with no content', async () => {
  const view = render(<InputRequestCard form={MCP} onRespond={respond} />);
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  await waitFor(() =>
    expect(respond).toHaveBeenCalledWith('decline', undefined),
  );
  expect(await screen.findByText('Declined fixture’s request')).toBeTruthy();
  view.unmount();
  render(<InputRequestCard form={MCP} onRespond={respond} />);
  fireEvent.click(screen.getByRole('button', { name: 'More answer options' }));
  fireEvent.click(
    await screen.findByRole('menuitem', { name: 'Cancel without answering' }),
  );
  await waitFor(() =>
    expect(respond).toHaveBeenCalledWith('cancel', undefined),
  );
});

test('a secret answer is masked and never enters draft storage', async () => {
  const codex = unansweredApprovalRequests(
    [],
    [legacy.codex as unknown as CanonicalRuntimeEvent],
  )[0].inputRequest!;
  render(
    <InputRequestCard form={codex} draftKey="request-a" onRespond={respond} />,
  );
  const secret = screen.getByLabelText(/Enter the temporary credential/);
  expect(secret.getAttribute('type')).toBe('password');
  fireEvent.change(secret, { target: { value: 'private-draft-canary' } });
  fireEvent.click(screen.getByRole('radio', { name: /Staging/ }));
  await waitFor(() => expect(storage.set).toHaveBeenCalled());
  expect(JSON.stringify([...storage.values.values()])).not.toContain(
    'private-draft-canary',
  );
  expect(JSON.stringify([...storage.values.values()])).toContain('"0"');
});

test('a draft restores for the same request and never overwrites an answer already given', async () => {
  const view = render(
    <InputRequestCard
      form={HARNESS}
      draftKey="request-a"
      onRespond={respond}
    />,
  );
  fireEvent.click(screen.getByRole('radio', { name: /Green/ }));
  await waitFor(() => expect(storage.values.has('request-a')).toBe(true));
  view.unmount();
  render(
    <InputRequestCard
      form={HARNESS}
      draftKey="request-a"
      onRespond={respond}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: /Green/ }).checked,
    ).toBe(true),
  );
  cleanup();
  let release: (() => void) | undefined;
  storage.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({ draft: { values: { colour: 'green' }, custom: {} } });
      }),
  );
  render(
    <InputRequestCard
      form={HARNESS}
      draftKey="request-b"
      onRespond={respond}
    />,
  );
  fireEvent.click(screen.getByRole('radio', { name: /Blue/ }));
  await act(async () => release?.());
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: /Blue/ }).checked,
  ).toBe(true);
});

test('Ctrl+Enter sends once and ignores a held key', async () => {
  render(<InputRequestCard form={MCP} onRespond={respond} />);
  const form = screen.getByRole('form', { name: 'Answer fixture' });
  fireEvent.keyDown(form, { key: 'Enter', ctrlKey: true, repeat: true });
  expect(respond).not.toHaveBeenCalled();
  fireEvent.keyDown(form, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(respond).toHaveBeenCalledOnce());
});

test('a stored pre-#3390 Claude question answers through the real SDK transport as content', async () => {
  const posted = postedCommands();
  const stored = legacy.claude as unknown as CanonicalRuntimeEvent;
  const [request] = unansweredApprovalRequests([], [stored]);
  render(<InputRequestRequest request={request} />);
  fireEvent.click(screen.getByRole('radio', { name: /Production/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Unit/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('Sent to Claude Code')).toBeTruthy();
  expect(posted).toEqual([
    {
      type: 'respondToRequest',
      threadId: (stored as { threadId: string }).threadId,
      requestId: (stored as { requestId: string }).requestId,
      expectedRequestEventId: (stored as { eventId: string }).eventId,
      decision: 'accept',
      content: { '0': '1', '1': ['0'] },
    },
  ]);
});

test("a tool server's form is never drafted on the device", async () => {
  postedCommands();
  const opened = {
    provider: 'station-agent',
    threadId: 'thread-one',
    createdAt: '2026-10-05T00:00:00Z',
    method: 'request.opened',
    eventId: 'event-one',
    requestId: 'elicitation-one',
    requestType: 'approval',
    title: 'fixture needs your input',
    payload: { inputRequest: MCP },
  } as unknown as CanonicalRuntimeEvent;
  const [request] = unansweredApprovalRequests([], [opened]);
  expect(request.inputRequest).toEqual(MCP);
  render(<InputRequestRequest request={request} />);
  fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), {
    target: { value: 'Grace' },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(storage.set).not.toHaveBeenCalled();
});

test('an engine link is opened from its own card and answered accept, with no content', async () => {
  const posted = postedCommands();
  const opened = {
    provider: 'acp',
    threadId: 'thread-link',
    createdAt: '2026-11-13T00:00:00Z',
    method: 'request.opened',
    eventId: 'event-link',
    requestId: 'link-one',
    requestType: 'approval',
    title: 'Kiro wants you to sign in',
    payload: {
      inputRequest: {
        schema: 'station.input-request/v1',
        source: 'harness:kiro',
        requester: 'Kiro',
        message: 'Sign in to the docs MCP server',
        body: {
          kind: 'url',
          url: 'https://auth.example.com/authorize?x=1',
          purpose: 'mcp-sign-in',
        },
      },
    },
  } as unknown as CanonicalRuntimeEvent;
  const [request] = unansweredApprovalRequests([], [opened]);
  expect(request.inputRequest).toBeUndefined();
  expect(request.inputRequestUrl?.body.url).toBe(
    'https://auth.example.com/authorize?x=1',
  );
  render(<InputRequestRequest request={request} />);
  fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));
  expect(await screen.findByText('Opened Kiro’s link')).toBeTruthy();
  expect(posted).toEqual([
    {
      type: 'respondToRequest',
      threadId: 'thread-link',
      requestId: 'link-one',
      expectedRequestEventId: 'event-link',
      decision: 'accept',
    },
  ]);
});

test("a question's header is shown with it; a form with no header draws no header slot", () => {
  const harness = render(
    <InputRequestCard form={HARNESS} onRespond={respond} />,
  );
  const colour = screen.getByRole('group', { name: /Which colour\?/ });
  const header = colour.querySelector('.input-request-card__field-header');
  expect(header?.textContent).toBe('Colour');
  // The header names the field too.
  expect(screen.getByRole('group', { name: /^Colour/ })).toBe(colour);
  // `features` has no header: no element at all, not an empty one.
  expect(
    screen
      .getByRole('group', { name: /Which features\?/ })
      .querySelector('.input-request-card__field-header'),
  ).toBeNull();
  harness.unmount();
  const { container } = render(
    <InputRequestCard form={MCP} onRespond={respond} />,
  );
  expect(
    container.querySelector('.input-request-card__field-header'),
  ).toBeNull();
});

// #3410 fix round 2: field names that are Object.prototype members.
const PROTO_FORM: InputRequestForm = {
  schema: 'station.input-request/v1',
  source: 'harness:codex',
  requester: 'Codex',
  message: 'Prototype-named fields',
  body: {
    kind: 'form',
    fields: [
      { name: 'constructor', title: 'Builder', required: true, kind: 'string' },
      {
        name: 'toString',
        title: 'Format',
        required: true,
        kind: 'choice',
        options: [
          { value: 'pdf', label: 'PDF' },
          { value: 'html', label: 'HTML' },
        ],
        allowCustom: true,
      },
      {
        name: 'hasOwnProperty',
        title: 'Tags',
        required: true,
        kind: 'multi-choice',
        options: [{ value: 'a', label: 'A' }],
      },
    ],
  },
};

test('fields named constructor, toString and hasOwnProperty start empty, answer, and send by their own names', async () => {
  render(<InputRequestCard form={PROTO_FORM} onRespond={respond} />);
  // Nothing inherited reads as an answer or as an error.
  expect(
    screen.getByRole<HTMLInputElement>('textbox', { name: /Builder/ }).value,
  ).toBe('');
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: 'PDF' }).checked,
  ).toBe(false);
  expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
  fireEvent.change(screen.getByRole('textbox', { name: /Builder/ }), {
    target: { value: 'Ada' },
  });
  fireEvent.click(screen.getByRole('radio', { name: /Other/ }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Your answer to Format' }),
    { target: { value: 'Markdown' } },
  );
  fireEvent.click(screen.getByRole('checkbox', { name: 'A' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(respond).toHaveBeenCalledOnce());
  const [action, content] = respond.mock.calls[0];
  expect(action).toBe('accept');
  expect(Object.keys(content)).toEqual([
    'constructor',
    'toString',
    'hasOwnProperty',
  ]);
  expect(JSON.parse(JSON.stringify(content))).toEqual({
    constructor: 'Ada',
    toString: { custom: 'Markdown' },
    hasOwnProperty: ['a'],
  });
});

test('an unanswered constructor field is the one marked, and its draft restores', async () => {
  const view = render(
    <InputRequestCard
      form={PROTO_FORM}
      draftKey="proto-request"
      onRespond={respond}
    />,
  );
  fireEvent.click(screen.getByRole('radio', { name: 'PDF' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'A' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  const builder = screen.getByRole('textbox', { name: /Builder/ });
  expect(builder.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByText('Builder is required.')).toBeTruthy();
  expect(
    screen.getByRole('group', { name: /Format/ }).getAttribute('aria-invalid'),
  ).toBeNull();
  fireEvent.change(builder, { target: { value: 'Grace' } });
  await waitFor(() =>
    expect(JSON.stringify(storage.values.get('proto-request'))).toContain(
      'Grace',
    ),
  );
  view.unmount();
  render(
    <InputRequestCard
      form={PROTO_FORM}
      draftKey="proto-request"
      onRespond={respond}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLInputElement>('textbox', { name: /Builder/ }).value,
    ).toBe('Grace'),
  );
  expect(
    screen.getByRole<HTMLInputElement>('radio', { name: 'PDF' }).checked,
  ).toBe(true);
});

test("an engine's form message renders as Markdown, never as raw HTML", async () => {
  // An engine's plan review is its own Markdown, at the same trust as its
  // chat answers; raw HTML in it is dropped, never rendered.
  const plan: InputRequestForm = {
    ...HARNESS,
    message:
      '# Migrate storage\n\nUse **WAL** mode.\n\n<img src="x" onerror="alert(1)">',
  };
  const { container } = render(
    <InputRequestCard form={plan} onRespond={vi.fn()} />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { name: 'Migrate storage' }),
    ).toBeTruthy(),
  );
  const message = container.querySelector('.input-request-card__message');
  expect(message?.querySelector('strong')?.textContent).toBe('WAL');
  expect(container.querySelector('img')).toBeNull();
  expect(message?.textContent).not.toContain('# Migrate');
});

test("a tool server's form message stays plain text", () => {
  const server: InputRequestForm = { ...MCP, message: '# Not a heading' };
  render(<InputRequestCard form={server} onRespond={vi.fn()} />);
  expect(screen.getByText('# Not a heading')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: 'Not a heading' })).toBeNull();
});

// A plan review (Cursor's `cursor/create_plan`, published under its method
// name) is a form too, but it is not a question: its card says what it is.
test('a plan review is labelled as one, and a question stays a question', () => {
  const plan: InputRequestForm = {
    schema: 'station.input-request/v1',
    source: 'harness:cursor',
    requester: 'Cursor',
    message: 'Plan: migrate session storage',
    body: {
      kind: 'form',
      fields: [
        {
          name: 'decision',
          kind: 'choice',
          title: "Approve Cursor's plan?",
          required: true,
          options: [
            { value: 'approve', label: 'Approve' },
            { value: 'reject', label: 'Reject' },
          ],
        },
      ],
    },
  };
  const opened = (toolName: string, eventId: string) =>
    ({
      provider: 'acp',
      threadId: 'thread-plan',
      createdAt: '2026-10-21T00:00:00Z',
      method: 'request.opened',
      eventId,
      requestId: `request-${eventId}`,
      requestType: 'approval',
      title: 'Cursor wants you to review a plan',
      // The adapter's own shape: its payload plus the form.
      payload: { toolCallId: 'call-1', toolName, inputRequest: plan },
    }) as unknown as CanonicalRuntimeEvent;

  const [review] = unansweredApprovalRequests(
    [],
    [opened('cursor/create_plan', 'plan')],
  );
  const view = render(<InputRequestRequest request={review} />);
  expect(screen.getByText('Plan review')).toBeTruthy();
  expect(screen.queryByText('Question')).toBeNull();
  view.unmount();

  const [question] = unansweredApprovalRequests(
    [],
    [opened('cursor/ask_question', 'question')],
  );
  render(<InputRequestRequest request={question} />);
  expect(screen.queryByText('Question')).toBeNull();
  expect(screen.getByText("Approve Cursor's plan?")).toBeTruthy();
  expect(screen.queryByText('Plan review')).toBeNull();
});

test('one agent question leads with its prompt and shows sharing guidance only when typing', () => {
  const { container } = render(
    <InputRequestCard
      form={{
        ...HARNESS,
        body: { kind: 'form', fields: [HARNESS.body.fields[0]] },
      }}
      onRespond={respond}
    />,
  );
  const form = screen.getByRole('form', { name: 'Answer Claude Code' });
  expect(form.firstElementChild?.textContent).toBe('Claude Code');
  expect(screen.getByRole('group', { name: 'Which colour?' })).toBeTruthy();
  expect(form.textContent).not.toMatch(
    /needs your input|Question|has questions|Colour|required|Share only/,
  );
  fireEvent.click(screen.getByRole('radio', { name: /Other/ }));
  expect(
    screen
      .getByText(/Share only/)
      .closest('.action-row')
      ?.contains(screen.getByRole('button', { name: 'Send' })),
  ).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /Blue/ }));
  expect(container.textContent).not.toContain('Share only');
});

test('a tool server gets a sharing reminder even when it offers only choices', () => {
  const form = inputRequestFromMcpElicitation('Trail Maps', {
    message: 'Choose a map for the report.',
    requestedSchema: {
      type: 'object',
      properties: {
        map: { type: 'string', title: 'Map', enum: ['Terrain', 'Streets'] },
      },
      required: ['map'],
    },
  })!;
  render(<InputRequestCard form={form} onRespond={respond} />);
  expect(screen.getByRole('radio', { name: 'Terrain' })).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(
    screen.getByText(/Share only what you would give Trail Maps directly/),
  ).toBeTruthy();
});

test('a free text round marks optional fields and gives one reminder by Send', () => {
  render(
    <InputRequestCard
      form={{
        ...HARNESS,
        source: 'harness:codex',
        requester: 'Codex',
        body: {
          kind: 'form',
          fields: [
            {
              kind: 'string',
              name: 'place',
              title: 'Where should we meet?',
              required: true,
            },
            {
              kind: 'string',
              name: 'time',
              title: 'What time?',
              required: false,
            },
          ],
        },
      }}
      onRespond={respond}
    />,
  );
  expect(
    screen
      .getByRole('textbox', { name: 'Where should we meet?' })
      .getAttribute('aria-required'),
  ).toBe('true');
  expect(
    screen
      .getByRole('textbox', { name: 'What time? (optional)' })
      .getAttribute('aria-required'),
  ).toBe('false');
  expect(
    screen
      .getByText(/Share only/)
      .closest('.action-row')
      ?.contains(screen.getByRole('button', { name: 'Send' })),
  ).toBe(true);
});

test.each([
  ['accepted', undefined, 'Answered'],
  ['declined', undefined, 'Declined'],
  ['expired', undefined, 'Expired'],
  ['accepted', 'Ada', 'Answered by Ada'],
  ['declined', 'Ada', 'Declined by Ada'],
] as const)(
  'a question that was %s (by %s) records the prompts and outcome',
  (outcome, decidedBy, label) => {
    const { container } = render(
      <InputRequestRecordRow
        record={{
          requestId: 'r',
          threadId: 't',
          eventId: 'e',
          kind: 'form',
          requester: 'Claude Code',
          message: 'Which colour?',
          questions: ['Which colour?', 'Which features?'],
          outcome,
          ...(decidedBy ? { decidedBy } : {}),
        }}
      />,
    );
    expect(container.textContent).toBe(
      `Which colour? Which features? · ${label}`,
    );
  },
);

test('only the one-hour form timeout explains the missing answer and offers no replay', () => {
  const record = {
    requestId: 'q',
    threadId: 't',
    eventId: 'e',
    kind: 'form',
    requester: 'Tool',
    message: 'Who?',
    outcome: 'expired',
  } as const;
  const { container, rerender } = render(
    <InputRequestRecordRow record={record} />,
  );
  expect(container.textContent).toContain('Expired');
  expect(container.textContent).not.toContain('after an hour');
  rerender(
    <InputRequestRecordRow
      record={{ ...record, formExpiredAfterHour: true }}
    />,
  );
  expect(container.textContent).toContain(
    'This form expired after an hour. No answer was sent.',
  );
  expect(container.querySelector('button')).toBeNull();
  rerender(
    <InputRequestRecordRow
      record={{ ...record, questions: ['Who?'], formExpiredAfterHour: true }}
    />,
  );
  expect(container.textContent).toBe(
    'Who? · This form expired after an hour. No answer was sent.',
  );
  expect(container.querySelector('button')).toBeNull();
});
