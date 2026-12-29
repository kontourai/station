/** @vitest-environment jsdom */

import {
  SESSION_INVENTORY_V2_GROUP_IDS,
  type SessionInventoryV2Group,
  type StationSessionOutputRow,
} from '@kontourai/station-contracts/session-inventory';
import { createStationAnswerBinding } from '@kontourai/station-contracts/task-basis';
import { encodeTaskTurnReference } from '@kontourai/station-contracts/task-graph';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import {
  composeBasisProjection,
  SURFACE_BASIS_VERSION,
} from '@kontourai/surface/basis';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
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

const observedAt = '2026-12-20T12:00:00.000Z';
const sessionId = 'session-1';
const turnId = 'producer-turn';
const owner = { owner: 'station.inventory', id: 'v2' };
const output: StationSessionOutputRow = {
  kind: 'station-session-output',
  key: 'report',
  owner,
  relations: ['produced-by'],
  output: {
    ref: { sessionId, eventId: 'event-1' },
    turnId,
    toolCallId: 'call-1',
    declaredAt: observedAt,
    label: 'Report',
    descriptor: {
      kind: 'workspace-file',
      relativePath: 'report.txt',
      digest: 'a'.repeat(64),
      length: 14,
    },
  },
};

function groups(items: StationSessionOutputRow[]): SessionInventoryV2Group[] {
  return SESSION_INVENTORY_V2_GROUP_IDS.map((id) => {
    const rows = id === 'outputs' ? items : [];
    return {
      id,
      owner,
      state: rows.length ? 'available' : 'empty',
      count: { kind: 'exact', value: rows.length },
      items: rows,
      gaps: [],
    };
  });
}

function mount(
  projectId?: string,
  binding = true,
  hostInventory = true,
  conversationId?: string,
  file?: {
    threadId: string;
    open: (path: string) => void;
    dismiss: () => void;
  },
) {
  const posts: unknown[] = [];
  let inspectionAllowed = true;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const transport = vi.fn(
    async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/conversation-pull-requests/chat-1')
        return Response.json({
          success: true,
          data: {
            conversationId: 'chat-1',
            observedAt,
            links: [
              {
                source: 'explicit',
                provider: 'gitlab',
                host: 'gitlab.example.test',
                repository: { owner: 'tools', name: 'reports' },
                ref: '42',
                observedAt,
                status: {
                  state: 'current',
                  title: 'Fix report',
                  pullRequestState: 'OPEN',
                },
              },
            ],
          },
        });
      if (
        url.pathname ===
        `/api/orchestration/sessions/${sessionId}/outputs/event-1/inspect`
      )
        return inspectionAllowed
          ? Response.json({
              success: true,
              data: {
                version: 'session-outputs/v1',
                item: output.output,
                kind: 'text',
                text: 'Private report',
                folderFile: 'same',
              },
            })
          : Response.json({ success: false }, { status: 404 });
      if (
        url.pathname === `/api/orchestration/sessions/${sessionId}/inventory`
      ) {
        switch (url.searchParams.get('scope')) {
          case 'whole-session':
            return Response.json({
              success: true,
              data: {
                version: 'station.session-inventory/v2',
                scope: { kind: 'whole-session', sessionId },
                groups: groups([output]),
              },
            });
          case 'current-answer':
            expect(url.searchParams.get('turnId')).toBe(turnId);
            return Response.json({
              success: true,
              data: {
                version: 'station.session-inventory/v2',
                scope: { kind: 'current-answer', sessionId, turnId },
                groups: groups([]),
                basis: composeBasisProjection({
                  version: SURFACE_BASIS_VERSION,
                  answer: {
                    owner: { authority: '@kontourai/thread' },
                    state: 'unavailable',
                    observedAt,
                  },
                  assessment: {
                    owner: { authority: '@kontourai/surface' },
                    state: 'not-captured',
                    observedAt,
                  },
                  contributions: [],
                }),
                ...(binding && {
                  basisBinding: createStationAnswerBinding({
                    sessionId,
                    turnId,
                    messageId: 'message-1',
                  }),
                }),
              },
            });
        }
      }
      if (
        url.pathname === '/api/tasks' &&
        url.searchParams.get('projectId') === 'project-1'
      ) {
        return Response.json({
          success: true,
          data: [{ id: 'task-1', title: 'Review report' }],
        });
      }
      if (
        url.pathname === '/api/tasks/task-1/references' &&
        init?.method === 'POST'
      ) {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({
          success: true,
          data: {
            id: 'reference-1',
            sourceType: 'task',
            sourceId: 'task-1',
            targetType: 'turn',
            targetId: encodeTaskTurnReference(sessionId, turnId),
            relationType: 'references_turn',
          },
        });
      }
      throw new Error(`Unexpected request: ${url.pathname}${url.search}`);
    },
  );
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
    transport,
  }));
  render(
    <QueryClientProvider client={client}>
      <MarkdownLinkContext.Provider
        value={
          file
            ? {
                threadId: file.threadId,
                projectId: 'project-id',
                projectSlug: 'project-1',
                dockProjectSlug: 'project-1',
                projectRoots: ['/work'],
                sessionDirectory: '/work',
                openPathInMain: file.open,
              }
            : null
        }
      >
        <ChatDetailsWork
          onCloseDetails={file?.dismiss}
          sessionId={sessionId}
          conversationId={conversationId}
          messages={[]}
          hostInventory={hostInventory}
          stationName={hostInventory ? undefined : 'Peer Station'}
          projectId={projectId}
          conversationCanMutate
        />
      </MarkdownLinkContext.Provider>
    </QueryClientProvider>,
  );
  return {
    client,
    posts,
    transport,
    refuseInspection: () => {
      inspectionAllowed = false;
    },
  };
}

