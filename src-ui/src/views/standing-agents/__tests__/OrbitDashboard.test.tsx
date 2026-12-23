/** @vitest-environment jsdom */
import type {
  OrbitDashboard,
  StandingAgentRecord,
} from '@kontourai/station-contracts/standing-agents';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useDockCompanion } from '../../../components/chat/ChatInteractionContexts';
import {
  DEFAULT_DEVICE_REGION_ARRANGEMENT,
  type DockRegionId,
  placeSurface,
  updateRegion,
} from '../../../regions/region-model';
import { StandingAgentsView } from '../StandingAgentsView';

const host = vi.hoisted(() => ({
  opening: false,
  mobile: false,
  opened: vi.fn(),
  current: true,
  conversationId: 'home',
  authorityKey: 'owner',
  answer: 'Two updates',
  appendDraft: vi.fn(() => true),
}));
const scope = {
  apiBase: 'https://example.test',
  authorityKey: 'owner',
  isCurrent: () => host.current,
};
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(['standing-agents']),
}));
vi.mock('../../../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useIsMobile')>()),
  useIsMobile: () => host.mobile,
  useDockFoldsToOneRegion: () => host.mobile,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    activeChat: 'home',
    setActiveChat: vi.fn(),
    navigate: vi.fn(),
  }),
}));
vi.mock('../../../contexts/RegionModelContext', () => ({
  useRegionModelOptional: () => {
    const [regions, setRegions] = useState(DEFAULT_DEVICE_REGION_ARRANGEMENT);
    let current = regions;
    const place = (id: string, region: DockRegionId) => {
      current = placeSurface(current, id, region);
      setRegions(current);
    };
    return {
      canRenderRegionSurfaces: true,
      regions,
      readRegions: () => current,
      openSurfaceInRegion: (id: string, options: { region?: DockRegionId }) => {
        host.opened(id, options);
        const region = options.region ?? 'bottom';
        place(id, region);
        return { ok: true, region };
      },
      toggleSurface: () =>
        setRegions(
          updateRegion(current, host.mobile ? 'bottom' : 'right', {
            visible: false,
          }),
        ),
      placeSurface: place,
      setRegion: vi.fn(),
    };
  },
}));
vi.mock('../../../components/chat-dock/ChatDock', () => ({
  ChatWorkspacePane: () => <p>Home transcript</p>,
}));
function Dock() {
  const companion = useDockCompanion();
  const [opening, setOpening] = useState(host.opening);
  if (!companion) return null;
  return (
    <>
      <p>Home transcript</p>
      {opening && (
        <button type="button" onClick={() => setOpening(false)}>
          Finish opening
        </button>
      )}
      {companion({
        apiBase: scope.apiBase,
        authorityKey: host.authorityKey,
        conversationId: host.conversationId,
        appendDraft: opening ? undefined : host.appendDraft,
        messages: [
          { role: 'assistant', content: host.answer },
          { role: 'assistant', content: 'Removed', rewound: true },
        ],
      })}
    </>
  );
}

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
  }));
  Object.assign(host, {
    opening: false,
    mobile: false,
    current: true,
    conversationId: 'home',
    authorityKey: 'owner',
    answer: 'Two updates',
  });
  host.appendDraft.mockClear();
  host.opened.mockClear();
});
afterEach(() => {
  cleanup();
  client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

async function open(
  supportsDashboard = true,
  sections: OrbitDashboard['sections'] = ['reply'],
) {
  const writes: { dashboard: OrbitDashboard }[] = [];
  const agent: StandingAgentRecord = {
    id: 'daybreak',
    name: 'Daybreak',
    agentSlug: 'station',
    instructions: 'Updates',
    home: { conversationId: 'home', started: true },
    host: { kind: 'local' },
    channels: [],
    memory: [],
    createdAt: '2026-12-01',
    updatedAt: '2026-12-01',
    dashboard: { sections, shortcuts: [] },
  };
  const root = `${scope.apiBase}/api/orchestration/standing-agents`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === root && (!init?.method || init.method === 'GET'))
        return Response.json({
          success: true,
          data: { agents: [agent], peers: [], supportsDashboard },
        });
      if (String(url) === `${root}/daybreak/routines`)
        return Response.json({
          success: true,
          data: [
            {
              id: 'brief',
              name: 'Morning brief',
              enabled: true,
              nextRun: '2030-12-17T12:00:00Z',
              cron: '0 12 * * *',
            },
          ],
        });
      if (
        String(url) ===
        `${scope.apiBase}/api/runs?source=schedule&providerId=built-in&sourceId=brief`
      )
        return Response.json({
          success: true,
          data: ['home', 'other'].map((conversationId, index) => ({
            source: 'schedule',
            providerId: 'built-in',
            sourceId: 'brief',
            runId: conversationId,
            attempt: 1,
            startedAt: `2026-12-1${index}T12:00:00Z`,
            status: index === 0 ? 'failed' : 'completed',
            metadata: { runTarget: { conversationId } },
          })),
        });
      if (String(url) === `${root}/daybreak` && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        agent.dashboard = body.dashboard;
        return Response.json({ success: true, data: agent });
      }
      throw new Error('Unexpected dashboard request');
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <StandingAgentsView agents={[]} />
      <Dock />
    </QueryClientProvider>,
  );
  if (supportsDashboard) {
    const dashboard = await screen.findByRole('button', { name: 'Dashboard' });
    expect(dashboard.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Conversation' })).toBeNull();
  } else
    fireEvent.click(
      await screen.findByRole('button', { name: 'Conversation' }),
    );
  if (!host.mobile) await screen.findByText('Home transcript');
  return writes;
}

test('reviewing a proposal is editable and only an explicit save changes the agent', async () => {
  host.answer =
    '\x60\x60\x60orbit-panel\n{"sections":["reply"],"shortcuts":[{"label":"Brief","prompt":"Summarize."}]}\n\x60\x60\x60';
  const writes = await open();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Review suggestion' }),
  );
  fireEvent.change(screen.getByLabelText('Draft message'), {
    target: { value: 'Check pending reviews.' },
  });
  expect(writes).toHaveLength(0);
  expect(host.appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save dashboard' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Brief' }));
  expect(host.appendDraft).toHaveBeenCalledWith('Check pending reviews.');
  expect(writes).toEqual([
    {
      dashboard: {
        sections: ['reply'],
        shortcuts: [{ label: 'Brief', prompt: 'Check pending reviews.' }],
      },
    },
  ]);
});

