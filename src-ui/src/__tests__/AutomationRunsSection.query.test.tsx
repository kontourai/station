// @vitest-environment jsdom
/**
 * The automation page's Runs card, against the real run query and controlled
 * HTTP answers: a read still on the wire is not "hasn't run yet", a refused
 * read says so and is retried in place (the same card, not a rerun of the
 * automation), and only a read that answered empty says "hasn't run yet".
 * This is the page's counterpart to the run table's own query test
 * (`JobDetail.query.test.tsx`); it uses controlled fixtures, not a real
 * server.
 */
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  _setApiBase,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { useLinkArrival } from '../components/scheduler/useDeepLinkRunFocus';
import { NavigationProvider } from '../contexts/NavigationContext';
import {
  AutomationRunsSection,
  useAutomationRunRows,
} from '../views/schedule/AutomationRunsSection';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const job = {
  name: 'daily-repo-digest',
  provider: 'built-in',
  enabled: true,
  agent: 'release-helper',
  schedule: { kind: 'cron', expr: '0 8 * * 1-5', timezone: 'America/Denver' },
  prompt: 'Summarize.',
  target: {
    kind: 'dedicated',
    agent: 'release-helper',
    conversationId: 'conv-digest',
  },
} as unknown as SchedulerJob;

function Harness({ automation = job }: { automation?: SchedulerJob }) {
  const { query, rows } = useAutomationRunRows(automation);
  return (
    <AutomationRunsSection
      job={automation}
      rows={rows}
      query={query}
      runTarget={null}
      linkArrival={useLinkArrival(null)}
      destinations={
        { openChat: vi.fn(), openTask: vi.fn() } as unknown as Parameters<
          typeof AutomationRunsSection
        >[0]['destinations']
      }
    />
  );
}

test('the Runs card keeps pending, refused and empty reads apart, and retries in place by keyboard', async () => {
  const authority = {
    apiBase: 'https://station.test',
    authorityKey: 'runs-card-fixture:1',
    isCurrent: () => true,
  };
  const firstRead = deferred<Response>();
  const retryRead = deferred<Response>();
  const unexpected: string[] = [];
  let runReads = 0;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const user = userEvent.setup();
  _setApiBase(authority.apiBase);
  // Declared fixture authority precondition, not evidence of real authentication.
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase();
      if (
        url.origin === authority.apiBase &&
        method === 'GET' &&
        !url.search &&
        url.pathname === '/api/runs'
      ) {
        runReads += 1;
        if (runReads === 1) return firstRead.promise;
        if (runReads === 2) return retryRead.promise;
      }
      const request = `${method} ${url.href}`;
      unexpected.push(request);
      throw new Error(`Unexpected runs-card fixture request: ${request}`);
    }),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(runReads).toBe(1));
    // On the wire: a skeleton, never "hasn't run yet".
    expect(screen.getByLabelText('Loading run history')).toBeTruthy();
    expect(screen.queryByText('Hasn’t run yet')).toBeNull();

    await act(async () => {
      firstRead.resolve(
        response(
          { success: false, error: 'Run history storage unavailable' },
          503,
        ),
      );
    });
    // Refused: its own state with a Retry, and still not "hasn't run yet".
    const refusal = await screen.findByRole('alert');
    expect(refusal.textContent?.trim()).not.toBe('');
    expect(screen.getByText("Couldn't load run history")).toBeTruthy();
    expect(screen.queryByText('Hasn’t run yet')).toBeNull();
    const retry = within(refusal).getByRole('button', { name: 'Retry' });
    await user.tab();
    expect(document.activeElement).toBe(retry);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(runReads).toBe(2));
    // While the retry is on the wire the failure stays on screen: no
    // skeleton flicker, and no "hasn't run yet".
    expect(screen.queryByLabelText('Loading run history')).toBeNull();
    expect(screen.queryByText('Hasn’t run yet')).toBeNull();
    expect(screen.getByText("Couldn't load run history")).toBeTruthy();

    await act(async () => {
      retryRead.resolve(response({ success: true, data: [] }));
    });
    // Answered, and empty: only now does it say so, in the same card.
    expect(await screen.findByText('Hasn’t run yet')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(unexpected).toEqual([]);
  } finally {
    cleanup();
    firstRead.resolve(
      response({ success: false, error: 'Fixture released' }, 503),
    );
    retryRead.resolve(
      response({ success: false, error: 'Fixture released' }, 503),
    );
    await client.cancelQueries();
    client.clear();
    setClientCredentialResolver(undefined);
    _setApiBase('');
    vi.unstubAllGlobals();
  }
});

