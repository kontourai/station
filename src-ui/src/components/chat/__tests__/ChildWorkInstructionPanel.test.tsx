/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { clear, get } from 'idb-keyval';
import { type ComponentProps, useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  writeGate: undefined as
    | { entered: () => void; released: Promise<void> }
    | undefined,
  send: vi.fn(),
  showSurface: vi.fn(),
  history: {
    data: {
      pages: [
        {
          entries: [] as Array<{
            clientInputId: string;
            childId?: string;
            turnId?: string;
            text: string;
            delivery: 'delivered' | 'refused' | 'indeterminate';
            createdAt?: string;
            principal?: { id?: string; display: string };
            clientOrigin?: { reported: { surface: string } };
          }>,
        },
      ],
    },
    isPending: false,
    isSuccess: true,
    isError: false,
    error: null as Error | null,
    hasNextPage: false,
    isFetchingNextPage: false,
    refetch: vi.fn(async () => ({})),
    fetchNextPage: vi.fn(),
  },
  authority: {
    status: 'ready',
    namespace: 'owner',
    observation: { grant: { kind: 'operator' } },
  },
}));
vi.mock('idb-keyval', async (importOriginal) => {
  const actual = await importOriginal<typeof import('idb-keyval')>();
  const afterWrite = async () => {
    const gate = mocks.writeGate;
    if (!gate) return;
    mocks.writeGate = undefined;
    gate.entered();
    await gate.released;
  };
  return {
    ...actual,
    set: async <T,>(key: IDBValidKey, value: T) => {
      await actual.set(key, value);
      await afterWrite();
    },
    update: async <T,>(
      key: IDBValidKey,
      updater: (value: T | undefined) => T,
    ) => {
      await actual.update(key, updater);
      await afterWrite();
    },
  };
});
vi.mock('@kontourai/station-sdk', () => ({
  useChildWorkInstructionsQuery: () => mocks.history,
  useChildWorkTranscriptQuery: () => ({
    ...mocks.history,
    data: {
      pages: [
        {
          entries: [
            { message: 0, kind: 'text', role: 'user', text: 'Initial task' },
            {
              message: 1,
              kind: 'text',
              role: 'user',
              text: 'Check the report',
            },
            {
              message: 2,
              kind: 'text',
              role: 'user',
              text: 'Another native prompt',
            },
          ],
        },
      ],
    },
  }),
  useSteerChildWorkMutation: () => ({
    mutateAsync: mocks.send,
    isPending: false,
  }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => mocks.authority,
}));

vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => mocks.showSurface,
}));

import { ChildChatContext } from '../../chat-dock/ChildChatNavigationContext';
import { ConversationConnectionProvider } from '../../conversation/ConversationConnectionContext';
import { ChildWorkInstructionPanel } from '../ChildWorkInstructionPanel';
import type { ChildTranscriptInstructions } from '../childInstructionTimeline';
import { MessageDeliveryNote } from '../message-bubble/MessageDeliveryNote';
import { SubagentTranscriptCard } from '../SubagentTranscriptCard';
import { UIBlockActionsContext } from '../UIBlockActionsContext';

type PanelProps = ComponentProps<typeof ChildWorkInstructionPanel>;
const published = vi.fn<(value: ChildTranscriptInstructions | null) => void>();

/**
 * A child reader's composer with a stand-in transcript: what the panel
 * publishes, drawn with the real delivery note and its own port.
 */
function ChildReader({
  composer,
  ...props
}: Omit<PanelProps, 'composer'> & {
  composer: Omit<NonNullable<PanelProps['composer']>, 'onInstructions'>;
}) {
  const [timeline, setTimeline] = useState<ChildTranscriptInstructions | null>(
    null,
  );
  return (
    <>
      <ol aria-label="Transcript">
        {timeline?.entries.map((entry) => (
          <li key={entry.clientInputId}>
            <p>{entry.text}</p>
            {entry.attribution && <small>{entry.attribution}</small>}
            <MessageDeliveryNote
              state={entry.delivery.state}
              port={entry.delivery.port}
            />
          </li>
        ))}
      </ol>
      <ChildWorkInstructionPanel
        {...props}
        composer={{
          ...composer,
          onInstructions: (value) => {
            published(value);
            setTimeline(value);
          },
        }}
      />
    </>
  );
}

