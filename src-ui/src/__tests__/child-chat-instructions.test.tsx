// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  ChildWorkInstruction,
  ChildWorkItem,
  ChildWorkTranscriptEntry,
} from '@kontourai/station-contracts/child-work';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createUiModuleGraph } from '../../../scripts/lib/ui-module-graph.mjs';
import {
  assertNoImportsSurvive,
  resolveCssImports,
} from '../../../tests/helpers/css-cascade-fixture';
import { ChildChatNavigation } from '../components/chat-dock/ChildChatNavigation';
import {
  ChildChatOutlet,
  childChatTarget,
} from '../components/chat-dock/ChildChatNavigationContext';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { childWorkGlobalStore } from '../contexts/child-work-global-store';
import { PreviewProvider } from '../contexts/PreviewContext';

/**
 * The subagent reader as the dock mounts it: the real instruction panel
 * publishes what it sent, and the real transcript draws it.
 */

vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
const scope = vi.hoisted(() => ({
  apiBase: 'https://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => scope,
  // An attachment chip reads the host Station without a connections owner here.
  useApiBase: () => ({ apiBase: scope.apiBase }),
}));
const state = vi.hoisted(() => ({
  transcript: [] as ChildWorkTranscriptEntry[],
  instructions: [] as ChildWorkInstruction[],
  instructionsError: false,
  hasLaterInstructions: false,
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
  send: vi.fn(),
  sessions: [] as unknown[],
  data: undefined as
    | { pages: { entries: ChildWorkInstruction[] }[] }
    | undefined,
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useOrchestrationSessionsQuery: () => ({
    data: state.sessions,
    isSuccess: true,
  }),
  useChildWorkTranscriptTailQuery: () => ({
    data: { pages: [{ entries: state.transcript }] },
    isSuccess: true,
    isPending: false,
    isError: false,
    error: null,
    reload: vi.fn(),
    refreshLatest: vi.fn(),
    hasPreviousPage: false,
    isFetching: false,
    isFetchingPreviousPage: false,
    fetchPreviousPage: vi.fn(),
    hasLaterPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    latestError: null,
  }),
  useChildWorkInstructionsQuery: () => {
    // One read is one object, as React Query keeps it between renders.
    if (state.data?.pages[0].entries !== state.instructions)
      state.data = { pages: [{ entries: state.instructions }] };
    const data = state.data;
    return state.instructionsError
      ? {
          data: undefined,
          isPending: false,
          isSuccess: false,
          isError: true,
          error: new Error('Instructions fixture unavailable'),
          hasNextPage: false,
          isFetchingNextPage: false,
          refetch: state.refetch,
          fetchNextPage: state.fetchNextPage,
        }
      : {
          data,
          isPending: false,
          isSuccess: true,
          isError: false,
          error: null,
          hasNextPage: state.hasLaterInstructions,
          isFetchingNextPage: false,
          refetch: state.refetch,
          fetchNextPage: state.fetchNextPage,
        };
  },
  useSteerChildWorkMutation: () => ({
    mutateAsync: state.send,
    isPending: false,
  }),
}));

const connection = { apiBase: scope.apiBase, requestScope: scope };
const child = {
  producer: 'engine-subagent',
  reporterThreadId: 'parent',
  childId: 'child',
  status: 'running',
  title: 'Review files',
  transcript: { kind: 'codex-thread', threadId: 'child' },
  controls: { steer: { turnId: 'turn' } },
} as ChildWorkItem;

function instruction(
  clientInputId: string,
  text: string,
  createdAt: string,
  delivery: ChildWorkInstruction['delivery'],
  extra: Partial<ChildWorkInstruction> = {},
): ChildWorkInstruction {
  return {
    childId: 'child',
    turnId: 'turn',
    clientInputId,
    text,
    createdAt,
    delivery,
    ...extra,
  };
}