// A chat automation's runs and a file-output automation's: the card says one
// thing, once, above the strip, for both. Runs held from an earlier
// answer are the held note's ("As of {time} · Refresh"); "Couldn't load run
// history" and its Retry are only for a read with nothing to show (above).
test.each([
  ['a chat automation', job],
  [
    'a file-output automation',
    { ...job, target: undefined } as unknown as SchedulerJob,
  ],
] as const)(
  'a failed refresh of %s keeps the cached runs under one held note, From {time} · Refresh, above the strip',
  async (_kind, automation) => {
    const authority = {
      apiBase: 'https://station.test',
      authorityKey: 'runs-card-refresh:1',
      isCurrent: () => true,
    };
    const cached = {
      runId: 'schedule:built-in:daily-repo-digest:cached-run',
      source: 'schedule',
      sourceId: 'daily-repo-digest',
      providerId: 'built-in',
      status: 'completed',
      startedAt: '2026-11-27T15:00:00.000Z',
      updatedAt: '2026-11-27T15:00:03.000Z',
      completedAt: '2026-11-27T15:00:03.000Z',
      attempt: 1,
      maxAttempts: 1,
      retryEligible: false,
      metadata: { durationSecs: 3, legacyLogId: 'cached-run' },
    };
    const unexpected: string[] = [];
    let runReads = 0;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const user = userEvent.setup();
    _setApiBase(authority.apiBase);
    setClientCredentialResolver(() => ({
      origin: authority.apiBase,
      requestAuthority: authority,
    }));
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
        );
        const method = (
          init?.method ?? (input instanceof Request ? input.method : 'GET')
        ).toUpperCase();
        if (
          url.origin === authority.apiBase &&
          method === 'GET' &&
          !url.search &&
          url.pathname === '/scheduler/jobs'
        ) {
          return response({ success: true, data: [] });
        }
        if (
          url.origin === authority.apiBase &&
          method === 'GET' &&
          !url.search &&
          url.pathname === '/api/runs'
        ) {
          runReads += 1;
          if (runReads === 2)
            return response({ success: false, error: 'Refresh refused' }, 503);
          return response({ success: true, data: [cached] });
        }
        const request = `${method} ${url.href}`;
        unexpected.push(request);
        throw new Error(`Unexpected runs-card fixture request: ${request}`);
      }),
    );
    try {
      render(
        <QueryClientProvider client={client}>
          <NavigationProvider>
            <Harness automation={automation} />
          </NavigationProvider>
        </QueryClientProvider>,
      );
      // The first read answers with a run.
      const cachedRuns = () => screen.getByRole('list', { name: 'Runs' });
      await waitFor(() => expect(cachedRuns()).toBeTruthy());
      expect(document.querySelector('.held-read-note')).toBeNull();
      // A refresh is refused: the cached run stays, under the one held note.
      await act(async () => {
        await client.refetchQueries().catch(() => {});
      });
      await waitFor(() => expect(runReads).toBe(2));
      const notice = (await waitFor(() => {
        const found = document.querySelector('.held-read-note');
        expect(found).toBeTruthy();
        return found;
      })) as Element;
      expect(notice.textContent).toMatch(/^As of .+·Refresh$/);
      // The held note is the only voice: no "Couldn't refresh run history"
      // row, no danger badge, and no second Retry.
      expect(
        screen.queryByText(/couldn.t (refresh|load) run history/i),
      ).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(document.querySelectorAll('.held-read-note')).toHaveLength(1);
      // The cached runs stay, and the note is above the strip that sits above them.
      const strip = document.querySelector(
        '.automation-page__strip',
      ) as Element;
      expect(
        notice.compareDocumentPosition(strip) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        strip.compareDocumentPosition(cachedRuns()) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const refresh = screen.getByRole('button', { name: 'Refresh' });
      await user.tab();
      expect(document.activeElement).toBe(refresh);
      // Refresh reads again, in place, and the note clears on the answer.
      await user.keyboard('{Enter}');
      await waitFor(() => expect(runReads).toBe(3));
      await waitFor(() =>
        expect(document.querySelector('.held-read-note')).toBeNull(),
      );
      expect(cachedRuns()).toBeTruthy();
      expect(unexpected).toEqual([]);
    } finally {
      cleanup();
      await client.cancelQueries();
      client.clear();
      setClientCredentialResolver(undefined);
      _setApiBase('');
      vi.unstubAllGlobals();
    }
  },
);

