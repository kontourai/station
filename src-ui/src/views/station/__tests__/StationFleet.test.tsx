// @vitest-environment jsdom

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { APP_DESTINATION_REGISTRY } from '../../../app-shell/destination-registry';
import { resolveViewFromPath } from '../../../app-shell/routing';
import { StationNav } from '../StationNav';
import { StationPage } from '../StationPage';

const state = vi.hoisted(() => ({
  enabled: false,
  phone: false,
  health: 'connected',
  offlinePeer: 'unreachable',
  tunnelPhase: 'connected',
  navigate: vi.fn(),
  posture: vi.fn(),
  openDevice: vi.fn(() => ({ ok: true })),
  openBrowser: vi.fn(() => ({ ok: true })),
  scope: {
    apiBase: 'http://localhost:4567',
    authorityKey: 'owner',
    isCurrent: () => true,
  },
}));

vi.mock('@kontourai/station-connect', async (original) => ({
  ...(await original<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ connections: [], activeConnection: undefined }),
  useConnectionStatus: () => ({ status: state.health }),
}));
vi.mock('@kontourai/station-sdk', async (original) => {
  const sdk = await original<typeof import('@kontourai/station-sdk')>();
  const sessions = [{ hasActiveTurn: true, status: 'running' }];
  return {
    ...sdk,
    useFeaturePreviewsQuery: () => ({
      data: [{ id: 'station-fleet-dashboard', enabled: state.enabled }],
    }),
    useSystemStatusForApiBaseQuery: () =>
      result({
        externalEngines: [{ engineId: 'codex', ready: true }],
        providers: { configuredChatReady: false },
      }),
    useOrchestrationSessionsQuery: () =>
      result([
        ...sessions,
        { hasActiveTurn: false, status: 'running' },
        {
          hasActiveTurn: true,
          status: 'running',
          delegation: { environmentKind: 'peer' },
        },
      ]),
    useTasksQuery: () =>
      result([{ status: 'in_progress' }, { status: 'review' }]),
    useRunsQuery: () =>
      result([
        { source: 'schedule', status: 'running' },
        { source: 'schedule', status: 'completed' },
        { source: 'invoke', status: 'running' },
      ]),
    useWorkloadBudgetsQuery: () =>
      result({ enforcement: { platform: 'darwin' } }),
    useContributedModelManifestQuery: () =>
      result({ participation: 'disabled' }),
    usePeerCredentialsQuery: () =>
      result([
        {
          environmentId: 'peer',
          label: 'Linux Studio',
          apiBase: 'https://studio.example.ts.net',
          scope: 'orchestration:read orchestration:operate inference:invoke',
          readiness: { status: 'online' },
        },
        {
          environmentId: 'off',
          label: 'Remote VPS',
          apiBase: 'https://vps.example.test',
          scope: 'orchestration:read',
          readiness: { status: state.offlinePeer },
        },
        {
          environmentId: 'tunnel',
          label: 'Duplicate SSH peer',
          apiBase: 'http://10.0.0.4:3141',
          scope: 'orchestration:read',
          readiness: { status: 'online' },
        },
      ]),
    useSshEnvironmentsQuery: () =>
      result([
        {
          profile: {
            id: 'ssh-profile',
            name: 'SSH runner',
            environmentId: 'tunnel',
          },
          state: { phase: state.tunnelPhase },
        },
      ]),
    useRemoteSessionsQuery: () =>
      result({
        environments: [{ environmentId: 'ssh-profile', sessions }],
      }),
    authenticatedFetch: vi.fn(async () =>
      Response.json({
        success: true,
        data: [
          {
            browserSessionId: 'live',
            projectId: 'p1',
            projectSlug: 'demo',
            title: 'Project preview',
            state: 'live',
            surfaceId: 'live-surface',
          },
          {
            browserSessionId: 'closed',
            title: 'Previous preview',
            state: 'ended',
          },
        ],
      }),
    ),
  };
});
vi.mock('@kontourai/station-sdk/resource-posture', () => ({
  useResourcePostureForApiBaseQuery: state.posture,
}));
vi.mock('@kontourai/station-sdk/mobile-devices-query', () => ({
  useMobileDeviceInventoryQuery: () =>
    result({
      state: 'partial',
      devices: [
        {
          hostId: 'local',
          name: 'iPhone simulator',
          booted: true,
          platform: 'ios',
          deviceId: 'ios',
        },
        {
          hostId: 'local',
          name: 'Stopped simulator',
          booted: false,
          platform: 'android',
          deviceId: 'android',
        },
      ],
    }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: state.scope.apiBase }),
  useHostRequestAuthorityScope: () => state.scope,
}));
vi.mock('../../../contexts/AuthorityPersistenceContext', () => ({
  useAuthorityPersistence: () => ({
    observation: { environmentId: 'this', grant: { kind: 'operator' } },
  }),
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: state.navigate }),
}));
vi.mock('../../../contexts/useOpenInRegion', () => ({
  useOpenBrowserSessionInRegion: () => state.openBrowser,
}));
vi.mock('../../../contexts/useOpenDeviceInRegion', () => ({
  useOpenDeviceInRegion: () => state.openDevice,
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'Studio Mac',
}));
vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => state.phone,
}));
vi.mock('../../../components/page-frame', () => ({
  PageFrameActions: () => null,
  PageHeaderScope: ({ children }: { children: React.ReactNode }) => children,
  PageEyebrowTrail: () => null,
  usePageHeader: () => undefined,
}));
vi.mock('../useStationData', () => ({
  useStationCounts: () => ({
    devices: 1,
    pending: 0,
    people: 1,
    otherStations: 2,
    saved: 1,
  }),
  useDevicesWithAccess: () => ({ devices: undefined }),
  usePendingDeviceRequests: () => [],
}));
vi.mock('../StationDetails', () => ({ StationDetails: () => null }));
vi.mock('../StationIdentityLine', () => ({ StationIdentityLine: () => null }));
vi.mock('../StationSaved', () => ({ StationSaved: () => null }));
vi.mock('../StationDevices', () => ({
  StationDevices: () => (
    <section aria-label="Devices with access">Paired phone</section>
  ),
}));