beforeEach(async () => {
  await clear();
  state.sessions = [
    {
      threadId: 'parent',
      childWork: {
        children: {
          observability: 'reported',
          running: [child],
          observedAt: '2026-11-28T10:00:00Z',
        },
      },
    },
  ];
  state.transcript = [
    { message: 0, kind: 'text', role: 'user', text: 'Inspect the files' },
    { message: 1, kind: 'text', role: 'assistant', text: 'Reading.' },
    // Codex records a steered instruction as the child's own prompt.
    { message: 2, kind: 'text', role: 'user', text: 'Check the tests too' },
    { message: 3, kind: 'text', role: 'assistant', text: 'Tests pass.' },
  ];
  state.instructions = [];
  state.instructionsError = false;
  state.hasLaterInstructions = false;
  state.refetch.mockImplementation(async () => ({ data: state.data }));
});
afterEach(() => {
  cleanup();
  childWorkGlobalStore.reset();
  state.refetch.mockReset();
  state.fetchNextPage.mockReset();
  state.send.mockReset();
});

type AskParent = (
  message: string,
) => Promise<
  | { kind: 'queued' }
  | { kind: 'sent'; messageId: string }
  | { kind: 'failed'; reason: string }
>;
function reader(ask?: AskParent, authorityKey?: string) {
  return render(readerContent(ask, authorityKey));
}
function readerContent(
  ask?: AskParent,
  authorityKey = scope.authorityKey,
  target = child,
) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <PreviewProvider>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'owner',
            observation: {
              schemaVersion: 1,
              environmentId: 'station',
              principal: { kind: 'human', id: 'human:local:me' },
              grant: { kind: 'operator' },
            } as never,
          }}
        >
          <ConversationConnectionProvider value={connection}>
            <ChildChatNavigation
              dockOutlet
              rootKey="parent"
              title="Parent chat"
              initialChild={childChatTarget(target, connection)}
              writableParent={{
                threadId: 'parent',
                apiBase: scope.apiBase,
                authorityKey,
                ask,
              }}
            >
              <ChildChatOutlet />
            </ChildChatNavigation>
          </ConversationConnectionProvider>
        </AuthorityPersistenceContext.Provider>
      </PreviewProvider>
    </QueryClientProvider>
  );
}

async function transcriptRows() {
  const transcript = await screen.findByRole('log', {
    name: 'Conversation transcript',
  });
  await within(transcript).findByText('Tests pass.');
  return { transcript };
}

test('sent instructions are the transcript’s own messages, in the order sent, each with its delivery', async () => {
  state.instructions = [
    instruction(
      'echoed',
      'Check the tests too',
      '2026-11-28T10:01:00Z',
      'delivered',
      {
        principal: { id: 'human:local:alex', kind: 'human', display: 'Alex' },
      },
    ),
    instruction('refused', 'Also lint', '2026-11-28T10:02:00Z', 'refused'),
    instruction(
      'unsure',
      'And format',
      '2026-11-28T10:03:00Z',
      'indeterminate',
    ),
  ];
  reader();
  const { transcript } = await transcriptRows();
  await within(transcript).findByText('And format');
  const roles = [
    ...transcript.querySelectorAll<HTMLElement>('[data-message-role]'),
  ].map((row) => row.getAttribute('data-message-role'));
  expect(roles).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
    'user',
    'user',
  ]);
  const text = transcript.textContent ?? '';
  // The engine's copy of the delivered instruction is drawn once, as the
  // operator's message with its sender.
  expect(within(transcript).getAllByText('Check the tests too')).toHaveLength(
    1,
  );
  expect(within(transcript).getByText('Sent by Alex')).toBeTruthy();
  const order = [
    'Inspect the files',
    'Check the tests too',
    'Tests pass.',
    'Also lint',
    'And format',
  ].map((part) => text.indexOf(part));
  expect(
    order.every(
      (at, index) => at >= 0 && (index === 0 || at > order[index - 1]),
    ),
  ).toBe(true);
  // The refused one reads Not sent, the uncertain one may have reached it.
  const refused = within(transcript)
    .getByText('Also lint')
    .closest('[data-message-role]');
  expect(refused?.textContent).toContain('Not sent');
  const unsure = within(transcript)
    .getByText('And format')
    .closest('[data-message-role]');
  expect(unsure?.textContent).toContain('May have reached the agent');
  // No second list of the same instructions under the transcript.
  expect(screen.queryByText(/Instruction history/)).toBeNull();
  expect(document.querySelector('.child-instructions details')).toBeNull();
});

