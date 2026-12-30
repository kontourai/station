/** @vitest-environment jsdom */

// ChatWork's behaviours, now in Details › Work (ChatWork.browser.test's
// steps): one tool-call outcome at a time, the files sent with messages, the
// plan snapshots, and each earlier execution's outputs behind "Before
// handoff N", read only once opened.

import {
  SESSION_INVENTORY_V2_GROUP_IDS,
  type SessionInventoryV2Group,
  type SessionInventoryV2Row,
  type StationSessionOutputRow,
} from '@kontourai/station-contracts/session-inventory';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ChatMessage } from '../../../types';
import { MarkdownLinkContext } from '../../chat/MarkdownLinkContext';
import { ChatDetailsWork } from '../ChatDetailsWork';

const authority = vi.hoisted(() => ({
  apiBase: 'https://station.example.test',
  authorityKey: 'host',
  isCurrent: () => true,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority,
}));
vi.mock('../../../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
}));

afterEach(() => setClientCredentialResolver(undefined));

const sessionId = 'session-1';
const earlier = 'session-0';
const owner = { owner: 'station.inventory', id: 'v2' };
const at = '2026-12-20T12:00:00.000Z';

const tool = (
  name: string,
  terminalStatus: 'succeeded' | 'failed' | 'unresolved',
): SessionInventoryV2Row => ({
  kind: 'thread-tool-result',
  key: `tool-${name}`,
  owner,
  relations: ['observed-during'],
  sessionId,
  eventId: `event-${name}`,
  turnId: 'turn-1',
  toolCallId: `call-${name}`,
  name,
  terminalStatus,
});

const plan: SessionInventoryV2Row = {
  kind: 'station-plan-snapshot',
  key: 'plan-1',
  owner,
  relations: ['observed-during'],
  sessionId,
  eventId: 'plan-event',
  revision: 1,
};
// A preview holds at most two rows a group.
const outcomeRows: Partial<Record<string, SessionInventoryV2Row[]>> = {
  execution: [tool('Run tests', 'failed'), tool('Deploy', 'unresolved')],
};
const sentRows: Partial<Record<string, SessionInventoryV2Row[]>> = {
  execution: [plan, tool('Read file', 'succeeded')],
  inputs: [
    {
      kind: 'thread-authored-input',
      key: 'input-message',
      owner,
      relations: ['provided-to'],
      sessionId,
      eventId: 'input-1',
      turnId: 'turn-1',
      inputKind: 'message',
      attachmentDescriptors: [],
    },
    {
      kind: 'thread-authored-input',
      key: 'input-file',
      owner,
      relations: ['provided-to'],
      sessionId,
      eventId: 'input-2',
      turnId: 'turn-1',
      inputKind: 'attachment',
      attachmentDescriptors: [
        {
          kind: 'attachment',
          name: 'mock.png',
          mediaType: 'image/png',
          length: 10,
        },
      ],
    },
  ],
};

function groups(
  byGroup: Partial<Record<string, SessionInventoryV2Row[]>>,
): SessionInventoryV2Group[] {
  return SESSION_INVENTORY_V2_GROUP_IDS.map((id): SessionInventoryV2Group => {
    const items = byGroup[id] ?? [];
    // As the server answers today: nothing captures Step results for a chat.
    if (id === 'verification-delivery' && !items.length)
      return {
        id,
        owner,
        state: 'not-captured',
        items: [],
        gaps: [{ kind: 'not-captured' }],
      } as SessionInventoryV2Group;
    return {
      id,
      owner,
      state: items.length ? 'available' : 'empty',
      count: { kind: 'exact', value: items.length },
      items,
      gaps: [],
    };
  });
}

const earlierOutput: StationSessionOutputRow = {
  kind: 'station-session-output',
  key: 'earlier-report',
  owner,
  relations: ['produced-by'],
  output: {
    ref: { sessionId: earlier, eventId: 'earlier-event' },
    turnId: 'turn-0',
    toolCallId: 'call-0',
    declaredAt: at,
    descriptor: {
      kind: 'workspace-file',
      relativePath: 'reports/earlier.txt',
      digest: 'b'.repeat(64),
      length: 15,
    },
  },
};

