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
      length: 1,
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

function mount(projectId?: string, binding = true, hostInventory = true) {
  const posts: unknown[] = [];
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const transport = vi.fn(
    async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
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
      <ChatDetailsWork
        sessionId={sessionId}
        messages={[]}
        hostInventory={hostInventory}
        stationName={hostInventory ? undefined : 'Peer Station'}
        projectId={projectId}
        conversationCanMutate
      />
    </QueryClientProvider>,
  );
  return { client, posts, transport };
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
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Inspect' }));
    expect(
      await screen.findByRole('region', { name: 'Report details' }),
    ).toBeTruthy();
    expect(transport).toHaveBeenCalledTimes(expectedRequests);
  },
);

test('a chat owned by another Station never reads Work from the host', async () => {
  const { client, transport } = mount('project-1', true, false);
  expect(
    await screen.findByText('Inventory stays on Peer Station.'),
  ).toBeTruthy();
  expect(client.isFetching()).toBe(0);
  expect(transport).not.toHaveBeenCalled();
});