test('an instruction being sent is the last message, and its Check asks Station without sending again', async () => {
  state.send.mockResolvedValue({ outcome: 'indeterminate' });
  reader();
  const { transcript } = await transcriptRows();
  const input = await screen.findByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'Please check the docs' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(transcript.querySelectorAll('[data-message-role]').length).toBe(5),
  );
  const rows = transcript.querySelectorAll<HTMLElement>('[data-message-role]');
  const last = rows[rows.length - 1];
  expect(last.getAttribute('data-message-role')).toBe('user');
  expect(within(last).getByText('Please check the docs')).toBeTruthy();
  expect(
    (await within(last).findAllByText('May have reached the agent'))[0],
  ).toBeTruthy();
  const panel = screen.getByRole('region', { name: 'Subagent instructions' });
  expect(
    within(panel).getByText(
      'Check or discard your last instruction to send another.',
    ),
  ).toBeTruthy();
  state.refetch.mockClear();
  fireEvent.click(
    within(last).getByRole('button', { name: 'Check if it arrived' }),
  );
  await within(last).findByText('Station still can’t confirm it.');
  expect(state.refetch).toHaveBeenCalled();
  expect(state.send).toHaveBeenCalledTimes(1);
  expect(state.send.mock.calls[0][0]).toMatchObject({
    threadId: 'parent',
    childId: 'child',
    turnId: 'turn',
    input: 'Please check the docs',
  });
});

test('a failed read of instructions offers Retry beside the composer', async () => {
  state.instructionsError = true;
  reader();
  await transcriptRows();
  const panel = await screen.findByRole('region', {
    name: 'Subagent instructions',
  });
  expect(within(panel).getByText("Couldn't load instructions")).toBeTruthy();
  fireEvent.click(within(panel).getByRole('button', { name: 'Retry' }));
  expect(state.refetch).toHaveBeenCalledOnce();
});