function mount(rows = outcomeRows, answers: readonly ChatMessage[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const reads: string[] = [];
  const transport = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    reads.push(url.pathname);
    if (
      url.pathname ===
      `/api/orchestration/sessions/${earlier}/outputs/earlier-event/inspect`
    )
      return Response.json({
        success: true,
        data: {
          version: 'session-outputs/v1',
          item: earlierOutput.output,
          kind: 'text',
          text: 'Original report',
          folderFile: 'same',
        },
      });
    const session = url.pathname.split('/').at(-2);
    if (url.pathname.endsWith('/inventory') && session)
      return Response.json({
        success: true,
        data: {
          version: 'station.session-inventory/v2',
          scope: { kind: 'whole-session', sessionId: session },
          groups:
            session === earlier
              ? groups({ outputs: [earlierOutput] })
              : groups(rows),
        },
      });
    throw new Error(`Unexpected request: ${url.pathname}`);
  });
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
    transport,
  }));
  // The chat handed off once: its first turn ran in the earlier execution.
  const messages = [
    { id: 'm0', role: 'user', content: 'Start', sessionId: earlier },
    { id: 'm1', role: 'user', content: 'Continue', sessionId },
    ...answers,
  ] as unknown as ChatMessage[];
  const openPathInMain = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MarkdownLinkContext.Provider
        value={{
          threadId: sessionId,
          conversationId: earlier,
          projectId: 'project-1',
          projectSlug: 'project-1',
          dockProjectSlug: 'project-1',
          openPathInMain,
        }}
      >
        <ChatDetailsWork
          sessionId={sessionId}
          messages={messages}
          hostInventory
          conversationCanMutate
        />
      </MarkdownLinkContext.Provider>
    </QueryClientProvider>,
  );
  return { reads, openPathInMain };
}

test('each tool-call outcome opens only its own calls', async () => {
  mount();
  const failed = await screen.findByRole('button', { name: /^Failed 1/ });
  fireEvent.click(failed);
  expect(await screen.findByText('Run tests')).toBeTruthy();
  expect(screen.queryByText('Deploy')).toBeNull();
  expect(screen.queryByText('Read file')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '‹ Work' }));
  fireEvent.click(await screen.findByRole('button', { name: /^No result 1/ }));
  expect(await screen.findByText('Deploy')).toBeTruthy();
  expect(screen.queryByText('Run tests')).toBeNull();
});

test('Files sent and Plans list only their own rows', async () => {
  mount(sentRows);
  fireEvent.click(await screen.findByRole('button', { name: 'Files sent 1' }));
  expect(screen.getByRole('heading', { name: 'Files sent' })).toBeTruthy();
  expect(await screen.findByText(/mock\.png/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '‹ Work' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Plans 1' }));
  expect(screen.getByRole('heading', { name: 'Plans' })).toBeTruthy();
  expect(screen.queryByText('Read file')).toBeNull();
});

test('Before handoff reads on demand and inspects an unlabelled file in its original session', async () => {
  const { reads, openPathInMain } = mount();
  const toggle = await screen.findByRole('button', {
    name: 'Before handoff 1',
  });
  expect(reads.filter((path) => path.includes(`/${earlier}/`))).toEqual([]);
  fireEvent.click(toggle);
  const outputs = within(toggle.closest('div')!.parentElement!);
  expect(await outputs.findByText('reports/earlier.txt')).toBeTruthy();
  expect(reads.filter((path) => path.includes(`/${earlier}/`))).toHaveLength(1);
  fireEvent.click(
    outputs.getByRole('button', { name: 'Actions for reports/earlier.txt' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }));
  const dialog = await screen.findByRole('dialog', { name: 'earlier.txt' });
  expect(await within(dialog).findByText('Original report')).toBeTruthy();
  expect(openPathInMain).not.toHaveBeenCalled();
  expect(reads.filter((path) => path.endsWith('/inspect'))).toEqual([
    `/api/orchestration/sessions/${earlier}/outputs/earlier-event/inspect`,
  ]);
});

test('changed files say what happened to each file in words, not letters', async () => {
  mount(outcomeRows, [
    {
      id: 'a1',
      role: 'assistant',
      content: 'Done.',
      sessionId,
      answerEligible: true,
      changedFiles: {
        status: 'available',
        files: [
          { path: 'tests/capture/fonts.ts', status: 'added' },
          { path: 'scripts/capture.mjs', status: 'modified' },
        ],
      },
    } as unknown as ChatMessage,
  ]);
  const added = (await screen.findByText('tests/capture/fonts.ts')).closest(
    'li',
  )!;
  expect(added.textContent).toMatch(/^Added\s/);
  const changed = screen.getByText('scripts/capture.mjs').closest('li')!;
  expect(changed.textContent).toMatch(/^Changed\s/);
  // No bare status letter is left for a reader to decode.
  expect(within(added).queryByText('A')).toBeNull();
  expect(within(changed).queryByText('M')).toBeNull();
});

test('Step results stay out of Work while nothing has captured one', async () => {
  mount();
  // Work has drawn its chips: the tool-call outcomes are there.
  expect(await screen.findByRole('button', { name: /^Failed 1/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Step results/ })).toBeNull();
  expect(
    screen.queryByRole('button', { name: /^Verification & delivery/ }),
  ).toBeNull();
});