test('invalid suggestions stay plain text and changes can be discarded before leaving', async () => {
  host.answer =
    '\x60\x60\x60orbit-panel\n{"sections":["script"],"shortcuts":[]}\n\x60\x60\x60';
  const writes = await open();
  await screen.findByText(/orbit-panel/);
  expect(
    screen.queryByRole('button', { name: 'Review suggestion' }),
  ).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Customize' }));
  fireEvent.click(screen.getByLabelText('Latest reply'));
  expect(screen.getByRole('button', { name: 'Save dashboard' })).toHaveProperty(
    'disabled',
    true,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add shortcut' }));
  fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
  fireEvent.click(await screen.findByRole('button', { name: /^Discard/ }));
  await screen.findByRole('region', { name: 'Run history' });
  expect(writes).toHaveLength(0);
});

test('a phone hands the request back to its home composer and refuses stale authority', async () => {
  host.mobile = true;
  const writes = await open();
  expect(screen.queryByText('Home transcript')).toBeNull();
  expect(host.opened).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Ask Daybreak to customize'), {
    target: { value: 'Show deadlines first' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Draft request' }));
  await screen.findByText('Home transcript');
  expect(host.opened).toHaveBeenCalledWith('chat', {});
  await waitFor(() =>
    expect(host.appendDraft).toHaveBeenCalledWith(
      expect.stringContaining('Show deadlines first'),
    ),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Hide chat' }));
  const button = await screen.findByRole('button', { name: 'What changed?' });
  host.current = false;
  fireEvent.click(button);
  expect(host.appendDraft).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(0);
});

test.each([{ conversationId: 'other' }, { authorityKey: 'another owner' }])(
  'keeps the dashboard but withholds the draft and transcript for a different chat %o',
  async (mismatch) => {
    Object.assign(host, mismatch);
    await open();
    expect(
      screen.getByRole('region', { name: 'Daybreak dashboard' }),
    ).toBeTruthy();
    expect(screen.queryByText('Two updates')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'What changed?' }));
    expect(host.appendDraft).not.toHaveBeenCalled();
  },
);

test('an older host still opens the home chat without dashboard controls', async () => {
  await open(false);
  expect(
    screen.queryByRole('region', { name: 'Daybreak dashboard' }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dashboard' })).toBeNull();
});

test('the dashboard drafts a follow-up for the home run and ignores a newer run in another chat', async () => {
  const writes = await open(true, ['schedule', 'runs']);
  const investigate = await screen.findByRole('button', {
    name: 'Investigate run',
  });
  expect(screen.getAllByText('Morning brief')).toHaveLength(2);
  expect(
    screen.getByText('Next run').parentElement?.querySelector('time')?.dateTime,
  ).toBe('2030-12-17T12:00:00Z');
  fireEvent.click(investigate);
  expect(host.appendDraft).toHaveBeenCalledWith(
    expect.stringMatching(/Morning brief.*Failed/),
  );
  expect(writes).toHaveLength(0);
});

test('desktop opens chat beside the dashboard, and a follow-up reopens it exactly once', async () => {
  await open();
  expect(host.opened).toHaveBeenCalledWith('chat', { region: 'right' });
  expect(
    screen
      .getByRole('region', { name: 'Daybreak dashboard' })
      .contains(screen.getByText('Home transcript')),
  ).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
  expect(screen.queryByText('Home transcript')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'What changed?' }));
  await screen.findByText('Home transcript');
  await waitFor(() => expect(host.appendDraft).toHaveBeenCalledTimes(1));
});

test('a shortcut clicked while the visible dock is opening reaches the ready composer once', async () => {
  host.opening = true;
  const writes = await open();
  const shortcut = screen.getByRole('button', { name: 'What changed?' });
  fireEvent.click(shortcut);
  fireEvent.click(shortcut);
  expect(host.appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Finish opening' }));
  await waitFor(() => expect(host.appendDraft).toHaveBeenCalledTimes(1));
  expect(host.appendDraft).toHaveBeenCalledWith(
    expect.stringContaining('Summarize what changed'),
  );
  expect(writes).toHaveLength(0);
});

test('reordering visible cards updates the draft and saves only the chosen cards', async () => {
  const writes = await open();
  fireEvent.click(await screen.findByRole('button', { name: 'Customize' }));
  fireEvent.click(screen.getByLabelText('Next run'));
  const last = screen.getByRole('button', { name: 'Reorder Next run' });
  fireEvent.keyDown(last, { key: 'ArrowDown' });
  expect(screen.queryByText(/moved to position/)).toBeNull();
  fireEvent.click(last);
  fireEvent.click(screen.getByRole('button', { name: 'Move to position 1' }));
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save dashboard' }));
  await waitFor(() =>
    expect(writes).toEqual([
      { dashboard: { sections: ['schedule', 'reply'], shortcuts: [] } },
    ]),
  );
});