test('later instructions load from the end of the transcript', async () => {
  state.instructions = [
    instruction(
      'first',
      'Check the tests too',
      '2026-11-28T10:01:00Z',
      'delivered',
    ),
  ];
  state.hasLaterInstructions = true;
  reader();
  const { transcript } = await transcriptRows();
  const later = await screen.findByRole('button', {
    name: 'Show later instructions',
  });
  // After every message: what is not read yet is newer than all of them.
  expect(
    transcript.compareDocumentPosition(later) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(later);
  expect(state.fetchNextPage).toHaveBeenCalledOnce();
});

test('inline instructions fit desktop and phone panes in both themes', async () => {
  state.instructions = [
    instruction(
      'echoed',
      'Check the tests too',
      '2026-11-28T10:01:00Z',
      'delivered',
      {
        principal: { id: 'human:local:alex', kind: 'human', display: 'Alex' },
        attachments: [
          {
            name: 'failing-test-screenshot-with-a-long-name.png',
            digest: `sha256-${'0'.repeat(64)}`,
            clientAttachmentId: 'shot',
          },
        ],
      },
    ),
    instruction('refused', 'Also lint', '2026-11-28T10:02:00Z', 'refused'),
    instruction(
      'unsure',
      'And format every file the change touched',
      '2026-11-28T10:03:00Z',
      'indeterminate',
    ),
  ];
  state.hasLaterInstructions = true;
  const view = reader();
  await transcriptRows();
  await screen.findByRole('button', { name: 'Show later instructions' });
  await screen.findByRole('textbox', { name: 'Message' });
  const activeReader = view.container.innerHTML;
  view.unmount();
  state.sessions = [
    {
      provider: 'codex',
      threadId: 'parent',
      childWork: {
        children: {
          observability: 'reported',
          running: [],
          settled: [
            {
              ...child,
              status: 'failed',
              result: {
                source: 'provider-error',
                summary: 'The build command exited early.',
              },
            },
          ],
        },
      },
    },
  ];
  const ended = reader();
  await screen.findByText('Failed', {
    selector: '.child-parent-bar__row span',
  });
  const result = screen.getByText('Provider error');
  expect(result.closest('details')?.textContent).toContain(
    'The build command exited early.',
  );
  const settledReader = ended.container.innerHTML;
  ended.unmount();
  showUnsteerableChild();
  const asking = reader(vi.fn());
  await transcriptRows();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Ask through parent' }),
  );
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Message to parent chat' }),
    { target: { value: 'Test the retry path.' } },
  );
  const requestReader = asking.container.innerHTML;
  const graph = createUiModuleGraph();
  const stylesheets = [
    ...graph.closure(
      [
        'src-ui/src/components/chat/ChatMessageList.tsx',
        'src-ui/src/components/chat/ChildWorkInstructionPanel.tsx',
        'src-ui/src/components/chat/ChatInputArea.tsx',
        // The Steer mark's owner, loaded by the dock's own chat.
        'src-ui/src/components/chat/QueuedMessages.tsx',
        'src-ui/src/components/chat-dock/ChildChatNavigation.tsx',
        'src-ui/src/workspace-panes/agents/ChildWorkTranscript.tsx',
      ],
      { followDynamic: false },
    ),
  ].filter((path) => path.endsWith('.css'));
  const styles = ['src-ui/src/index.css', ...stylesheets]
    .map((path) => resolveCssImports(resolve(path)))
    .join('\n');
  assertNoImportsSurvive(styles);
  const output = resolve(
    process.env.STATION_AGENTS_PICTURES ??
      'test-results/child-chat-instructions',
  );
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const width of [1440, 390]) {
      for (const theme of ['dark', 'light']) {
        const page = await browser.newPage({
          // Tall enough that every message shows without scrolling.
          viewport: { width, height: 1500 },
        });
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><style>${styles}</style></head><body style="margin:0"><main style="height:100dvh;display:flex;flex-direction:column">${activeReader}</main></body></html>`,
        );
        // Rows fade in: show each at rest.
        await page.evaluate(() => {
          for (const animation of document.getAnimations())
            if (animation.effect?.getComputedTiming().iterations !== Infinity)
              animation.finish();
          // The latest messages, as the reader opens on them.
          const log = document.querySelector('[role="log"]');
          if (log) log.scrollTop = log.scrollHeight;
        });
        const geometry = await page.evaluate(() => ({
          width: document.documentElement.scrollWidth,
          later: [...document.querySelectorAll('button')]
            .find((button) => button.textContent === 'Show later instructions')
            ?.getBoundingClientRect().height,
          rows: [...document.querySelectorAll('[data-message-role]')].map(
            (row) => row.getBoundingClientRect().right,
          ),
        }));
        expect(geometry.width).toBeLessThanOrEqual(width);
        expect(geometry.later).toBeGreaterThanOrEqual(44);
        expect(geometry.rows.every((right) => right <= width)).toBe(true);
        await page.screenshot({
          path: `${output}/child-instructions-${width}-${theme}.png`,
          fullPage: true,
        });
        await page.setViewportSize({
          width,
          height: width === 390 ? 844 : 900,
        });
        await page.evaluate((html) => {
          document.documentElement.style.setProperty('--safe-bottom', '24px');
          document.querySelector('main')!.innerHTML = html;
          for (const animation of document.getAnimations())
            if (animation.effect?.getComputedTiming().iterations !== Infinity)
              animation.finish();
        }, settledReader);
        const footer = page.getByRole('region', {
          name: 'Subagent instructions',
        });
        const box = await footer.boundingBox();
        expect(box).toBeTruthy();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        expect(box!.y + box!.height).toBeLessThanOrEqual(
          (page.viewportSize()?.height ?? 0) - 24,
        );
        await page.screenshot({
          path: `${output}/settled-${width}-${theme}.png`,
        });
        await page.evaluate((html) => {
          document.querySelector('main')!.innerHTML = html;
        }, requestReader);
        const field = page.getByRole('textbox', {
          name: 'Message to parent chat',
        });
        await field.focus();
        if (width === 390) await page.setViewportSize({ width, height: 410 });
        const send = page.getByRole('button', { name: 'Send to parent' });
        const rect = await send.boundingBox();
        expect(rect!.y).toBeGreaterThanOrEqual(0);
        expect(rect!.y + rect!.height).toBeLessThanOrEqual(
          page.viewportSize()!.height,
        );
        expect(
          await send.evaluate((button) => {
            const box = button.getBoundingClientRect();
            return button.contains(
              document.elementFromPoint(
                box.x + box.width / 2,
                box.y + box.height / 2,
              ),
            );
          }),
        ).toBe(true);
        await page.screenshot({
          path: output + '/ask-parent-' + width + '-' + theme + '.png',
        });
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}, 120_000);

function showUnsteerableChild() {
  state.sessions = [
    {
      threadId: 'parent',
      provider: 'codex',
      childWork: {
        children: {
          observability: 'reported',
          running: [{ ...child, controls: { stop: 'provider-task-stop' } }],
        },
      },
    },
  ];
}
test('asking through the parent posts the visible addressed text to that chat only', async () => {
  showUnsteerableChild();
  const send = vi
    .fn()
    .mockResolvedValue({ kind: 'sent', messageId: 'event-42' });
  reader(send);
  await transcriptRows();
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Ask through parent' }),
  );
  expect(screen.getByText(/parent decides/i)).toBeTruthy();
  const field = screen.getByRole('textbox', { name: /parent chat/i });
  fireEvent.change(field, { target: { value: 'Test the retry path.' } });
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText(/For “Review files”/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send to parent' }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      'For “Review files”: Test the retry path.',
    ),
  );
  expect(state.send).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(await screen.findByText('Sent to “Parent chat”'));
  await waitFor(() =>
    expect(window.location.hash).toBe('#station-message=event-42'),
  );
  expect(
    screen.queryByRole('button', { name: 'Ask through parent' }),
  ).toBeNull();
});
test('the relay is absent without a writable parent, on another authority and for steerable children', async () => {
  showUnsteerableChild();
  reader();
  await transcriptRows();
  expect(
    await screen.findByRole('button', { name: 'Open parent' }),
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Ask through parent' }),
  ).toBeNull();
  cleanup();
  reader(vi.fn(), 'other-station');
  await transcriptRows();
  expect(
    await screen.findByRole('button', { name: 'Open parent' }),
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Ask through parent' }),
  ).toBeNull();
  cleanup();
  state.sessions = [
    {
      threadId: 'parent',
      provider: 'codex',
      childWork: { children: { observability: 'reported', running: [child] } },
    },
  ];
  reader(vi.fn());
  await transcriptRows();
  expect(await screen.findByRole('textbox')).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: 'Ask through parent' }),
  ).toBeNull();
});
test('a read-only child with no parent request capability keeps Open parent only', async () => {
  const viewOnly: ChildWorkItem = {
    ...child,
    transcript: {
      kind: 'claude-subagent',
      sessionId: 'parent',
      agentId: 'child',
    },
    controls: undefined,
  };
  state.sessions = [
    {
      provider: 'claude',
      threadId: 'parent',
      childWork: {
        children: { observability: 'reported', running: [viewOnly] },
      },
    },
  ];
  render(readerContent(vi.fn(), scope.authorityKey, viewOnly));
  await transcriptRows();
  await screen.findByRole('button', { name: 'Open parent' });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Ask through parent' }),
  ).toBeNull();
});

test('a rejected parent message keeps its draft and never falls through to child steering', async () => {
  showUnsteerableChild();
  const send = vi.fn().mockResolvedValue({ kind: 'failed', reason: 'Offline' });
  reader(send);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Ask through parent' }),
  );
  const field = screen.getByRole('textbox', {
    name: /parent chat/i,
  }) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'Recheck the import.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to parent' }));
  await screen.findByText(/offline/i);
  expect(field.value).toBe('Recheck the import.');
  expect(state.send).not.toHaveBeenCalled();
});

test('a busy parent can queue a message written before the child finished', async () => {
  showUnsteerableChild();
  const send = vi.fn().mockResolvedValue({ kind: 'queued' });
  const { rerender } = reader(send);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Ask through parent' }),
  );
  const field = screen.getByRole('textbox', {
    name: /parent chat/i,
  }) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: 'Recheck after the restart.' } });
  state.sessions = [
    {
      threadId: 'parent',
      provider: 'codex',
      childWork: {
        children: {
          observability: 'reported',
          running: [],
          settled: [{ ...child, status: 'completed', controls: undefined }],
        },
      },
    },
  ];
  rerender(readerContent(send));
  expect(
    (
      screen.getByRole('textbox', {
        name: /parent chat/i,
      }) as HTMLTextAreaElement
    ).value,
  ).toBe('Recheck after the restart.');
  fireEvent.click(screen.getByRole('button', { name: 'Send to parent' }));
  await screen.findByText('Waiting in “Parent chat”');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(send).toHaveBeenCalledWith(
    'For “Review files”: Recheck after the restart.',
  );
  expect(state.send).not.toHaveBeenCalled();
});