test('Restart monitor names the job the page is showing on the wire', async () => {
  const authority = {
    apiBase: 'https://station.test',
    authorityKey: 'monitor-restart:1',
    isCurrent: () => true,
  };
  const writes: string[] = [];
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if ((init?.method ?? 'GET') === 'GET')
        return response({ success: true, data: [] });
      writes.push(`${init?.method} ${url}`);
      return response({ success: false, error: 'Job not found' }, 404);
    }),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <NavigationProvider>
          <Harness
            automation={
              {
                ...job,
                target: undefined,
                unattendedPrincipal: {
                  kind: 'scheduled-job',
                  jobId: 'observed-job',
                },
                monitor: {
                  kind: 'github-pull-request',
                  objective: 'review-ready',
                  target: 'https://github.com/example/repository/pull/1',
                  projectId: 'project-1',
                  agentId: 'reviewer',
                },
                monitorState: { lastOutcome: 'terminal', usageKnown: true },
              } as unknown as SchedulerJob
            }
          />
        </NavigationProvider>
      </QueryClientProvider>,
    );
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Restart monitor' }));
    expect(
      await screen.findByText('Couldn’t restart the monitor'),
    ).toBeTruthy();
    expect(writes).toEqual([
      'POST https://station.test/scheduler/jobs/daily-repo-digest/monitor/restart?jobId=observed-job',
    ]);
  } finally {
    cleanup();
    await client.cancelQueries();
    client.clear();
    setClientCredentialResolver(undefined);
    _setApiBase('');
    vi.unstubAllGlobals();
  }
});

test('the first run in its own chat is read again until it names that chat', async () => {
  const authority = {
    apiBase: 'https://station.test',
    authorityKey: 'runs-card-first-chat:1',
    isCurrent: () => true,
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  let reads = 0;
  _setApiBase(authority.apiBase);
  setClientCredentialResolver(() => ({
    origin: authority.apiBase,
    requestAuthority: authority,
  }));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      reads += 1;
      return response({
        success: true,
        data: [
          {
            runId: 'schedule:built-in:daily-repo-digest:first',
            source: 'schedule',
            sourceId: 'daily-repo-digest',
            providerId: 'built-in',
            status: 'running',
            startedAt: '2026-11-27T15:00:00.000Z',
            updatedAt: '2026-11-27T15:00:00.000Z',
            attempt: 1,
            maxAttempts: 1,
            retryEligible: false,
            metadata: {
              legacyLogId: 'first-1',
              runTarget: {
                kind: 'dedicated',
                ...(reads > 1 ? { conversationId: 'conv-digest' } : {}),
              },
            },
          },
        ],
      });
    }),
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <NavigationProvider>
          <Harness />
        </NavigationProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText('Working')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /open in chat/i })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /open in chat/i }),
      ).toBeTruthy(),
    );
    // Once it does, it isn't asked for again.
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(reads).toBe(2);
  } finally {
    cleanup();
    await client.cancelQueries();
    client.clear();
    vi.useRealTimers();
    setClientCredentialResolver(undefined);
    _setApiBase('');
    vi.unstubAllGlobals();
  }
});