beforeEach(async () => {
  await clear();
  mocks.writeGate = undefined;
  mocks.send.mockReset();
  mocks.history.isError = false;
  mocks.history.isSuccess = true;
  mocks.history.error = null;
  mocks.history.hasNextPage = false;
  mocks.history.fetchNextPage.mockReset();
  published.mockReset();
  mocks.history.refetch.mockImplementation(async () => ({
    data: mocks.history.data,
  }));
  mocks.history.data = { pages: [{ entries: [] }] };
  mocks.authority.observation.grant = { kind: 'operator' };
});
afterEach(cleanup);
function panel(turnId = 'turn', allowed = true, name = 'Worker') {
  return (
    <UIBlockActionsContext.Provider
      value={{ submitForm: () => {}, canSendChildInstruction: allowed }}
    >
      <ChildWorkInstructionPanel
        historyAvailable
        threadId="parent"
        childId="child"
        turnId={turnId}
        running
        name={name}
      />
    </UIBlockActionsContext.Provider>
  );
}

function view(turnId = 'turn', allowed = true, name = 'Worker') {
  return render(panel(turnId, allowed, name));
}

test('a reopened child draft stays bound to the turn on which it was typed', async () => {
  const drafts = new Map();
  const child = (turnId: string, canContinue = true) => (
    <ChildWorkInstructionPanel
      threadId="parent"
      childId="child"
      name="Worker"
      turnId={turnId}
      running
      historyAvailable
      composer={{
        run: { engineLabel: 'Codex', model: 'example-model' },
        canContinue,
        drafts,
        onInstructions: published,
      }}
    />
  );
  const first = render(child('turn-one'));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), {
    target: { value: 'Check this result' },
  });
  first.unmount();
  const next = render(child('turn-two'));
  expect(await screen.findByDisplayValue('Check this result')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(
    'The subagent turn changed. This instruction was not sent.',
  );
  expect(mocks.send).not.toHaveBeenCalled();
  next.rerender(child('turn-two', false));
  expect(screen.queryByRole('textbox')).toBeNull();
});