async function openProducedMenu() {
  fireEvent.click(
    await screen.findByRole('button', { name: 'Actions for Report' }),
  );
  return screen.getByRole('menu', { name: 'Actions for Report' });
}

test('Keep in Task posts the producing turn from its exact answer binding', async () => {
  const { posts, transport } = mount('project-1');
  const menu = await openProducedMenu();
  const user = userEvent.setup();
  await user.click(
    await within(menu).findByRole('menuitem', { name: 'Keep in Task' }),
  );
  await waitFor(() =>
    expect(transport).toHaveBeenCalledWith(
      expect.stringContaining('/api/tasks?projectId=project-1'),
      expect.anything(),
    ),
  );
  const picker = await screen.findByRole('dialog', {
    name: 'Keep answer in Task',
  });
  fireEvent.click(
    await within(picker).findByRole('button', { name: 'Review report' }),
  );
  fireEvent.click(within(picker).getByRole('button', { name: 'Add to Task' }));
  await screen.findByText('Answer kept in Task “Review report”.');
  expect(posts).toEqual([
    { kind: 'turn', sessionId, turnId, sourceSurface: 'nativeBasis' },
  ]);
});

test.each([
  { projectId: undefined, binding: true, expectedRequests: 1 },
  { projectId: 'project-1', binding: false, expectedRequests: 2 },
])(
  'does not offer Keep in Task without a project and a binding ($expectedRequests reads)',
  async ({ projectId, binding, expectedRequests }) => {
    const { client, transport } = mount(projectId, binding);
    const menu = await openProducedMenu();
    await waitFor(() =>
      expect(transport).toHaveBeenCalledTimes(expectedRequests),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(
      within(menu).queryByRole('menuitem', { name: 'Keep in Task' }),
    ).toBeNull();
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'View details' }),
    );
    expect(
      await screen.findByRole('region', { name: 'Report details' }),
    ).toBeTruthy();
    expect(transport).toHaveBeenCalledTimes(expectedRequests);
  },
);

test('Produced names a linked GitLab merge request with its forge reference', async () => {
  mount(undefined, true, true, 'chat-1');
  expect(await screen.findByText('!42 Fix report')).toBeTruthy();
});

test('Open dismisses Details before opening the matching file in the chat checkout', async () => {
  const open = vi.fn();
  const dismiss = vi.fn();
  mount(undefined, true, true, undefined, {
    threadId: sessionId,
    open,
    dismiss,
  });
  const menu = await openProducedMenu();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open' }));
  const opening = screen.getByRole('status', { name: 'Opening file' });
  expect(opening.getAttribute('aria-busy')).toBe('true');
  expect(open).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith('report.txt', undefined),
  );
  expect(screen.queryByRole('status', { name: 'Opening file' })).toBeNull();
  expect(open).toHaveBeenCalledTimes(1);
  expect(dismiss).toHaveBeenCalledBefore(open);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a refused refresh clears the report and shows the error in the file dialog', async () => {
  const { client, refuseInspection } = mount();
  const menu = await openProducedMenu();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open' }));
  const dialog = await screen.findByRole('dialog', { name: 'Report' });
  expect(await within(dialog).findByText('Private report')).toBeTruthy();
  const queryKey = [
    'session-output-inspection',
    sessionId,
    'event-1',
    authority.apiBase,
    authority.authorityKey,
  ];
  expect(client.getQueryData(queryKey)).toMatchObject({
    text: 'Private report',
  });
  refuseInspection();
  await client.invalidateQueries({ queryKey });
  expect(
    await within(dialog).findByText('This output is unavailable.'),
  ).toBeTruthy();
  expect(within(dialog).queryByText('Private report')).toBeNull();
  expect(client.getQueryData(queryKey)).toBeUndefined();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close Report' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Actions for Report' }),
  ).toBeTruthy();
});

test('a chat owned by another Station never reads Work from the host', async () => {
  const { client, transport } = mount('project-1', true, false);
  expect(
    await screen.findByText('Inventory stays on Peer Station.'),
  ).toBeTruthy();
  expect(client.isFetching()).toBe(0);
  expect(transport).not.toHaveBeenCalled();
});
