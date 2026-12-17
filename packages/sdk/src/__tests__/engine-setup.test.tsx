// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import {
  useEngineInstallTerminal,
  useEngineStationTools,
} from '../engine-setup';
import { fetchFeaturePreviews } from '../query-domains/featurePreviews';

const scope = {
  apiBase: 'https://engine-setup.test',
  authorityKey: 'owner',
  isCurrent: () => true,
};
const requests: string[] = [];
const seenQueries: string[] = [];

afterEach(() => {
  setClientCredentialResolver(undefined);
  requests.length = 0;
  seenQueries.length = 0;
});

function serve(respond: (path: string) => Response) {
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    requestAuthority: scope,
    transport: async (url) => {
      const path = new URL(String(url)).pathname;
      requests.push(path);
      seenQueries.push(new URL(String(url)).search);
      return respond(path);
    },
  }));
}
function ok(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
const installer = (failure: Record<string, unknown>) => ({
  name: 'Codex',
  command: 'npm install -g @openai/codex',
  allowed: true,
  canStop: false,
  terminal: null,
  failure,
});

it('a failure kind from a newer host reads as the installer stopping, and the read still succeeds', async () => {
  serve(() =>
    ok(installer({ kind: 'kind-from-a-newer-host', exitCode: 4, tool: 'rm' })),
  );
  const { result } = renderHook(
    () => useEngineInstallTerminal('codex', scope),
    {
      wrapper: wrapper(),
    },
  );
  await waitFor(() => expect(result.current.query.isSuccess).toBe(true));
  expect(result.current.query.data?.failure).toEqual({
    kind: 'stopped',
    exitCode: 4,
  });
});

it('a viewer who is not the operator reads as no installer, not as a failure to load', async () => {
  serve(
    () =>
      new Response(
        JSON.stringify({
          success: false,
          error: { code: 'operator_only', message: 'Operator only.' },
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
  );
  const { result } = renderHook(
    () => useEngineInstallTerminal('codex', scope),
    {
      wrapper: wrapper(),
    },
  );
  await waitFor(() => expect(result.current.query.isSuccess).toBe(true));
  expect(result.current.query.data).toBeNull();
});

it('any other refusal is still a failure to load', async () => {
  serve(
    () =>
      new Response(
        JSON.stringify({
          success: false,
          error: { code: 'forbidden', message: 'No.' },
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
  );
  const { result } = renderHook(
    () => useEngineInstallTerminal('codex', scope),
    {
      wrapper: wrapper(),
    },
  );
  await waitFor(() => expect(result.current.query.isError).toBe(true));
});

it('the installer read carries the install guide and what was kept of the output', async () => {
  serve(() =>
    ok({
      ...installer({ kind: 'script-blocked', tool: 'npm', exitCode: 1 }),
      docsUrl: 'https://example.test/guide',
      output: 'truncated',
    }),
  );
  const { result } = renderHook(
    () => useEngineInstallTerminal('codex', scope),
    {
      wrapper: wrapper(),
    },
  );
  await waitFor(() => expect(result.current.query.isSuccess).toBe(true));
  expect(result.current.query.data).toMatchObject({
    docsUrl: 'https://example.test/guide',
    output: 'truncated',
    failure: { kind: 'script-blocked', tool: 'npm' },
  });
});

it('the hooks no longer wait on a preview: they read at once and offer no `offered` flag', async () => {
  serve((path) =>
    path.endsWith('/station-tools')
      ? ok({ agentSlug: 'codex', supported: true, selected: false })
      : ok(installer({ kind: 'stopped', exitCode: 1 })),
  );
  const installerHook = renderHook(
    () => useEngineInstallTerminal('codex', scope),
    { wrapper: wrapper() },
  );
  const toolsHook = renderHook(() => useEngineStationTools('codex', scope), {
    wrapper: wrapper(),
  });
  await waitFor(() => {
    expect(installerHook.result.current.query.isSuccess).toBe(true);
    expect(toolsHook.result.current.query.isSuccess).toBe(true);
  });
  expect('offered' in installerHook.result.current).toBe(false);
  expect('offered' in toolsHook.result.current).toBe(false);
  expect(requests.some((path) => path.includes('feature-previews'))).toBe(
    false,
  );
});

it('the installer read names the failure kinds this client knows, so an older host or a newer one can answer in kind', async () => {
  serve(() => ok(installer({ kind: 'stopped', exitCode: 1 })));
  const { result } = renderHook(
    () => useEngineInstallTerminal('codex', scope),
    {
      wrapper: wrapper(),
    },
  );
  await waitFor(() => expect(result.current.query.isSuccess).toBe(true));
  const requested = requests.find((path) => path.includes('install-terminal'));
  expect(requested).toBeDefined();
  expect(seenQueries[seenQueries.length - 1]).toContain('script-blocked');
});

it('keeps graduated capabilities for consumers but drops legacy transitional entries', async () => {
  serve(() =>
    ok([
      { id: 'real-consumer', label: 'Real', description: 'x', enabled: false },
      {
        id: 'guided-engine-setup',
        label: 'Guided engine setup',
        description: 'x',
        enabled: true,
        transitional: true,
      },
      {
        id: 'workload-budget-settings',
        label: 'Workload budget settings',
        description: 'x',
        enabled: true,
        graduated: true,
      },
    ]),
  );
  const previews = await fetchFeaturePreviews(scope.apiBase, scope);
  expect(previews.map((preview) => preview.id)).toEqual([
    'real-consumer',
    'workload-budget-settings',
  ]);
  expect(previews[1]).toMatchObject({ enabled: true, graduated: true });
});