function result<T>(data: T) {
  return { data, isSuccess: true, dataUpdatedAt: Date.now() };
}

function renderRoute(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const route = (path: string) => {
    const view = resolveViewFromPath(path);
    if (view.type !== 'station') throw new Error('Expected Station route');
    return (
      <QueryClientProvider client={client}>
        {!state.phone && <StationNav section={view.section} />}
        <StationPage section={view.section} />
      </QueryClientProvider>
    );
  };
  const view = render(route(path));
  return { ...view, go: (path: string) => view.rerender(route(path)) };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.enabled = false;
  state.phone = false;
  state.health = 'connected';
  state.offlinePeer = 'unreachable';
  state.tunnelPhase = 'connected';
  state.posture.mockReturnValue(
    result({
      kind: 'healthy',
      busyPercent: 0,
      resources: { memory: { totalBytes: 100, freeBytes: 25 } },
    }),
  );
});

test('the disabled preview falls back to Overview from a direct URL without starting Fleet reads', () => {
  const view = renderRoute('/station/fleet');
  expect(
    screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current'),
  ).toBe('page');
  expect(
    screen.queryByRole('link', { name: 'Stations (Execution hosts)' }),
  ).toBeNull();
  expect(screen.queryByRole('region', { name: 'Execution hosts' })).toBeNull();
  expect(
    within(screen.getByRole('navigation', { name: 'Station' })).getByRole(
      'link',
      { name: /Devices with access/ },
    ),
  ).toBeTruthy();
  expect(state.posture).not.toHaveBeenCalled();
  expect(
    APP_DESTINATION_REGISTRY.getPalette().some(
      ({ id }) => id === 'station-fleet',
    ),
  ).toBe(false);

  state.phone = true;
  view.go('/station/fleet');
  expect(
    screen.queryByRole('link', { name: 'Stations (Execution hosts)' }),
  ).toBeNull();
  expect(
    screen.getByRole('link', { name: /Devices with access/ }),
  ).toBeTruthy();
});

