// @vitest-environment jsdom
/**
 * Home's look for the programs after an install, against a host that behaves
 * like Station's: its status answer comes from a discovery it keeps for up to a
 * minute, so a plain read right after the look can still describe the computer
 * as it was before the installer ran. The registry recheck, the status read and
 * the engine connections go through the real SDK; only the host's transport is
 * a fixture. Nothing is installed.
 */
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const API_BASE = 'https://found-engines.test';
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ apiBase: API_BASE }),
}));
vi.mock('../../../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../../../contexts/ConfigContext', () => ({ useConfig: () => null }));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => null,
}));

const { useFoundEngines } = await import('../FoundEngines');

const host = {
  /** Whether the program is on the computer now. */
  installed: false,
  /** What the host's kept discovery says; it moves only when asked for fresh. */
  kept: false,
  calls: [] as string[],
};

function codex(detected: boolean) {
  return {
    engineId: 'codex',
    name: 'Codex',
    detected,
    ready: false,
    source: null,
    reason: detected ? 'sign_in_required' : 'missing_prerequisites',
  };
}

function serve() {
  setClientCredentialResolver(() => ({
    origin: API_BASE,
    transport: async (url, init) => {
      const target = new URL(String(url));
      const method = init?.method ?? 'GET';
      host.calls.push(`${method} ${target.pathname}${target.search}`);
      const answer = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      if (target.pathname === '/acp/registry/recheck') {
        // The look re-reads the shell's PATH: the program is findable from now
        // on, but the kept discovery has not been asked again.
        host.installed = true;
        return answer({ success: true, data: [] });
      }
      if (target.pathname === '/api/system/status') {
        if (target.searchParams.get('fresh') === '1')
          host.kept = host.installed;
        return answer({ externalEngines: [codex(host.kept)] });
      }
      if (target.pathname === '/api/connections/agents')
        return answer({ success: true, data: [] });
      throw new Error(`Unmodeled request ${method} ${target.pathname}`);
    },
  }));
}

function Harness() {
  const found = useFoundEngines();
  return (
    <>
      <p data-testid="found">
        {found.rows.map((row) => `${row.name}:${row.step}`).join(',') || 'none'}
      </p>
      <p data-testid="nothing">{String(found.nothingInstalled)}</p>
      <button type="button" onClick={() => void found.recheck()}>
        look
      </button>
    </>
  );
}

beforeEach(() => {
  host.installed = false;
  host.kept = false;
  host.calls = [];
  _setApiBase(API_BASE);
  serve();
});
afterEach(() => {
  cleanup();
  _setApiBase('');
  setClientCredentialResolver(undefined);
});

test('after the look, Home reads what Station finds from a discovery that began after it: an engine the host’s kept answer still calls missing is found', async () => {
  render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false } },
        })
      }
    >
      <Harness />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      screen.getByTestId('nothing').textContent,
      host.calls.join('\n'),
    ).toBe('true'),
  );
  expect(screen.getByTestId('found').textContent).toBe('none');

  fireEvent.click(screen.getByRole('button', { name: 'look' }));
  await waitFor(() =>
    expect(screen.getByTestId('found').textContent).toBe('Codex:add'),
  );
  expect(screen.getByTestId('nothing').textContent).toBe('false');
  // The read that counted asked for a discovery of its own, after the look.
  const look = host.calls.indexOf('POST /acp/registry/recheck');
  const fresh = host.calls.indexOf('GET /api/system/status?fresh=1');
  expect(look).toBeGreaterThan(-1);
  expect(fresh).toBeGreaterThan(look);
});
