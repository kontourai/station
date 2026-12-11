// @vitest-environment jsdom

import {
  OrchestrationSessionsContext,
  projectWorkLanes,
  SDKProvider,
  type WorkLaneProjection,
  type WorkLaneThread,
} from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import OpsCockpit from '../src/index';

const first = { apiBase: 'https://first.station.test', authorityKey: 'first' };
const second = {
  apiBase: 'https://second.station.test',
  authorityKey: 'second',
};

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('the strip collapses and scoped reads clear when another Station refuses access', async () => {
  let selected = first;
  setClientCredentialResolver((selector) => {
    const captured = selected;
    if (selector?.requestScope?.authorityKey !== captured.authorityKey)
      return undefined;
    return {
      origin: captured.apiBase,
      requestAuthority: { ...captured, isCurrent: () => selected === captured },
    };
  });
  const reads: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/api/feature-previews')
        return Response.json({
          success: true,
          data: [
            { id: 'ops-cockpit', enabled: true },
            { id: 'standing-agents', enabled: true },
          ],
        });
      if (url.pathname !== '/api/orchestration/standing-agents')
        throw new Error(`Unexpected request ${input}`);
      reads.push(url.origin);
      if (url.origin === second.apiBase)
        return Response.json({ success: false }, { status: 403 });
      return Response.json({
        success: true,
        data: {
          agents: [
            {
              id: 'triage',
              name: 'Triage',
              host: { kind: 'local' },
              home: { started: true },
            },
          ],
          peers: [],
        },
      });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const waiting: WorkLaneThread = {
    id: 'a',
    lane: 'needsYou',
    title: 'Review migration',
    status: 'Last known: Needs approval',
    repository: 'kontourai/station',
    station: { id: 'a', label: 'Station West' },
    engine: { id: 'codex', label: 'Codex' },
    diffStat: {
      insertions: 13,
      deletions: 2,
      observedAt: '2026-12-10T12:00:00Z',
    },
  };
  const mounted = (scope: typeof first) => {
    const work: WorkLaneProjection =
      scope === first
        ? projectWorkLanes({
            state: 'last-known',
            settlementAvailable: false,
            observedAt: Date.parse('2026-12-10T12:00:00Z'),
            threads: [waiting],
          })
        : { state: 'unavailable' };
    const read = () => work;
    return (
      <QueryClientProvider client={client}>
        <OrchestrationSessionsContext.Provider
          value={{ scope, streamLive: false }}
        >
          <SDKProvider
            value={{ apiBase: scope.apiBase, contexts: {}, hooks: {} }}
            workLanesStore={{
              subscribe: () => () => {},
              getSnapshot: () => read,
            }}
          >
            <OpsCockpit />
          </SDKProvider>
        </OrchestrationSessionsContext.Provider>
      </QueryClientProvider>
    );
  };
  const view = render(mounted(first));
  await screen.findByText('Home chat started');
  const toggle = screen.getByRole('button', { name: 'Standing Agents' });
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByText('Triage').closest('[hidden]')).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const lane = within(screen.getByRole('region', { name: 'Needs you' }));
  expect(lane.getByText('Review migration')).toBeTruthy();
  expect(lane.getByText('Last known: Needs approval')).toBeTruthy();
  expect(lane.getByText('kontourai/station')).toBeTruthy();
  expect(lane.getByText('Station West')).toBeTruthy();
  expect(lane.getByText('+13 −2')).toBeTruthy();
  expect(lane.getByText('Codex')).toBeTruthy();
  expect(screen.getByText('Personal settlement is unavailable.')).toBeTruthy();
  selected = second;
  view.rerender(mounted(second));
  expect(screen.queryByText('Triage')).toBeNull();
  expect(screen.queryByText('Review migration')).toBeNull();
  await screen.findByText('Standing Agents access is unavailable.');
  expect(
    screen.getByText('Work lanes are unavailable on this Station.'),
  ).toBeTruthy();
  expect(reads).toEqual([first.apiBase, second.apiBase]);
});