test('Fleet shows only execution hosts, keeps unknown readings blank, and hides cached activity for offline peers', async () => {
  state.enabled = true;
  const view = renderRoute('/station');
  const fleetLink = within(
    screen.getByRole('navigation', { name: 'Station' }),
  ).getByRole('link', { name: 'Stations (Execution hosts)' });
  fireEvent.click(fleetLink);
  expect(state.navigate).toHaveBeenCalledWith('/station/fleet');
  view.go(fleetLink.getAttribute('href')!);

  const fleet = await screen.findByRole('region', { name: 'Execution hosts' });
  const local = within(fleet).getByRole('article', { name: 'Studio Mac' });
  expect(within(local).getByText('This computer')).toBeTruthy();
  expect(within(local).getByText('Owner')).toBeTruthy();
  expect(within(local).getByText('macOS')).toBeTruthy();
  expect(
    within(local).getByRole('meter', { name: 'CPU' }).getAttribute('value'),
  ).toBe('0');
  expect(
    within(local).getByRole('meter', { name: 'Memory' }).getAttribute('value'),
  ).toBe('75');
  expect(
    within(local).getByRole('link', { name: '1 active sessions. Open Work' }),
  ).toBeTruthy();
  expect(
    within(local).getByRole('link', { name: '1 Tasks in progress. Open Work' }),
  ).toBeTruthy();
  expect(
    within(local)
      .getByRole('link', {
        name: '1 running scheduled automations. Open Automations',
      })
      .getAttribute('href'),
  ).toBe('/automations');
  expect(within(local).getByText('Off')).toBeTruthy();
  expect(within(local).getByText('Ready')).toBeTruthy();
  fireEvent.click(
    await within(local).findByRole('button', { name: 'Project preview' }),
  );
  expect(state.openBrowser).toHaveBeenCalledWith(
    expect.objectContaining({ browserSessionId: 'live' }),
  );
  fireEvent.click(
    within(local).getByRole('button', { name: 'iPhone simulator' }),
  );
  expect(state.openDevice).toHaveBeenCalledWith(state.scope, {
    hostId: 'local',
    platform: 'ios',
    deviceId: 'ios',
  });
  expect(within(local).queryByText('Stopped simulator')).toBeNull();
  expect(within(local).queryByText('Previous preview')).toBeNull();

  const peer = within(fleet).getByRole('article', { name: 'Linux Studio' });
  expect(within(peer).getByText('Connected')).toBeTruthy();
  expect(within(peer).getByText('Scoped peer grant')).toBeTruthy();
  expect(within(peer).getByText('Tailscale HTTPS')).toBeTruthy();
  expect(
    within(peer).getByText('Active sessions').nextElementSibling?.textContent,
  ).toBe('Not reported');
  expect(
    within(peer).getByText('Invoke access granted').parentElement?.textContent,
  ).toContain('Not reported');
  expect(within(peer).queryByRole('meter')).toBeNull();
  expect(within(peer).queryByText('0')).toBeNull();

  const offline = within(fleet).getByRole('article', { name: 'Remote VPS' });
  expect(within(offline).getByText('Offline')).toBeTruthy();
  expect(within(offline).getByText('Read-only')).toBeTruthy();
  expect(within(offline).queryByRole('meter')).toBeNull();
  expect(
    within(offline).queryByRole('link', { name: /active sessions/ }),
  ).toBeNull();
  expect(
    within(offline).getByText('Active sessions').nextElementSibling
      ?.textContent,
  ).toBe('Not reported');

  const runner = within(fleet).getByRole('article', { name: 'SSH runner' });
  expect(within(runner).getByText('SSH')).toBeTruthy();
  expect(
    within(runner).getByRole('link', { name: '1 active sessions. Open Work' }),
  ).toBeTruthy();
  expect(within(fleet).getAllByRole('article')).toHaveLength(4);
  expect(within(fleet).queryByText('Paired phone')).toBeNull();
  state.tunnelPhase = 'disconnected';
  view.go('/station/fleet');
  expect(
    within(runner).getByText('Active sessions').nextElementSibling?.textContent,
  ).toBe('Not reported');
  view.go('/station/devices');
  expect(
    screen.getByRole('region', { name: 'Devices with access' }).textContent,
  ).toContain('Paired phone');
  expect(screen.queryByRole('article', { name: 'Linux Studio' })).toBeNull();
});

const root = resolve(import.meta.dirname, '../../../../../');
const browserAvailable = chromiumIsInstalled(root);
if (chromiumRequired() && !browserAvailable)
  throw new Error('Chromium is required for the Fleet layout check');

test.skipIf(!browserAvailable)(
  'Fleet stacks cards on a phone and lays them out side by side on a wide screen',
  async () => {
    state.enabled = true;
    state.phone = true;
    const view = renderRoute('/station');
    const fleetLink = screen.getByRole('link', {
      name: 'Stations (Execution hosts)',
    });
    expect(
      screen.getByRole('link', { name: /Devices with access/ }),
    ).toBeTruthy();
    view.go(fleetLink.getAttribute('href')!);
    const fleet = await screen.findByRole('region', {
      name: 'Execution hosts',
    });
    await within(fleet).findByRole('button', { name: 'Project preview' });
    const css = [
      '../../../index.css',
      '../station.css',
      '../../../components/StatusSummary.css',
      '../../../components/StatusChip.css',
      '../../../components/InlineLink.css',
      '../../../components/Tag.css',
    ]
      .map((file) => resolveCssImports(resolve(import.meta.dirname, file)))
      .join('\n');
    assertNoImportsSurvive(css);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const theme of ['light', 'dark']) {
        for (const width of [390, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          await page.setContent(
            `<!doctype html><html data-theme="${theme}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body>${fleet.outerHTML}</body></html>`,
          );
          const cards = await page.getByRole('article').evaluateAll((items) =>
            items.map((item) => {
              const { x, y, right } = item.getBoundingClientRect();
              return {
                x,
                y,
                right,
                overflow: item.scrollWidth > item.clientWidth,
              };
            }),
          );
          expect(cards).toHaveLength(4);
          expect(
            cards.every(({ right, overflow }) => right <= width && !overflow),
          ).toBe(true);
          if (width === 390) {
            expect(cards[1].x).toBe(cards[0].x);
            expect(cards[1].y).toBeGreaterThan(cards[0].y);
            const workLink = page.getByRole('link', {
              name: '1 Tasks in progress. Open Work',
            });
            await workLink.focus();
            const target = await workLink.boundingBox();
            expect(target?.width).toBeGreaterThanOrEqual(44);
            expect(target?.height).toBeGreaterThanOrEqual(44);
          } else {
            expect(cards[1].x).toBeGreaterThan(cards[0].x);
            expect(cards[1].y).toBe(cards[0].y);
          }
          const evidence = process.env.STATION_UI_EVIDENCE_DIR;
          if (evidence)
            await page.screenshot({
              path: resolve(evidence, `station-fleet-${theme}-${width}.png`),
              fullPage: true,
            });
        }
      }
    } finally {
      await browser.close();
    }
  },
);