test('sends only to the named child and keeps the same request after an uncertain response', async () => {
  mocks.send
    .mockResolvedValueOnce({ outcome: 'indeterminate' })
    .mockResolvedValueOnce({ outcome: 'steered' });
  render(
    <ChildReader
      threadId="parent"
      childId="child"
      name="Worker"
      turnId="turn"
      running
      historyAvailable
      composer={{
        run: { engineLabel: 'Codex', model: 'example-model' },
        canContinue: true,
      }}
    />,
  );
  const input = await screen.findByRole('textbox', { name: 'Message' });
  expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
  expect(screen.queryByText('This subagent accepts text only.')).toBeNull();
  fireEvent.change(input, { target: { value: 'Please check this' } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  // The saved instruction is the transcript's message, with its delivery.
  const transcript = screen.getByRole('list', { name: 'Transcript' });
  await within(transcript).findAllByText('May have reached the agent');
  expect(within(transcript).getByText('Please check this')).toBeTruthy();
  expect(
    screen.getByText('Check or discard your last instruction to send another.'),
  ).toBeTruthy();
  const first = mocks.send.mock.calls[0][0];
  expect(first).toMatchObject({
    threadId: 'parent',
    childId: 'child',
    turnId: 'turn',
    input: 'Please check this',
  });
  fireEvent.click(
    within(transcript).getByRole('button', { name: 'Check if it arrived' }),
  );
  await within(transcript).findByText('Station still can’t confirm it.');
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.history.refetch).toHaveBeenCalled();
  expect(
    (
      await get<{ clientInputId: string }>(
        'child-steer:' + JSON.stringify(['owner', 'parent', 'child']),
      )
    )?.clientInputId,
  ).toBe(first.clientInputId);
});

test('a child reader missing its Station lease cannot offer image upload using the active host', async () => {
  render(
    <ConversationConnectionProvider
      value={{ apiBase: 'https://other.example' }}
    >
      <ChildWorkInstructionPanel
        threadId="parent"
        childId="child"
        turnId="turn"
        name="Worker"
        running
        historyAvailable
        composer={{
          canContinue: true,
          run: { images: true },
          onInstructions: published,
        }}
      />
    </ConversationConnectionProvider>,
  );
  await screen.findByRole('textbox', { name: 'Message' });
  expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull();
});

test('a writable child sends a staged screenshot without text and retains only its reference while delivery is uncertain', async () => {
  const key = 'child-steer:' + JSON.stringify(['owner', 'parent', 'child']);
  const ref = {
    source: 'current-composer' as const,
    kind: 'image' as const,
    clientAttachmentId: 'chosen',
    stageId: 'stage_image',
    digest: `sha256-${'0'.repeat(64)}` as const,
    name: 'screen.png',
    mimeType: 'image/png' as const,
    size: 3,
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  const files = [
    {
      id: 'chosen',
      name: ref.name,
      type: ref.mimeType,
      size: ref.size,
      data: 'data:image/png;base64,YWJj',
    },
  ];
  const stages = [
    {
      clientAttachmentId: 'chosen',
      stageId: ref.stageId,
      name: ref.name,
      mimeType: ref.mimeType,
      size: ref.size,
      state: 'complete' as const,
      delivery: 'staged' as const,
      progress: 1,
      reference: ref,
    },
  ];
  const client = await import('@kontourai/station-sdk/client');
  const reconcile = vi
    .spyOn(client, 'reconcileAttachmentStages')
    .mockResolvedValue([
      { state: 'complete', stageId: ref.stageId, reference: ref },
    ]);
  mocks.send.mockResolvedValue({ outcome: 'indeterminate' });
  try {
    render(
      <ChildReader
        threadId="parent"
        childId="child"
        name="Worker"
        turnId="turn"
        running
        historyAvailable
        composer={{
          canContinue: true,
          run: { images: true, engineLabel: 'Codex' },
          drafts: new Map([[key, { text: '', turnId: 'turn', files, stages }]]),
        }}
      />,
    );
    expect(
      await screen.findByRole('button', { name: 'Attach files' }),
    ).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await within(
      screen.getByRole('list', { name: 'Transcript' }),
    ).findAllByText('May have reached the agent');
    expect(published.mock.lastCall?.[0]?.entries.at(-1)).toMatchObject({
      text: '',
      images: ['screen.png'],
      delivery: { state: 'unconfirmed' },
    });
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      threadId: 'parent',
      childId: 'child',
      turnId: 'turn',
      input: { text: '', attachmentRefs: [ref] },
    });
    const saved = await get(key);
    expect(saved).toMatchObject({ attachmentRefs: [ref] });
    expect(JSON.stringify(saved)).not.toContain('data:image');
  } finally {
    reconcile.mockRestore();
  }
});

test('concurrent panels claim one durable instruction before dispatch', async () => {
  mocks.send.mockResolvedValue({ outcome: 'indeterminate' });
  const a = view('turn', true, 'A');
  const b = view('turn', true, 'B');
  const inputA = await within(a.container).findByLabelText('Send to A');
  const inputB = await within(b.container).findByLabelText('Send to B');
  fireEvent.change(inputA, { target: { value: 'First instruction' } });
  fireEvent.click(within(a.container).getByRole('button', { name: 'Send' }));
  await within(a.container).findAllByText('May have reached the agent');
  fireEvent.change(inputB, { target: { value: 'Second instruction' } });
  fireEvent.click(within(b.container).getByRole('button', { name: 'Send' }));
  await within(b.container).findByText(
    'Another instruction is awaiting confirmation.',
  );
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect((inputB as HTMLTextAreaElement).value).toBe('Second instruction');
  a.unmount();
  b.unmount();
  view();
  expect(
    await screen.findByText('Saved instruction: First instruction'),
  ).toBeTruthy();
});

test('an older response cannot clear a later uncertain instruction', async () => {
  let finishFirst!: (result: { outcome: string }) => void;
  mocks.send
    .mockImplementationOnce(
      () =>
        new Promise<{ outcome: string }>((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValue({ outcome: 'indeterminate' });
  const a = view('turn', true, 'A');
  const b = view('turn', true, 'B');
  const inputA = await within(a.container).findByLabelText('Send to A');
  const inputB = await within(b.container).findByLabelText('Send to B');
  fireEvent.change(inputA, { target: { value: 'First instruction' } });
  fireEvent.click(within(a.container).getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  const first = mocks.send.mock.calls[0][0];
  const key = `child-steer:${JSON.stringify(['owner', 'parent', 'child'])}`;
  expect(await get(key)).toMatchObject({ clientInputId: first.clientInputId });
  mocks.history.data = {
    pages: [
      { entries: [{ ...first, text: first.input, delivery: 'delivered' }] },
    ],
  };
  // History can settle the existing panel before another panel loads its outbox.
  a.rerender(panel('turn', true, 'A'));
  await waitFor(async () => expect(await get(key)).toBeNull());
  const checking = view('turn', true, 'Checking');
  await within(checking.container).findByLabelText('Send to Checking');
  expect(
    within(checking.container).getByText('First instruction'),
  ).toBeTruthy();
  expect(
    within(checking.container).queryByText(
      'Saved instruction: First instruction',
    ),
  ).toBeNull();
  expect(
    await get(`child-steer:${JSON.stringify(['owner', 'parent', 'child'])}`),
  ).toBeNull();
  fireEvent.change(inputB, { target: { value: 'Second instruction' } });
  fireEvent.click(within(b.container).getByRole('button', { name: 'Send' }));
  await within(b.container).findAllByText('May have reached the agent');
  const second = mocks.send.mock.calls[1][0];
  expect(
    (within(a.container).getByLabelText('Send to A') as HTMLTextAreaElement)
      .disabled,
  ).toBe(true);
  finishFirst({ outcome: 'steered' });
  await waitFor(() =>
    expect(
      (within(a.container).getByLabelText('Send to A') as HTMLTextAreaElement)
        .disabled,
    ).toBe(false),
  );
  expect(within(a.container).getByText('Sent to the subagent.')).toBeTruthy();
  expect(await get(key)).toMatchObject({ clientInputId: second.clientInputId });
  a.unmount();
  b.unmount();
  checking.unmount();
  view('new-turn');
  expect(
    await screen.findByText('Saved instruction: Second instruction'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Check if it arrived' }));
  await screen.findByText('Station still can’t confirm it.');
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(
    (
      await get<{ clientInputId: string }>(
        'child-steer:' + JSON.stringify(['owner', 'parent', 'child']),
      )
    )?.clientInputId,
  ).toBe(second.clientInputId);
});

test('freezes editing until the instruction is durably saved', async () => {
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  mocks.writeGate = { entered, released };
  mocks.send.mockResolvedValue({ outcome: 'indeterminate' });
  const rendered = view();
  const input = await screen.findByLabelText('Send to Worker');
  fireEvent.change(input, { target: { value: 'Original instruction' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await started;
  const disabled = (input as HTMLTextAreaElement).disabled;
  fireEvent.change(input, { target: { value: 'Changed during save' } });
  release();
  await screen.findAllByText('May have reached the agent');
  expect(disabled).toBe(true);
  expect(mocks.send.mock.calls[0][0].input).toBe('Original instruction');
  expect(
    await get(`child-steer:${JSON.stringify(['owner', 'parent', 'child'])}`),
  ).toMatchObject({ input: 'Original instruction' });
  rendered.unmount();
  view();
  expect(
    await screen.findByText('Saved instruction: Original instruction'),
  ).toBeTruthy();
});

test('a changed child turn refuses the composed instruction', async () => {
  const rendered = view();
  fireEvent.change(await screen.findByLabelText('Send to Worker'), {
    target: { value: 'Do this' },
  });
  rendered.rerender(
    <UIBlockActionsContext.Provider
      value={{ submitForm: () => {}, canSendChildInstruction: true }}
    >
      <ChildWorkInstructionPanel
        historyAvailable
        threadId="parent"
        childId="child"
        turnId="new-turn"
        running
        name="Worker"
      />
    </UIBlockActionsContext.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText(/turn changed/)).toBeTruthy();
  expect(mocks.send).not.toHaveBeenCalled();
});

test('read-only viewers and children without an active supported turn cannot send', async () => {
  const rendered = view('turn', false);
  expect(
    await screen.findByText('You cannot send to this subagent.'),
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  rendered.rerender(
    <UIBlockActionsContext.Provider
      value={{ submitForm: () => {}, canSendChildInstruction: true }}
    >
      <ChildWorkInstructionPanel
        historyAvailable
        threadId="parent"
        childId="child"
        running
        name="Worker"
      />
    </UIBlockActionsContext.Provider>,
  );
  expect(
    await screen.findByText('This subagent cannot receive instructions.'),
  ).toBeTruthy();
});

test('a remounted child keeps the exact uncertain request and shows recorded delivery', async () => {
  mocks.send
    .mockResolvedValueOnce({ outcome: 'indeterminate' })
    .mockResolvedValueOnce({ outcome: 'steered' });
  const rendered = view();
  fireEvent.change(await screen.findByLabelText('Send to Worker'), {
    target: { value: 'Remember this' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findAllByText('May have reached the agent');
  const first = mocks.send.mock.calls[0][0];
  rendered.unmount();
  mocks.history.data = {
    pages: [
      {
        entries: [
          {
            clientInputId: first.clientInputId,
            childId: first.childId,
            turnId: first.turnId,
            text: 'Remember this',
            delivery: 'indeterminate',
            principal: { display: 'Brian' },
            clientOrigin: { reported: { surface: 'mobile' } },
          },
        ],
      },
    ],
  };
  view('new-turn');
  expect(await screen.findByText(/Brian · mobile/)).toBeTruthy();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Check if it arrived' }),
  );
  await screen.findByText('Station still can’t confirm it.');
  expect(mocks.send).toHaveBeenCalledTimes(1);
  expect(mocks.history.refetch).toHaveBeenCalled();
});

test('delivered and uncertain instructions remain attributed in the parent card', () => {
  mocks.history.data = {
    pages: [
      {
        entries: [
          {
            clientInputId: 'sent',
            text: 'Check the report',
            delivery: 'delivered',
            principal: { display: 'Sender' },
          },
          {
            clientInputId: 'pending',
            text: 'Another request',
            delivery: 'indeterminate',
          },
        ],
      },
    ],
  };
  render(
    <UIBlockActionsContext.Provider
      value={{ submitForm: () => {}, canSendChildInstruction: true }}
    >
      <ChildWorkInstructionPanel
        historyAvailable
        threadId="parent"
        childId="child"
        running
        name="Worker"
      />
    </UIBlockActionsContext.Provider>,
  );
  expect(screen.getByText('Check the report')).toBeTruthy();
  expect(screen.getByText(/Sender ·/)).toBeTruthy();
  expect(screen.getByText('Another request')).toBeTruthy();
});

test('opening the real card transcript keeps the provider prompt once and retains the attributed copy on demand', async () => {
  mocks.history.data = {
    pages: [
      {
        entries: [
          {
            clientInputId: 'sent',
            text: 'Check the report',
            delivery: 'delivered',
            principal: { display: 'Brian' },
          },
        ],
      },
    ],
  };
  const open = vi.fn();
  render(
    <ConversationConnectionProvider value={{ apiBase: 'http://station.test' }}>
      <ChildChatContext.Provider value={open}>
        <UIBlockActionsContext.Provider
          value={{ submitForm: () => {}, canSendChildInstruction: true }}
        >
          <SubagentTranscriptCard
            child={{
              toolAnchor: false,
              provider: 'codex',
              item: {
                producer: 'engine-subagent',
                reporterThreadId: 'parent',
                childId: 'child',
                status: 'completed',
                transcript: {
                  kind: 'codex-thread',
                  threadId: '00000000-0000-4000-8000-000000000001',
                },
              },
            }}
          />
        </UIBlockActionsContext.Provider>
      </ChildChatContext.Provider>
    </ConversationConnectionProvider>,
  );
  expect(
    screen.queryByRole('status', { name: 'Loading instructions' }),
  ).toBeNull();
  expect(screen.queryByText('Check the report')).toBeNull();
  fireEvent.click(screen.getByTestId('subagent-card').querySelector('button')!);
  expect(await screen.findByText('Check the report')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: 'parent', childId: 'child' }),
  );
  expect(screen.getByText('Check the report')).toBeTruthy();
});

function composerPanel() {
  return (
    <ChildWorkInstructionPanel
      threadId="parent"
      childId="child"
      name="Worker"
      turnId="turn"
      running
      historyAvailable
      composer={{
        run: { engineLabel: 'Codex' },
        canContinue: true,
        onInstructions: published,
      }}
    />
  );
}

test('a child reader publishes its sent instructions for the transcript instead of listing them', async () => {
  mocks.history.data = {
    pages: [
      {
        entries: [
          {
            clientInputId: 'sent',
            childId: 'child',
            turnId: 'turn',
            text: 'Check the report',
            createdAt: '2026-11-28T10:00:00Z',
            delivery: 'delivered',
            principal: { id: 'human:local:alex', display: 'Alex' },
          },
          {
            clientInputId: 'refused',
            childId: 'child',
            turnId: 'turn',
            text: 'Another request',
            createdAt: '2026-11-28T10:01:00Z',
            delivery: 'refused',
          },
        ],
      },
    ],
  };
  mocks.history.hasNextPage = true;
  const view = render(composerPanel());
  await screen.findByRole('textbox', { name: 'Message' });
  const timeline = published.mock.lastCall?.[0];
  expect(timeline?.entries).toMatchObject([
    {
      clientInputId: 'sent',
      text: 'Check the report',
      attribution: 'Sent by Alex',
      delivery: { state: 'delivered' },
      reachedEngine: true,
    },
    {
      clientInputId: 'refused',
      delivery: { state: 'not-sent' },
      reachedEngine: false,
    },
  ]);
  // Paging belongs to the transcript now.
  timeline?.later?.load();
  expect(mocks.history.fetchNextPage).toHaveBeenCalledOnce();
  // The panel itself lists none of them, and has no history disclosure.
  expect(screen.queryByText('Check the report')).toBeNull();
  expect(screen.queryByText(/Instruction history/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull();
  view.unmount();
  expect(published).toHaveBeenLastCalledWith(null);
});

test('a child reader keeps a failed instruction read and its Retry beside the composer', async () => {
  mocks.history.isError = true;
  mocks.history.isSuccess = false;
  mocks.history.error = new Error('Station fixture unavailable');
  render(composerPanel());
  const region = await screen.findByRole('region', {
    name: 'Subagent instructions',
  });
  expect(within(region).getByText("Couldn't load instructions")).toBeTruthy();
  mocks.history.refetch.mockClear();
  fireEvent.click(within(region).getByRole('button', { name: 'Retry' }));
  expect(mocks.history.refetch).toHaveBeenCalledOnce();
});
