import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AUTOMATION_EVENT_FIELDS,
  type AutomationConfiguration,
  type AutomationRule,
  GITHUB_NEW_ITEM_EVENTS,
} from '@kontourai/station-contracts/automation';
import {
  GITHUB_ISSUE_FIELDS,
  GITHUB_PULL_REQUEST_FIELDS,
  ISSUE_OPENED,
  PULL_REQUEST_OPENED,
} from '@kontourai/telltale';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createAutomationRoutes } from '../../../routes/operations/automations.js';
import { FeaturePreviewRegistry } from '../../feature-previews/feature-preview-registry.js';
import { BuiltinScheduler } from '../../scheduling/builtin-scheduler.js';
import { createSchedulerLedger } from '../../scheduling/scheduler-ledger.js';
import {
  automationConfigurationFingerprint,
  classifyAutomationPolicy,
} from '../automation-intent.js';
import {
  type AutomationLedger,
  createAutomationLedger,
  SharedAutomationLedger,
} from '../automation-ledger.js';
import { AutomationStore } from '../automation-store.js';
import {
  CURSOR_OVERLAP_MS,
  composeGitHubAutomationObservation,
  composeGitHubNewItemsSetting,
  FUTURE_ITEM_SKEW_MS,
  GitHubPollAutomationPoller,
  githubNewItemsEnabled,
  pinnedWorkflowFiles,
  settleRetiredGitHubObservations,
  withNextPollTimes,
} from '../github-poll.js';
import {
  GITHUB_ITEM_REPOSITORY,
  githubIssue,
  githubItemsFetcher,
  githubPullRequest,
  ISSUE_RULE,
} from './fixtures/github-created-fixture.js';
import refusals from './fixtures/github-item-refusals.json';
import {
  QUALIFICATION_RULE,
  workflowRun,
} from './fixtures/workflow-run-fixture.js';

const makeTempDir = trackTempDirs();
const enabledPreview = {
  select: <T>(branches: { enabled: () => T; disabled: () => T }) =>
    branches.enabled(),
};

const INTERVAL = 300_000;
const WORKFLOW_RUNS_URL =
  'https://api.github.com/repos/kontourai/station/actions/workflows/main-qualification.yml/runs?status=completed&per_page=20';

function configuration(
  rules: readonly AutomationRule[] = [QUALIFICATION_RULE],
): AutomationConfiguration {
  return {
    schemaVersion: 1,
    sources: [
      {
        id: 'source-1',
        kind: 'github-poll',
        name: 'station',
        repository: 'kontourai/station',
        enabled: true,
        grants: [
          {
            projectId: 'station',
            agentId: 'repairer',
            actions: ['dispatch-task'],
          },
        ],
        credentialSecretBinding: 'github-token',
        pollIntervalMs: INTERVAL,
      },
    ],
    rules,
  };
}

function writeConfiguration(home: string, value: AutomationConfiguration) {
  const path = join(home, 'security', 'automations.json');
  mkdirSync(join(home, 'security'), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** GitHub's list shape: `{ total_count, workflow_runs }`. */
function listing(runs: readonly unknown[], status = 200): Response {
  return new Response(
    JSON.stringify(
      status === 200
        ? { total_count: runs.length, workflow_runs: runs }
        : { message: 'Bad credentials' },
    ),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

function resolver() {
  const settle = vi.fn();
  return {
    settle,
    resolveForIntegration: vi.fn(async () => ({
      environment: { GITHUB_TOKEN: 'ghs_test_token' },
      settlement: { settle },
    })),
  };
}

const iso = (ms: number) =>
  new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

describe('github-poll through the built-in scheduler tick', () => {
  test('the scheduler tick polls the source and records a matched delivery, starting nothing', async () => {
    const home = makeTempDir('automation-poll-home-');
    writeConfiguration(home, configuration());
    const automationDirectory = join(home, 'automation');
    const credentials = resolver();
    const fetcher = vi.fn(async () =>
      listing([
        workflowRun({
          conclusion: 'failure',
          updatedAt: iso(Date.now() - 60_000),
        }),
      ]),
    );
    const turnAdapter = { invoke: vi.fn() };
    const shared = new SharedAutomationLedger(() =>
      createAutomationLedger({ directory: automationDirectory }),
    );
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: join(home, 'scheduler') }),
      turnAdapter,
      automationPoller: new GitHubPollAutomationPoller({
        preview: enabledPreview,
        store: new AutomationStore(home),
        ledger: shared,
        fetcher,
        integrationSecretResolver: credentials as never,
      }),
    });
    const reader = createAutomationLedger({ directory: automationDirectory });
    try {
      scheduler.start();
      await vi.waitFor(() =>
        expect(reader.listDeliveries()).toEqual([
          expect.objectContaining({
            sourceId: 'source-1',
            semanticKey: 'workflow_run:37423043587:1:completed',
            outcome: 'matched',
            ruleId: 'rule-qualification',
            episodeId: '37423043587',
          }),
        ]),
      );
    } finally {
      await scheduler.stop();
    }
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(WORKFLOW_RUNS_URL);
    expect(init.redirect).toBe('error');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer ghs_test_token',
    );
    // The external monitor's credential path: exact binding, settled once.
    expect(credentials.resolveForIntegration).toHaveBeenCalledWith({
      integrationId: 'automation:github-poll',
      secretEnvRefs: { GITHUB_TOKEN: 'github-token' },
    });
    expect(credentials.settle).toHaveBeenCalledExactlyOnceWith({
      outcome: 'success',
    });
    expect(reader.listEpisodes()).toEqual([
      expect.objectContaining({ episodeId: '37423043587', state: 'open' }),
    ]);
    // Observe-only: no scheduled turn and no action claim.
    expect(turnAdapter.invoke).not.toHaveBeenCalled();
    expect(reader.pollState('source-1')).toMatchObject({ lastOutcome: 'ok' });
    // stop() closed the poller's ledger: the next use reopens it.
    expect(() => shared.get().listDeliveries()).not.toThrow();
    shared.close();
    reader.close();
  });

  test('stop() waits for an in-flight poll and aborts its request', async () => {
    const home = makeTempDir('automation-poll-stop-');
    writeConfiguration(home, configuration());
    let aborted = false;
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );
    const close = vi.fn();
    const stopLedger = createAutomationLedger({
      directory: join(home, 'automation'),
    });
    const scheduler = new BuiltinScheduler({
      ledger: createSchedulerLedger({ directory: join(home, 'scheduler') }),
      turnAdapter: { invoke: vi.fn() },
      automationPoller: new GitHubPollAutomationPoller({
        preview: enabledPreview,
        store: new AutomationStore(home),
        ledger: {
          get: () => stopLedger,
          getExisting: () => stopLedger,
          close,
        },
        fetcher,
        integrationSecretResolver: resolver() as never,
      }),
    });
    scheduler.start();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await scheduler.stop();
    expect(aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    stopLedger.close();
  });
});

describe('GitHubPollAutomationPoller', () => {
  let home: string;
  let directory: string;
  let ledger: AutomationLedger;
  const signal = new AbortController().signal;
  const T0 = Date.parse('2026-10-06T08:00:00.000Z');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    home = makeTempDir('automation-poller-');
    directory = join(home, 'automation');
    writeConfiguration(home, configuration());
    ledger = createAutomationLedger({ directory, busyTimeoutMs: 200 });
  });
  afterEach(() => {
    ledger.close();
    vi.useRealTimers();
  });

  function poller(
    fetcher: (url: string) => Promise<Response>,
    secrets: ReturnType<typeof resolver> = resolver(),
  ) {
    const instance = new GitHubPollAutomationPoller({
      preview: enabledPreview,
      store: new AutomationStore(home),
      ledger: {
        get: () => ledger,
        getExisting: () => ledger,
        close: () => undefined,
      },
      fetcher,
      integrationSecretResolver: secrets as never,
    });
    return {
      poll: (input: Parameters<GitHubPollAutomationPoller['poll']>[0]) => {
        vi.setSystemTime(input.now);
        return instance.poll(input);
      },
    };
  }

  test('a personal Station always observes; hosted composition constructs no poller', async () => {
    const personal = composeGitHubAutomationObservation(false, {
      store: new AutomationStore(home),
      ledger: {
        get: () => ledger,
        getExisting: () => ledger,
        close: () => undefined,
      },
    });
    expect(personal.poller).toBeDefined();
    expect(
      personal.preview?.select({ enabled: () => true, disabled: () => false }),
    ).toBe(true);
    const hosted = composeGitHubAutomationObservation(true, {
      store: new AutomationStore(home),
      ledger: {
        get: () => ledger,
        getExisting: () => ledger,
        close: () => undefined,
      },
    });
    expect(hosted).toEqual({ preview: undefined, poller: undefined });
  });

  test('disabled preview does no IO; disabling during a fetch discards the observation', async () => {
    const registry = new FeaturePreviewRegistry(home, {
      info: () => undefined,
    } as never);
    const preview = registry.bind({
      id: 'github-automation-observations',
      label: 'GitHub observations',
      description: 'Observe only',
    });
    const get = vi.fn(() => ledger);
    const fetcher = vi.fn(async () => {
      await registry.setEnabled('github-automation-observations', false);
      return listing([
        workflowRun({ conclusion: 'failure', updatedAt: iso(T0 - 1000) }),
      ]);
    });
    const subject = new GitHubPollAutomationPoller({
      preview,
      store: new AutomationStore(home),
      ledger: { get, getExisting: () => undefined, close: () => undefined },
      fetcher,
      integrationSecretResolver: resolver() as never,
    });
    expect(await subject.poll({ now: T0, signal })).toEqual([]);
    expect(get).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    await registry.setEnabled('github-automation-observations', true);
    await subject.poll({ now: T0, signal });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(ledger.listDeliveries()).toEqual([]);
    expect(ledger.pollState('source-1')).toBeUndefined();
  });

  test('a run finishing during the fetch is checked against response observation time', async () => {
    const subject = poller(async () => {
      vi.setSystemTime(T0 + 2000);
      return listing([
        workflowRun({ conclusion: 'failure', updatedAt: iso(T0 + 1000) }),
      ]);
    });
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ matched: 1, refused: 0 }),
    ]);
  });

  test('disabling the preview during the first workflow prevents another request', async () => {
    const second = {
      ...QUALIFICATION_RULE,
      id: 'rule-second',
      match: {
        ...QUALIFICATION_RULE.match,
        where: {
          ...QUALIFICATION_RULE.match.where,
          'workflow.path': '.github/workflows/nightly.yml',
        },
      },
    };
    writeConfiguration(home, configuration([QUALIFICATION_RULE, second]));
    const registry = new FeaturePreviewRegistry(home, {
      info: () => undefined,
    } as never);
    const preview = registry.bind({
      id: 'github-automation-observations',
      label: 'GitHub observations',
      description: 'Observe only',
    });
    await registry.setEnabled('github-automation-observations', true);
    const fetcher = vi.fn(async () => {
      await registry.setEnabled('github-automation-observations', false);
      return listing([]);
    });
    const subject = new GitHubPollAutomationPoller({
      preview,
      store: new AutomationStore(home),
      ledger: {
        get: () => ledger,
        getExisting: () => ledger,
        close: () => undefined,
      },
      fetcher,
      integrationSecretResolver: resolver() as never,
    });
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'skipped-disabled' }),
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(ledger.pollState('source-1')).toBeUndefined();
  });

  test('a branch rule matches a same-repository run and does not match a fork run', async () => {
    const rule: AutomationRule = {
      ...QUALIFICATION_RULE,
      match: {
        ...QUALIFICATION_RULE.match,
        where: { 'run.head_branch': 'main' },
      },
    };
    writeConfiguration(home, configuration([rule]));
    const sameRepository = workflowRun({ id: 1001, updatedAt: iso(T0 - 2000) });
    const fork = workflowRun({
      id: 1002,
      event: 'pull_request',
      headRepository: 'contributor/station',
      updatedAt: iso(T0 - 1000),
    });
    expect(
      await poller(async () => listing([fork, sameRepository])).poll({
        now: T0,
        signal,
      }),
    ).toEqual([
      expect.objectContaining({ matched: 1, noMatch: 1, refused: 0 }),
    ]);
    expect(ledger.listDeliveries()).toEqual([
      expect.objectContaining({
        semanticKey: 'workflow_run:1002:1:completed',
        outcome: 'no-match',
      }),
      expect.objectContaining({
        semanticKey: 'workflow_run:1001:1:completed',
        outcome: 'matched',
      }),
    ]);
  });

  test('a matching fork run reads back as a stored intent without a branch', async () => {
    const rule: AutomationRule = {
      ...QUALIFICATION_RULE,
      episode: undefined,
      match: {
        ...QUALIFICATION_RULE.match,
        where: { 'run.event': 'pull_request' },
      },
    };
    writeConfiguration(home, configuration([rule]));
    const fork = workflowRun({
      event: 'pull_request',
      headRepository: 'contributor/station',
      updatedAt: iso(T0 - 1000),
    });
    expect(
      await poller(async () => listing([fork])).poll({ now: T0, signal }),
    ).toEqual([expect.objectContaining({ matched: 1 })]);
    const [intent] = ledger.listActionIntents();
    expect(intent?.event.fields).toMatchObject({
      'run.head_repository': 'contributor/station',
      'run.head_repository_id': '24680',
      'run.cross_repository': 'true',
    });
    expect(intent?.event.fields['run.head_branch']).toBeUndefined();
  });

  test('fork failures open separate episodes when the branch key is missing, and fork recovery closes none', async () => {
    const rule: AutomationRule = {
      ...QUALIFICATION_RULE,
      match: {
        ...QUALIFICATION_RULE.match,
        where: { 'run.conclusion': 'failure' },
      },
      episode: {
        keyFields: ['run.head_branch'],
        maxAttempts: 1,
        closeOn: {
          type: 'github.workflow_run.completed',
          where: { 'run.conclusion': 'success' },
        },
      },
    };
    writeConfiguration(home, configuration([rule]));
    const main = workflowRun({ id: 1001, updatedAt: iso(T0 - 3000) });
    const fork = (id: number, updatedAt: number, conclusion?: string) =>
      workflowRun({
        id,
        event: 'pull_request',
        headRepository: 'contributor/station',
        updatedAt: iso(updatedAt),
        conclusion,
      });
    const firstFork = fork(1002, T0 - 2000);
    const secondFork = fork(1003, T0 - 1000);
    const fetcher = vi.fn(async () => listing([secondFork, firstFork, main]));
    const subject = poller(fetcher);
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ matched: 3 }),
    ]);
    expect(ledger.listActionIntents()).toHaveLength(3);
    const states = () =>
      Object.fromEntries(
        ledger.listEpisodes().map(({ episodeId, state }) => [episodeId, state]),
      );
    expect(states()).toEqual({ 1001: 'open', 1002: 'open', 1003: 'open' });

    fetcher.mockImplementation(async () =>
      listing([fork(1004, T0, 'success')]),
    );
    expect(await subject.poll({ now: T0 + INTERVAL, signal })).toEqual([
      expect.objectContaining({ outcome: 'ok', seen: 1, noMatch: 1 }),
    ]);
    expect(states()).toEqual({ 1001: 'open', 1002: 'open', 1003: 'open' });

    const recovery = workflowRun({
      id: 1005,
      conclusion: 'success',
      updatedAt: iso(T0 + INTERVAL),
    });
    fetcher.mockImplementation(async () => listing([recovery]));
    expect(await subject.poll({ now: T0 + 2 * INTERVAL, signal })).toEqual([
      expect.objectContaining({ outcome: 'ok', seen: 1, noMatch: 1 }),
    ]);
    expect(states()).toEqual({ 1001: 'closed', 1002: 'open', 1003: 'open' });
  });

  test('GitHub repository letter case agrees at intake, rule matching and intent admission', async () => {
    const rule: AutomationRule = {
      ...QUALIFICATION_RULE,
      match: {
        ...QUALIFICATION_RULE.match,
        where: { repository: ['another/station', 'KONTOURAI/STATION'] },
      },
    };
    const config = configuration([rule]);
    const source = { ...config.sources[0], repository: 'KontourAI/Station' };
    writeConfiguration(home, { ...config, sources: [source] });
    const run = workflowRun({ updatedAt: iso(T0 - 1000) });
    expect(
      await poller(async () => listing([run])).poll({ now: T0, signal }),
    ).toEqual([expect.objectContaining({ matched: 1 })]);
    const [intent] = ledger.listActionIntents();
    if (!intent) throw new Error('Expected a retained intent');
    expect(intent.event.fields.repository).toBe('kontourai/station');
    expect(classifyAutomationPolicy(intent, source, rule).kind).toBe('current');
  });

  test('a partial look saves its cursor and a restart admits a late run without replaying deliveries', async () => {
    const latest = T0 - 1000;
    const page = Array.from({ length: 20 }, (_, index) =>
      workflowRun({
        id: 2000 - index,
        conclusion: index === 0 ? 'failure' : 'cancelled',
        updatedAt: iso(latest - index * 1000),
      }),
    );
    const subject = poller(async () =>
      Response.json({ total_count: 21, workflow_runs: page }),
    );
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'partial', matched: 1 }),
    ]);
    expect(ledger.pollState('source-1')?.cursorMs).toBe(latest);
    expect(ledger.listPolls()).toEqual([
      {
        sourceId: 'source-1',
        lastPolledAt: new Date(T0).toISOString(),
        lastOutcome: 'partial',
        cursorAt: new Date(latest).toISOString(),
        streams: [
          {
            stream: 'workflow_run',
            lastPolledAt: new Date(T0).toISOString(),
            lastOutcome: 'partial',
            reason: 'incomplete',
          },
        ],
      },
    ]);
    const firstDeliveries = ledger.listDeliveries();
    expect(firstDeliveries).toHaveLength(20);
    const firstIntents = ledger.listActionIntents();
    expect(firstIntents).toHaveLength(1);
    ledger.close();
    ledger = createAutomationLedger({ directory, busyTimeoutMs: 200 });
    expect(ledger.pollState('source-1')?.cursorMs).toBe(latest);
    const late = workflowRun({
      id: 2001,
      conclusion: 'cancelled',
      updatedAt: iso(latest - CURSOR_OVERLAP_MS - 1000),
    });
    const restarted = poller(async () =>
      Response.json({
        total_count: 22,
        workflow_runs: [late, ...page.slice(0, 19)],
      }),
    );
    expect(await restarted.poll({ now: T0 + INTERVAL, signal })).toEqual([
      expect.objectContaining({
        outcome: 'ok',
        matched: 0,
        noMatch: 1,
        duplicate: 19,
      }),
    ]);
    expect(ledger.listDeliveries()).toEqual([
      expect.objectContaining({
        semanticKey: 'workflow_run:2001:1:completed',
        outcome: 'no-match',
      }),
      ...firstDeliveries,
    ]);
    expect(ledger.listActionIntents()).toEqual(firstIntents);
    expect(ledger.pollState('source-1')?.cursorMs).toBe(latest);
  });

  test('a future-dated refused run cannot move the cursor past valid observations', async () => {
    const run = workflowRun({
      conclusion: 'failure',
      updatedAt: iso(T0 + 86400000),
    });
    const subject = poller(async () => listing([run]));
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ refused: 1, matched: 0 }),
    ]);
    expect(ledger.pollState('source-1')?.cursorMs).toBe(T0 - 72 * 3600000);
  });

  test('source revocation during a fetch records no delivery or checkpoint', async () => {
    const subject = poller(async () => {
      const config = configuration();
      writeConfiguration(home, {
        ...config,
        sources: config.sources.map((source) => ({
          ...source,
          enabled: false,
        })),
      });
      return listing([
        workflowRun({ conclusion: 'failure', updatedAt: iso(T0 - 1000) }),
      ]);
    });
    await subject.poll({ now: T0, signal });
    expect(ledger.listDeliveries()).toEqual([]);
    expect(ledger.pollState('source-1')).toBeUndefined();
  });

  test('re-polling the same run is a duplicate; a new attempt is new; not-due polls nothing', async () => {
    const red = workflowRun({
      conclusion: 'failure',
      updatedAt: iso(T0 - 60_000),
    });
    const fetcher = vi.fn(async () => listing([red]));
    const subject = poller(fetcher);
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'ok', matched: 1 }),
    ]);
    expect(await subject.poll({ now: T0 + INTERVAL - 1, signal })).toEqual([
      expect.objectContaining({ outcome: 'skipped-not-due' }),
    ]);
    expect(fetcher).toHaveBeenCalledOnce();

    expect(await subject.poll({ now: T0 + INTERVAL, signal })).toEqual([
      expect.objectContaining({ outcome: 'ok', duplicate: 1, matched: 0 }),
    ]);
    expect(ledger.listDeliveries()).toHaveLength(1);

    const rerun = workflowRun({
      conclusion: 'failure',
      runAttempt: 2,
      updatedAt: iso(T0 + INTERVAL),
    });
    fetcher.mockImplementation(async () => listing([red, rerun]));
    expect(await subject.poll({ now: T0 + 2 * INTERVAL, signal })).toEqual([
      expect.objectContaining({ duplicate: 1, matched: 1 }),
    ]);
    expect(
      ledger.listDeliveries().map(({ semanticKey }) => semanticKey),
    ).toEqual([
      'workflow_run:37423043587:2:completed',
      'workflow_run:37423043587:1:completed',
    ]);
  });

  test('a stale run is refused once, then the cursor passes it', async () => {
    const stale = workflowRun({
      id: 1001,
      conclusion: 'failure',
      updatedAt: iso(T0 - 73 * 60 * 60 * 1000),
    });
    const fetcher = vi.fn(async () => listing([stale]));
    const subject = poller(fetcher);
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ refused: 1, seen: 1 }),
    ]);
    expect(ledger.listDeliveries()).toEqual([
      expect.objectContaining({
        outcome: 'refused',
        reason: 'stale_event',
        semanticKey: 'workflow_run:1001:1:completed',
      }),
    ]);
    expect(await subject.poll({ now: T0 + INTERVAL, signal })).toEqual([
      expect.objectContaining({ refused: 0, seen: 0 }),
    ]);
    expect(ledger.listDeliveries()).toHaveLength(1);
  });

  test('a run inside the cursor overlap is re-read and dedupes', async () => {
    const early = workflowRun({
      id: 2001,
      conclusion: 'failure',
      updatedAt: iso(T0 - 1_000),
    });
    const fetcher = vi.fn(async () => listing([early]));
    const subject = poller(fetcher);
    await subject.poll({ now: T0, signal });
    const late = workflowRun({
      id: 2002,
      conclusion: 'success',
      updatedAt: iso(T0 - CURSOR_OVERLAP_MS / 2),
    });
    fetcher.mockImplementation(async () => listing([early, late]));
    expect(await subject.poll({ now: T0 + INTERVAL, signal })).toEqual([
      expect.objectContaining({ seen: 2, duplicate: 1, noMatch: 1 }),
    ]);
  });

  test('a malformed run is refused and never matched', async () => {
    const bad = workflowRun({
      id: 3001,
      conclusion: 'failure',
      updatedAt: iso(T0 - 1_000),
    });
    bad.head_sha = 'not-a-sha';
    const subject = poller(vi.fn(async () => listing([bad])));
    await subject.poll({ now: T0, signal });
    expect(ledger.listDeliveries()).toEqual([
      expect.objectContaining({
        outcome: 'refused',
        reason: 'malformed_request',
      }),
    ]);
    expect(ledger.listEpisodes()).toEqual([]);
  });

  test('an unauthorized poll records no delivery and keeps the cursor', async () => {
    const subject = poller(vi.fn(async () => listing([], 401)));
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'unauthorized' }),
    ]);
    expect(ledger.listDeliveries()).toEqual([]);
    expect(ledger.pollState('source-1')).toEqual({
      sourceId: 'source-1',
      lastPolledAt: T0,
      lastOutcome: 'unauthorized',
    });
  });

  /** The workflow-run stream's published record. */
  const workflowStream = () =>
    ledger
      .listPolls()
      .find(({ sourceId }) => sourceId === 'source-1')
      ?.streams?.find(({ stream }) => stream === 'workflow_run');

  test('GitHub refusing the credential reads as unauthorized', async () => {
    const subject = poller(vi.fn(async () => listing([], 401)));
    await subject.poll({ now: T0, signal });
    expect(workflowStream()).toMatchObject({
      lastOutcome: 'unauthorized',
      reason: 'unauthorized',
    });
  });

  test('a binding Station cannot resolve sends nothing and reads as credential_unresolved', async () => {
    const fetcher = vi.fn(async () => listing([]));
    const secrets = resolver();
    secrets.resolveForIntegration.mockRejectedValue(
      new Error('secret store locked'),
    );
    const subject = poller(fetcher, secrets);
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'unauthorized' }),
    ]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(workflowStream()).toMatchObject({
      lastOutcome: 'unauthorized',
      reason: 'credential_unresolved',
    });
  });

  test('a 404 for the repository reads as not_found', async () => {
    const subject = poller(
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    expect(await subject.poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'unavailable' }),
    ]);
    expect(workflowStream()).toMatchObject({
      lastOutcome: 'unavailable',
      reason: 'not_found',
    });
  });

  test('a source whose rules are all off spends no request', async () => {
    writeConfiguration(
      home,
      configuration([{ ...QUALIFICATION_RULE, mode: 'off' }]),
    );
    const fetcher = vi.fn(async () => listing([]));
    expect(await poller(fetcher).poll({ now: T0, signal })).toEqual([
      expect.objectContaining({ outcome: 'skipped-no-rules' }),
    ]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('a rule that leaves workflow.path open polls the whole repository', async () => {
    const open: AutomationRule = {
      ...QUALIFICATION_RULE,
      match: {
        type: 'github.workflow_run.completed',
        where: { 'run.conclusion': 'failure' },
      },
      episode: undefined,
    };
    writeConfiguration(home, configuration([open]));
    const fetcher = vi.fn(async (_url: string) => listing([]));
    await poller(fetcher).poll({ now: T0, signal });
    expect(fetcher.mock.calls[0]?.[0]).toBe(
      'https://api.github.com/repos/kontourai/station/actions/runs?status=completed&per_page=20',
    );
  });
});

describe('pinnedWorkflowFiles', () => {
  test('pins the files every matcher names, including closeOn', () => {
    expect(pinnedWorkflowFiles([QUALIFICATION_RULE])).toEqual([
      'main-qualification.yml',
    ]);
  });

  test('falls back to the repository when a path is outside .github/workflows', () => {
    expect(
      pinnedWorkflowFiles([
        {
          ...QUALIFICATION_RULE,
          match: {
            ...QUALIFICATION_RULE.match,
            where: { 'workflow.path': '../evil.yml' },
          },
        },
      ]),
    ).toBeUndefined();
  });
});

describe('new GitHub items through the poller and ledger', () => {
  const T0 = Date.parse('2026-12-06T08:00:00Z');
  const signal = new AbortController().signal;
  const issueKey = { sourceId: 'source-1', resource: 'issue' } as const;
  const pullKey = { sourceId: 'source-1', resource: 'pull_request' } as const;
  const pullRule: AutomationRule = {
    ...ISSUE_RULE,
    id: 'pull-rule',
    match: {
      type: 'github.pull_request.opened',
      where: {
        'pull_request.author_association': 'COLLABORATOR',
        'pull_request.draft': 'true',
        'pull_request.base_ref': 'main',
        'pull_request.cross_repository': 'true',
      },
    },
  };
  let home: string;
  let shared: SharedAutomationLedger;
  let previewOn: boolean;
  let observationsOn: boolean;
  let repositoryId: number;
  let items: (
    | ReturnType<typeof githubIssue>
    | ReturnType<typeof githubPullRequest>['listed']
  )[];
  let pullRequests: ReturnType<typeof githubPullRequest>['full'][];
  const credentials = resolver();
  const fetchItems = githubItemsFetcher({
    items: () => items,
    pullRequests: () => pullRequests,
    repository: () => ({ ...GITHUB_ITEM_REPOSITORY, id: repositoryId }),
  });
  /** A test's answer for one request; undefined falls through to the fixture. */
  let respond: ((url: string) => Response | undefined) | undefined;
  const fetcher = vi.fn(
    async (url: string, _init: RequestInit) =>
      respond?.(url) ??
      (url === WORKFLOW_RUNS_URL ? listing([]) : fetchItems(url)),
  );

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    home = makeTempDir('automation-created-poll-');
    const directory = join(home, 'automation');
    shared = new SharedAutomationLedger(
      () => createAutomationLedger({ directory }),
      () => existsSync(join(directory, 'automation.sqlite')),
    );
    previewOn = true;
    observationsOn = true;
    repositoryId = GITHUB_ITEM_REPOSITORY.id;
    items = [githubIssue(9, iso(T0 - 1_000))];
    pullRequests = [];
    respond = undefined;
    vi.clearAllMocks();
    writeConfiguration(home, configuration([ISSUE_RULE]));
  });

  afterEach(() => {
    shared.close();
    vi.useRealTimers();
  });

  function createPoller() {
    return new GitHubPollAutomationPoller({
      preview: {
        select: ({ enabled, disabled }) =>
          observationsOn ? enabled() : disabled(),
      },
      newItemsSetting: {
        select: ({ enabled, disabled }) => (previewOn ? enabled() : disabled()),
      },
      store: new AutomationStore(home),
      ledger: shared,
      fetcher,
      integrationSecretResolver: credentials as never,
    });
  }

  async function tick(now: number, poller = createPoller()) {
    vi.setSystemTime(now);
    return poller.poll({ now, signal });
  }

  test('Station’s item fields and types match the published Telltale contract', () => {
    expect(AUTOMATION_EVENT_FIELDS['github.issue.opened']).toEqual(
      GITHUB_ISSUE_FIELDS,
    );
    expect(AUTOMATION_EVENT_FIELDS['github.pull_request.opened']).toEqual(
      GITHUB_PULL_REQUEST_FIELDS,
    );
    // The Station type is `github.` plus Telltale's type for that resource.
    expect(
      Object.entries(GITHUB_NEW_ITEM_EVENTS).map(([type, { resource }]) => [
        type,
        resource,
      ]),
    ).toEqual([
      [`github.${ISSUE_OPENED}`, 'issue'],
      [`github.${PULL_REQUEST_OPENED}`, 'pull_request'],
    ]);
  });

  test('the ledger’s stream CHECK names exactly the contract’s resources', () => {
    shared.get();
    const db = new DatabaseSync(join(home, 'automation', 'automation.sqlite'), {
      readOnly: true,
    });
    try {
      const { sql } = db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE name = 'automation_created_poll_cursors'",
        )
        .get() as { sql: string };
      const named = /resource IN \(([^)]*)\)/.exec(sql)?.[1];
      expect(
        named?.split(',').map((value) => value.trim().slice(1, -1)),
      ).toEqual(
        Object.values(GITHUB_NEW_ITEM_EVENTS).map(({ resource }) => resource),
      );
    } finally {
      db.close();
    }
  });

  test('first enable records the four-member cursor and no backlog, then a restart delivers only the next issue', async () => {
    const first = createPoller();
    expect(await tick(T0, first)).toEqual([
      expect.objectContaining({ seen: 0, outcome: 'ok' }),
    ]);
    expect(shared.get().createdPollState(issueKey)?.cursor).toEqual({
      resource: 'issue',
      repository: 'kontourai/station',
      repositoryId,
      watermark: 9,
    });
    expect(shared.get().listDeliveries()).toEqual([]);
    expect(
      fetcher.mock.calls.every(
        ([url]) => !url.includes('/actions/') && !url.includes('/pulls'),
      ),
    ).toBe(true);
    expect(
      fetcher.mock.calls.some(
        ([url]) => url === 'https://api.github.com/repos/kontourai/station',
      ),
    ).toBe(true);
    for (const [, init] of fetcher.mock.calls)
      expect(new Headers(init.headers).get('Authorization')).toBe(
        'Bearer ghs_test_token',
      );
    expect(credentials.resolveForIntegration).toHaveBeenCalledExactlyOnceWith({
      integrationId: 'automation:github-poll',
      secretEnvRefs: { GITHUB_TOKEN: 'github-token' },
    });
    expect(credentials.settle).toHaveBeenCalledExactlyOnceWith({
      outcome: 'success',
    });
    first.close();
    items = [githubIssue(10, iso(T0 + 1_000)), ...items];
    const restarted = createPoller();
    expect(await tick(T0 + INTERVAL, restarted)).toEqual([
      expect.objectContaining({ matched: 1, seen: 1 }),
    ]);
    expect(shared.get().listDeliveries()).toEqual([
      expect.objectContaining({
        eventType: 'github.issue.opened',
        outcome: 'matched',
      }),
    ]);
    expect(shared.get().listActionIntents()).toEqual([
      expect.objectContaining({
        episodeId: 'issue:910010:opened',
        event: expect.objectContaining({
          fields: expect.objectContaining({ 'issue.number': '10' }),
        }),
      }),
    ]);
    expect(await tick(T0 + 2 * INTERVAL, restarted)).toEqual([
      expect.objectContaining({ seen: 0 }),
    ]);
    expect(shared.get().listDeliveries()).toHaveLength(1);
  });

  test('same-second issues commit independently and a crash rolls back the second delivery and cursor', async () => {
    await tick(T0);
    const beforeCrash = shared.get();
    const recordIntake = beforeCrash.recordIntake.bind(beforeCrash);
    const written: string[] = [];
    const crash = vi
      .spyOn(beforeCrash, 'recordIntake')
      .mockImplementation((input) => {
        const result = recordIntake(input);
        written.push(input.delivery.semanticKey);
        if (written.length === 2)
          throw new Error('Fixture crashed after recording intake');
        return result;
      });
    const created = iso(T0 + 1_000);
    items = [
      githubIssue(11, created),
      githubIssue(10, created),
      githubIssue(9, iso(T0 - 1_000)),
    ];
    expect(await tick(T0 + INTERVAL)).toEqual([]);
    expect(written).toEqual(['issue:910010:opened', 'issue:910011:opened']);
    expect(beforeCrash.createdPollState(issueKey)?.cursor?.watermark).toBe(10);
    expect(beforeCrash.listDeliveries()).toHaveLength(1);
    expect(
      beforeCrash.listActionIntents().map(({ episodeId }) => episodeId),
    ).toEqual(['issue:910010:opened']);
    crash.mockRestore();
    shared.close();

    expect(await tick(T0 + 2 * INTERVAL)).toEqual([
      expect.objectContaining({ matched: 1, seen: 1, duplicate: 0 }),
    ]);
    expect(
      shared
        .get()
        .listActionIntents()
        .map(({ episodeId }) => episodeId),
    ).toEqual(['issue:910010:opened', 'issue:910011:opened']);
    expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(11);
  });

  test.each([
    'rule',
    'source',
    'new items preview',
    'observations preview',
  ] as const)(
    'disarming via the %s drops the cursor and re-enabling baselines items opened while off',
    async (through) => {
      const enabled = configuration([ISSUE_RULE]);
      await tick(T0);
      switch (through) {
        case 'rule':
          writeConfiguration(
            home,
            configuration([{ ...ISSUE_RULE, mode: 'off' }]),
          );
          break;
        case 'source':
          writeConfiguration(home, {
            ...enabled,
            sources: enabled.sources.map((source) => ({
              ...source,
              enabled: false,
            })),
          });
          break;
        case 'new items preview':
          previewOn = false;
          break;
        case 'observations preview':
          observationsOn = false;
          break;
      }
      fetcher.mockClear();
      items = [githubIssue(10, iso(T0 + 1_000))];
      await tick(T0 + INTERVAL);
      expect(fetcher).not.toHaveBeenCalled();
      expect(shared.get().createdPollState(issueKey)).toBeUndefined();
      writeConfiguration(home, enabled);
      previewOn = observationsOn = true;
      await tick(T0 + 2 * INTERVAL);
      expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(
        10,
      );
      expect(shared.get().listDeliveries()).toEqual([]);
      items = [
        githubIssue(11, iso(T0 + 2 * INTERVAL + 1_000)),
        githubIssue(10, iso(T0 + 1_000)),
      ];
      expect(await tick(T0 + 3 * INTERVAL)).toEqual([
        expect.objectContaining({ matched: 1, seen: 1 }),
      ]);
    },
  );

  test('with the preview off an issue-only source opens no ledger and makes no requests', async () => {
    previewOn = false;
    await tick(T0);
    expect(fetcher).not.toHaveBeenCalled();
    expect(shared.getExisting()).toBeUndefined();
  });

  test.each([false, true])(
    'a workflow-only source uses its pinned runs endpoint with the preview set to %s',
    async (enabled) => {
      previewOn = enabled;
      writeConfiguration(home, configuration());
      await tick(T0);
      expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        WORKFLOW_RUNS_URL,
      ]);
    },
  );

  test('a mixed source preserves pinned workflow polling while its independent pull stream matches a fork', async () => {
    writeConfiguration(
      home,
      configuration([QUALIFICATION_RULE, ISSUE_RULE, pullRule]),
    );
    await tick(T0);
    fetcher.mockClear();
    const pull = githubPullRequest(iso(T0 + 1_000));
    items = [pull.listed];
    pullRequests = [pull.full];
    expect(await tick(T0 + INTERVAL)).toEqual([
      expect.objectContaining({ matched: 1, seen: 1 }),
    ]);
    expect(
      fetcher.mock.calls
        .filter(([url]) => url.includes('/actions/'))
        .map(([url]) => url),
    ).toEqual([WORKFLOW_RUNS_URL]);
    expect(fetcher.mock.calls.some(([url]) => url.includes('/pulls?'))).toBe(
      true,
    );
    expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(10);
    expect(shared.get().createdPollState(pullKey)?.cursor?.watermark).toBe(10);
    expect(shared.get().listActionIntents()[0]?.event).toMatchObject({
      type: 'github.pull_request.opened',
      semanticKey: 'pull_request:720010:opened',
      fields: {
        'pull_request.html_url': 'https://github.com/kontourai/station/pull/10',
        'pull_request.cross_repository': 'true',
      },
    });
  });

  test('a pull request from a deleted fork matches without a head repository, and one whose base branch is filtered matches only a rule that does not name it', async () => {
    const anyBase: AutomationRule = {
      ...pullRule,
      id: 'pull-any-base',
      match: {
        type: 'github.pull_request.opened',
        where: { 'pull_request.author_association': 'COLLABORATOR' },
      },
    };
    writeConfiguration(home, configuration([pullRule, anyBase]));
    await tick(T0);
    const numbered = (number: number) => {
      const pull = githubPullRequest(iso(T0 + 1_000));
      const htmlUrl = `https://github.com/kontourai/station/pull/${number}`;
      return {
        listed: {
          ...pull.listed,
          id: 910_000 + number,
          number,
          html_url: htmlUrl,
          pull_request: {
            url: `https://api.github.com/repos/kontourai/station/pulls/${number}`,
            html_url: htmlUrl,
          },
        } as typeof pull.listed,
        full: { ...pull.full, id: 720_000 + number, number, html_url: htmlUrl },
      };
    };
    const deletedFork = numbered(10);
    const filteredBase = numbered(11);
    items = [filteredBase.listed, deletedFork.listed];
    pullRequests = [
      {
        ...filteredBase.full,
        base: { ...filteredBase.full.base, ref: 'main..release' },
      },
      {
        ...deletedFork.full,
        // GitHub answers null for the head repository of a deleted fork.
        head: { ...deletedFork.full.head, repo: null },
      } as unknown as (typeof pullRequests)[number],
    ];
    expect(await tick(T0 + INTERVAL)).toEqual([
      expect.objectContaining({ outcome: 'ok', seen: 2, matched: 2 }),
    ]);
    const intents = shared
      .get()
      .listActionIntents()
      .map(({ ruleId, event }) => ({
        ruleId,
        number: event.fields['pull_request.number'],
        event,
      }))
      .sort((a, b) =>
        `${a.number}:${a.ruleId}`.localeCompare(`${b.number}:${b.ruleId}`),
      );
    expect(intents.map(({ ruleId, number }) => [number, ruleId])).toEqual([
      ['10', 'pull-any-base'],
      ['10', 'pull-rule'],
      ['11', 'pull-any-base'],
    ]);
    const fork = intents[0]!.event.fields;
    expect(fork).toMatchObject({
      'pull_request.cross_repository': 'true',
      'pull_request.base_ref': 'main',
    });
    expect(fork).not.toHaveProperty('pull_request.head_repository_id');
    const filtered = intents[2]!.event.fields;
    expect(filtered).not.toHaveProperty('pull_request.base_ref');
    expect(filtered).toMatchObject({
      'pull_request.head_repository_id': '9876',
      'pull_request.cross_repository': 'true',
    });
  });

  test('a shortened interval applies at the next tick, and a credential-free item stream still waits 15 minutes', async () => {
    const withInterval = (pollIntervalMs: number, anonymous: boolean) => {
      const config = configuration([QUALIFICATION_RULE, ISSUE_RULE]);
      writeConfiguration(home, {
        ...config,
        sources: config.sources.map((source) => {
          if (source.kind !== 'github-poll')
            throw new Error('Fixture requires a poll source');
          const { credentialSecretBinding, ...rest } = source;
          return anonymous
            ? { ...rest, pollIntervalMs }
            : { ...source, pollIntervalMs };
        }),
      });
    };
    const looked = (path: string) =>
      fetcher.mock.calls.filter(([url]) => url.includes(path)).length;
    const hour = 60 * 60_000;
    withInterval(hour, false);
    await tick(T0);
    // Shortened to a minute: the next tick a minute later looks at once.
    withInterval(60_000, false);
    fetcher.mockClear();
    await tick(T0 + 60_000);
    expect(looked('/actions/')).toBe(1);
    expect(looked('/issues')).toBeGreaterThan(0);
    const scheduled = withNextPollTimes(
      shared.get().listPolls(),
      new AutomationStore(home).read().sources,
    );
    expect(
      scheduled[0]?.streams?.map(({ stream, nextDueAt }) => [
        stream,
        nextDueAt,
      ]),
    ).toEqual([
      ['workflow_run', new Date(T0 + 120_000).toISOString()],
      ['issue', new Date(T0 + 120_000).toISOString()],
    ]);
    // Without a credential, a one-minute interval still spaces item looks
    // 15 minutes apart; the workflow stream follows the minute.
    withInterval(60_000, true);
    fetcher.mockClear();
    for (let minute = 2; minute < 16; minute += 1)
      await tick(T0 + minute * 60_000);
    expect(looked('/actions/')).toBe(14);
    expect(looked('/issues')).toBe(0);
    expect(
      withNextPollTimes(
        shared.get().listPolls(),
        new AutomationStore(home).read().sources,
      )[0]?.streams?.[1]?.nextDueAt,
    ).toBe(new Date(T0 + 60_000 + 15 * 60_000).toISOString());
    await tick(T0 + 16 * 60_000);
    expect(looked('/issues')).toBeGreaterThan(0);
  });

  test('credential-free streams retry no sooner than 15 minutes independently of workflow settings', async () => {
    const config = configuration([ISSUE_RULE, pullRule]);
    writeConfiguration(home, {
      ...config,
      sources: config.sources.map((source) => {
        if (source.kind !== 'github-poll')
          throw new Error('Fixture requires a poll source');
        const { credentialSecretBinding, ...anonymous } = source;
        return anonymous;
      }),
    });
    await tick(T0);
    expect(fetcher).toHaveBeenCalled();
    expect(credentials.resolveForIntegration).not.toHaveBeenCalled();
    fetcher.mockClear();
    await tick(T0 + INTERVAL);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await tick(T0 + 3 * INTERVAL)).toEqual([
      expect.objectContaining({ outcome: 'ok' }),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  test('a replaced repository stalls the stream and reports an unavailable source poll until reset', async () => {
    writeConfiguration(home, configuration([QUALIFICATION_RULE, ISSUE_RULE]));
    await tick(T0);
    repositoryId += 1;
    items = [githubIssue(10, iso(T0 + 1_000))];
    await tick(T0 + INTERVAL);
    expect(shared.get().createdPollState(issueKey)).toMatchObject({
      lastOutcome: 'repository_changed',
      cursor: { repositoryId: repositoryId - 1, watermark: 9 },
    });
    expect(shared.get().listPolls()).toEqual([
      expect.objectContaining({
        sourceId: 'source-1',
        lastOutcome: 'unavailable',
      }),
    ]);
    fetcher.mockClear();
    expect(await tick(T0 + INTERVAL * 2)).toEqual([
      expect.objectContaining({ outcome: 'unavailable' }),
    ]);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([WORKFLOW_RUNS_URL]);
    expect(shared.get().listPolls()[0]?.lastOutcome).toBe('unavailable');
    expect(shared.get().listDeliveries()).toEqual([]);
  });

  test('starting a stopped stream again from now, through the route, never starts a run for an item opened before it', async () => {
    writeConfiguration(home, configuration([ISSUE_RULE]));
    const routes = createAutomationRoutes(
      {
        listPolls: () => shared.get().listPolls(),
        listDeliveries: (limit) => shared.get().listDeliveries(limit),
        resetStoppedPollStream: (stream) =>
          shared.get().resetStoppedCreatedPoll(stream),
        preview: enabledPreview,
        newItemsSetting: enabledPreview,
        store: new AutomationStore(home),
        operator: async () => ({
          id: 'operator',
          assertCurrent: async () => undefined,
        }),
      },
      { warn: () => undefined } as never,
    );
    const reset = () =>
      routes.request('/sources/source-1/streams/issue/reset', {
        method: 'POST',
      });
    await tick(T0);
    // A working stream has nothing to start again.
    expect((await reset()).status).toBe(409);
    expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(9);

    // The repository is replaced; two issues open while the stream is stopped.
    repositoryId += 1;
    items = [githubIssue(10, iso(T0 + 1_000))];
    await tick(T0 + INTERVAL);
    expect(shared.get().createdPollState(issueKey)?.lastOutcome).toBe(
      'repository_changed',
    );
    items = [
      githubIssue(11, iso(T0 + INTERVAL + 1_000)),
      githubIssue(10, iso(T0 + 1_000)),
    ];
    await tick(T0 + 2 * INTERVAL);

    const response = await reset();
    expect(response.status).toBe(200);
    expect(shared.get().createdPollState(issueKey)).toBeUndefined();
    // The next look is a new baseline: both stalled issues are passed.
    await tick(T0 + 2 * INTERVAL + 60_000);
    expect(shared.get().createdPollState(issueKey)).toMatchObject({
      lastOutcome: 'ok',
      cursor: { repositoryId, watermark: 11 },
    });
    expect(shared.get().listActionIntents()).toEqual([]);
    // An issue opened after the reset starts its run, and only it.
    items = [githubIssue(12, iso(T0 + 3 * INTERVAL)), ...items];
    await tick(T0 + 3 * INTERVAL + 60_000);
    expect(
      shared
        .get()
        .listActionIntents()
        .map(({ episodeId }) => episodeId),
    ).toEqual(['issue:910012:opened']);
    expect(
      shared
        .get()
        .listDeliveries()
        .map(({ semanticKey }) => semanticKey),
    ).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/9100(10|11)/)]),
    );
  });

  test('turning the preview off during the listing prevents any later request and discards its response', async () => {
    fetcher.mockImplementationOnce(async (url) => {
      previewOn = false;
      return fetchItems(url);
    });
    expect(await tick(T0)).toEqual([
      expect.objectContaining({ outcome: 'skipped-disabled' }),
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(shared.get().createdPollState(issueKey)).toBeUndefined();
  });
  test('an issue dated just after Station’s clock waits, holds the issues after it, and is matched once the clock passes it', async () => {
    await tick(T0);
    const now = T0 + INTERVAL;
    items = [
      githubIssue(11, iso(now - 1_000)),
      githubIssue(10, iso(now + 2_000)),
      githubIssue(9, iso(T0 - 1_000)),
    ];
    expect(await tick(now)).toEqual([
      expect.objectContaining({ outcome: 'partial', seen: 0, matched: 0 }),
    ]);
    expect(shared.get().listDeliveries()).toEqual([]);
    expect(shared.get().createdPollState(issueKey)).toMatchObject({
      lastOutcome: 'not_yet',
      cursor: { watermark: 9 },
    });
    expect(shared.get().listPolls()[0]?.streams).toEqual([
      expect.objectContaining({
        stream: 'issue',
        lastOutcome: 'partial',
        reason: 'not_yet',
      }),
    ]);
    expect(await tick(now + INTERVAL)).toEqual([
      expect.objectContaining({ outcome: 'ok', matched: 2, seen: 2 }),
    ]);
    expect(
      shared
        .get()
        .listActionIntents()
        .map(({ episodeId }) => episodeId)
        .sort(),
    ).toEqual(['issue:910010:opened', 'issue:910011:opened']);
    expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(11);
  });

  test('an issue dated beyond the tolerated skew is refused as clock_behind, the stream moves past it, and its record says the clock is behind', async () => {
    await tick(T0);
    const now = T0 + INTERVAL;
    items = [
      githubIssue(11, iso(now - 1_000)),
      githubIssue(10, iso(now + FUTURE_ITEM_SKEW_MS + 60_000)),
      githubIssue(9, iso(T0 - 1_000)),
    ];
    expect(await tick(now)).toEqual([
      expect.objectContaining({
        outcome: 'partial',
        refused: 1,
        matched: 1,
        seen: 2,
      }),
    ]);
    expect(shared.get().createdPollState(issueKey)).toMatchObject({
      lastOutcome: 'clock_behind',
      cursor: { watermark: 11 },
    });
    const deliveries = shared.get().listDeliveries();
    expect(
      deliveries.map(({ outcome, reason }) => [outcome, reason ?? null]).sort(),
    ).toEqual([
      ['matched', null],
      ['refused', 'clock_behind'],
    ]);
    const [poll] = shared.get().listPolls();
    expect(poll?.lastOutcome).toBe('partial');
    expect(poll?.streams).toEqual([
      {
        stream: 'issue',
        lastPolledAt: new Date(now).toISOString(),
        lastOutcome: 'partial',
        reason: 'clock_behind',
      },
    ]);
    // The next look over nothing new is complete again.
    expect(await tick(now + INTERVAL)).toEqual([
      expect.objectContaining({ outcome: 'ok', seen: 0 }),
    ]);
    expect(shared.get().listPolls()[0]?.streams?.[0]).not.toHaveProperty(
      'reason',
    );
  });

  test('a look that runs out of requests records how far behind the stream is, and the next look goes on', async () => {
    await tick(T0);
    const now = T0 + INTERVAL;
    // Only #9 and #60 are on the newest page: every number between is read on
    // its own, more than one look's allowance.
    items = [
      githubIssue(60, iso(now - 1_000)),
      githubIssue(9, iso(T0 - 1_000)),
    ];
    expect(await tick(now)).toEqual([
      expect.objectContaining({ outcome: 'partial', seen: 0 }),
    ]);
    const state = shared.get().createdPollState(issueKey);
    expect(state?.lastOutcome).toBe('partial');
    const watermark = state?.cursor?.watermark ?? 0;
    expect(watermark).toBeGreaterThan(9);
    expect(watermark).toBeLessThan(60);
    const [stream] = shared.get().listPolls()[0]?.streams ?? [];
    expect(stream).toEqual({
      stream: 'issue',
      lastPolledAt: new Date(now).toISOString(),
      lastOutcome: 'partial',
      reason: 'incomplete',
      behind: 60 - watermark,
    });
    let at = now;
    for (let look = 0; look < 5; look += 1) {
      at += INTERVAL;
      const [summary] = await tick(at);
      if (summary?.outcome === 'ok') break;
    }
    expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(60);
    expect(shared.get().listPolls()[0]?.streams?.[0]).not.toHaveProperty(
      'behind',
    );
    expect(
      shared
        .get()
        .listActionIntents()
        .map(({ episodeId }) => episodeId),
    ).toEqual(['issue:910060:opened']);
  });

  test('one listing reads the configuration a bounded number of times however many requests it makes', async () => {
    const read = vi.spyOn(AutomationStore.prototype, 'read');
    await tick(T0);
    // Two reads per request, as before, would be more than the requests.
    expect(fetcher.mock.calls.length).toBeGreaterThan(10);
    expect(read.mock.calls.length).toBeLessThanOrEqual(8);
    read.mockRestore();
  });

  test('with observations off, a tick over an existing ledger with no stream rows writes nothing', async () => {
    writeConfiguration(home, configuration());
    await tick(T0);
    const existing = shared.getExisting();
    if (!existing) throw new Error('Fixture expects an existing ledger');
    expect(existing.createdPollState(issueKey)).toBeUndefined();
    const writes = vi.spyOn(
      existing as unknown as { transaction: (work: () => unknown) => unknown },
      'transaction',
    );
    observationsOn = false;
    fetcher.mockClear();
    expect(await tick(T0 + INTERVAL)).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    // A stream row to drop is a write, once.
    observationsOn = true;
    writeConfiguration(home, configuration([ISSUE_RULE]));
    await tick(T0 + 2 * INTERVAL);
    expect(existing.createdPollState(issueKey)).toBeDefined();
    writes.mockClear();
    observationsOn = false;
    await tick(T0 + 3 * INTERVAL);
    expect(writes).toHaveBeenCalledOnce();
    expect(existing.createdPollState(issueKey)).toBeUndefined();
    writes.mockClear();
    await tick(T0 + 4 * INTERVAL);
    expect(writes).not.toHaveBeenCalled();
  });

  test('an issue stream failure stays visible when the workflow stream has looked more recently', async () => {
    const config = configuration([QUALIFICATION_RULE, ISSUE_RULE]);
    writeConfiguration(home, {
      ...config,
      sources: config.sources.map((source) => {
        if (source.kind !== 'github-poll')
          throw new Error('Fixture requires a poll source');
        const { credentialSecretBinding, ...anonymous } = source;
        return anonymous;
      }),
    });
    respond = (url) =>
      url.includes('/issues?')
        ? new Response('{}', { status: 503 })
        : undefined;
    await tick(T0);
    respond = undefined;
    // The credential-free issue stream is not due again for 15 minutes.
    await tick(T0 + INTERVAL);
    const scheduled = () =>
      withNextPollTimes(
        shared.get().listPolls(),
        new AutomationStore(home).read().sources,
      );
    const [poll] = scheduled();
    expect(poll).toMatchObject({
      sourceId: 'source-1',
      lastPolledAt: new Date(T0 + INTERVAL).toISOString(),
      lastOutcome: 'unavailable',
    });
    expect(poll?.streams).toEqual([
      {
        stream: 'workflow_run',
        lastPolledAt: new Date(T0 + INTERVAL).toISOString(),
        lastOutcome: 'ok',
        nextDueAt: new Date(T0 + 2 * INTERVAL).toISOString(),
      },
      {
        stream: 'issue',
        lastPolledAt: new Date(T0).toISOString(),
        lastOutcome: 'unavailable',
        reason: 'unavailable',
        // A stream without a credential is spaced 15 minutes apart.
        nextDueAt: new Date(T0 + 15 * 60_000).toISOString(),
      },
    ]);
    // The published time is the poller's: not before it, and at it.
    fetcher.mockClear();
    await tick(T0 + 15 * 60_000 - 1);
    expect(
      fetcher.mock.calls.filter(([url]) => url.includes('/issues')),
    ).toEqual([]);
    await tick(T0 + 15 * 60_000);
    expect(
      fetcher.mock.calls.filter(([url]) => url.includes('/issues')).length,
    ).toBeGreaterThan(0);
    expect(scheduled()[0]?.streams?.[1]).toEqual({
      stream: 'issue',
      lastPolledAt: new Date(T0 + 15 * 60_000).toISOString(),
      lastOutcome: 'ok',
      nextDueAt: new Date(T0 + 30 * 60_000).toISOString(),
    });
  });

  test('a cursor that is not this stream’s stalls it once and later ticks make no request', async () => {
    shared.get().commitCreatedPoll(
      issueKey,
      {
        lastPolledAt: T0 - INTERVAL,
        lastOutcome: 'ok',
        cursor: {
          resource: 'pull_request',
          repository: 'kontourai/station',
          repositoryId,
          watermark: 9,
        },
      },
      () => undefined,
    );
    expect(await tick(T0)).toEqual([
      expect.objectContaining({ outcome: 'unavailable' }),
    ]);
    expect(shared.get().createdPollState(issueKey)?.lastOutcome).toBe(
      'invalid_cursor',
    );
    expect(shared.get().listPolls()[0]?.streams).toEqual([
      expect.objectContaining({
        stream: 'issue',
        lastOutcome: 'unavailable',
        reason: 'invalid_cursor',
      }),
    ]);
    // A stopped stream has no next look until a person resets it.
    expect(
      withNextPollTimes(
        shared.get().listPolls(),
        new AutomationStore(home).read().sources,
      )[0]?.streams?.[0],
    ).not.toHaveProperty('nextDueAt');
    fetcher.mockClear();
    expect(await tick(T0 + INTERVAL)).toEqual([
      expect.objectContaining({ outcome: 'unavailable' }),
    ]);
    expect(await tick(T0 + 2 * INTERVAL)).toEqual([
      expect.objectContaining({ outcome: 'unavailable' }),
    ]);
    expect(fetcher).not.toHaveBeenCalled();
    expect(shared.get().listDeliveries()).toEqual([]);
  });

  test.each([
    ['a rate limit (429)', 429, {}, 'unavailable', 'rate_limited'],
    [
      'a rate limit (403)',
      403,
      { 'x-ratelimit-remaining': '0' },
      'unavailable',
      'rate_limited',
    ],
    ['a forbidden read (403)', 403, {}, 'unavailable', 'forbidden'],
    ['a refused credential (401)', 401, {}, 'unauthorized', 'unauthorized'],
  ] as const)(
    '%s mid-listing keeps what was classified before it and waits a full interval',
    async (_name, status, headers, outcome, reason) => {
      await tick(T0);
      const now = T0 + INTERVAL;
      items = [
        githubIssue(12, iso(now - 1_000)),
        githubIssue(11, iso(now - 2_000)),
        githubIssue(10, iso(now - 3_000)),
        githubIssue(9, iso(T0 - 1_000)),
      ];
      // #11 is missing from the newest page, so it is read on its own, after
      // #10 is classified from the page.
      respond = (url) =>
        url.includes('/issues?')
          ? Response.json(items.filter(({ number }) => number !== 11))
          : url.endsWith('/issues/11')
            ? new Response('{}', { status, headers })
            : undefined;
      expect(await tick(now)).toEqual([
        expect.objectContaining({ outcome, matched: 1, seen: 1 }),
      ]);
      expect(
        shared
          .get()
          .listActionIntents()
          .map(({ episodeId }) => episodeId),
      ).toEqual(['issue:910010:opened']);
      expect(shared.get().createdPollState(issueKey)).toMatchObject({
        lastOutcome: reason,
        cursor: { watermark: 10 },
      });
      expect(shared.get().listPolls()[0]?.streams).toEqual([
        expect.objectContaining({
          stream: 'issue',
          lastOutcome: outcome,
          reason,
        }),
      ]);
      respond = undefined;
      fetcher.mockClear();
      expect(await tick(now + INTERVAL - 1)).toEqual([
        expect.objectContaining({ outcome: 'skipped-not-due' }),
      ]);
      expect(fetcher).not.toHaveBeenCalled();
      expect(await tick(now + INTERVAL)).toEqual([
        expect.objectContaining({ outcome: 'ok', matched: 2 }),
      ]);
      expect(shared.get().createdPollState(issueKey)?.cursor?.watermark).toBe(
        12,
      );
    },
  );

  describe('a 403 or 429 from GitHub, told apart in Station’s fetch wrapper', () => {
    /** One recorded refusal as GitHub sends it, the reset moved to `resetAt`. */
    const recorded = (
      name: keyof typeof refusals,
      resetAt?: number,
    ): Response => {
      const { status, headers, body } = refusals[name] as {
        status: number;
        headers: Record<string, string>;
        body: unknown;
      };
      return new Response(JSON.stringify(body), {
        status,
        headers: {
          ...headers,
          ...(resetAt !== undefined && headers['x-ratelimit-reset']
            ? { 'x-ratelimit-reset': String(Math.floor(resetAt / 1000)) }
            : {}),
        },
      });
    };
    const issueStream = () =>
      withNextPollTimes(
        shared.get().listPolls(),
        new AutomationStore(home).read().sources,
      )[0]?.streams?.find(({ stream }) => stream === 'issue');

    test('a used-up allowance is rate_limited with its reset, and the stream waits for the reset before it asks again', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      const resetAt = now + 40 * 60_000;
      respond = (url) =>
        url.includes('/issues?')
          ? recorded('primaryRateLimit', resetAt)
          : undefined;
      expect(await tick(now)).toEqual([
        expect.objectContaining({ outcome: 'unavailable' }),
      ]);
      expect(issueStream()).toEqual({
        stream: 'issue',
        lastPolledAt: new Date(now).toISOString(),
        lastOutcome: 'unavailable',
        reason: 'rate_limited',
        retryAt: new Date(resetAt).toISOString(),
        // GitHub's reset, not the next interval.
        nextDueAt: new Date(resetAt).toISOString(),
      });
      respond = undefined;
      fetcher.mockClear();
      await tick(now + INTERVAL);
      await tick(resetAt - 1);
      expect(
        fetcher.mock.calls.filter(([url]) => url.includes('/issues')),
      ).toEqual([]);
      await tick(resetAt);
      expect(
        fetcher.mock.calls.filter(([url]) => url.includes('/issues')).length,
      ).toBeGreaterThan(0);
      expect(issueStream()).toEqual(
        expect.objectContaining({ lastOutcome: 'ok' }),
      );
      expect(issueStream()).not.toHaveProperty('retryAt');
    });

    test('a secondary limit is rate_limited, with retry-after or by its message alone', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      respond = (url) =>
        url.includes('/issues?')
          ? recorded('secondaryRateLimitRetryAfter')
          : undefined;
      await tick(now);
      expect(issueStream()).toMatchObject({
        reason: 'rate_limited',
        retryAt: new Date(now + 60_000).toISOString(),
      });
      respond = (url) =>
        url.includes('/issues?')
          ? recorded('secondaryRateLimitMessageOnly')
          : undefined;
      await tick(now + INTERVAL);
      const stream = issueStream();
      expect(stream).toMatchObject({ reason: 'rate_limited' });
      expect(stream).not.toHaveProperty('retryAt');
    });

    test('a 403 that is not a rate limit is forbidden, and no item is matched', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      items = [githubIssue(10, iso(now - 1_000)), ...items];
      respond = (url) =>
        url.includes('/issues?') ? recorded('forbidden') : undefined;
      expect(await tick(now)).toEqual([
        expect.objectContaining({ outcome: 'unavailable' }),
      ]);
      expect(issueStream()).toMatchObject({
        lastOutcome: 'unavailable',
        reason: 'forbidden',
        nextDueAt: new Date(now + INTERVAL).toISOString(),
      });
      expect(shared.get().listActionIntents()).toEqual([]);
    });

    test('GitHub’s older abuse-detection wording is a rate limit', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      respond = (url) =>
        url.includes('/issues?') ? recorded('abuseDetection') : undefined;
      await tick(now);
      const stream = issueStream();
      expect(stream).toMatchObject({
        lastOutcome: 'unavailable',
        reason: 'rate_limited',
      });
      expect(stream).not.toHaveProperty('retryAt');
    });

    test('an empty retry-after is no answer: the 403 is forbidden', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      respond = (url) =>
        url.includes('/issues?')
          ? recorded('forbiddenEmptyRetryAfter')
          : undefined;
      await tick(now);
      const stream = issueStream();
      expect(stream).toMatchObject({
        lastOutcome: 'unavailable',
        reason: 'forbidden',
        nextDueAt: new Date(now + INTERVAL).toISOString(),
      });
      expect(stream).not.toHaveProperty('retryAt');
    });

    test('a reset hours away is waited for at most one hour', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      respond = (url) =>
        url.includes('/issues?')
          ? recorded('primaryRateLimit', now + 3 * 60 * 60_000)
          : undefined;
      await tick(now);
      expect(issueStream()).toMatchObject({
        reason: 'rate_limited',
        retryAt: new Date(now + 60 * 60_000).toISOString(),
        nextDueAt: new Date(now + 60 * 60_000).toISOString(),
      });
    });

    test('a 404 for the listing is not_found', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      respond = (url) =>
        url.includes('/issues?') ? recorded('notFound') : undefined;
      expect(await tick(now)).toEqual([
        expect.objectContaining({ outcome: 'unavailable' }),
      ]);
      expect(issueStream()).toMatchObject({
        lastOutcome: 'unavailable',
        reason: 'not_found',
      });
    });

    test('a refusal GitHub later answered past does not stand for the look', async () => {
      await tick(T0);
      const now = T0 + INTERVAL;
      // Issues 10 and 11 are missing from the listing, so each is asked for
      // by number: the first answers 404 (no such issue, and the look goes
      // on), the next fails outright.
      items = [githubIssue(12, iso(now - 1_000)), ...items];
      const singles: string[] = [];
      respond = (url) => {
        if (!/\/issues\/\d+$/.test(url)) return undefined;
        singles.push(url);
        return singles.length === 1
          ? recorded('notFound')
          : new Response('upstream', { status: 502 });
      };
      await tick(now);
      expect(singles.length).toBeGreaterThan(1);
      expect(issueStream()).toMatchObject({
        lastOutcome: 'unavailable',
        reason: 'unavailable',
      });
    });
  });

  test('a binding Station cannot resolve is credential_unresolved, and nothing is sent', async () => {
    credentials.resolveForIntegration.mockRejectedValueOnce(
      new Error('secret store locked'),
    );
    await tick(T0);
    expect(
      fetcher.mock.calls.filter(([url]) => url.includes('/issues')),
    ).toEqual([]);
    expect(shared.get().createdPollState(issueKey)).toMatchObject({
      lastOutcome: 'credential_unresolved',
    });
    expect(
      withNextPollTimes(
        shared.get().listPolls(),
        new AutomationStore(home).read().sources,
      )[0]?.streams?.find(({ stream }) => stream === 'issue'),
    ).toMatchObject({
      lastOutcome: 'unauthorized',
      reason: 'credential_unresolved',
    });
  });

  test('new item triggers are on on a personal Station, listed as graduated, and absent on a hosted one', () => {
    const personal = new FeaturePreviewRegistry(home, {
      info: () => undefined,
    } as never);
    const setting = composeGitHubNewItemsSetting(personal, false);
    const entry = () =>
      personal
        .graduated()
        .filter(({ id }) => id === 'github-automation-new-items')
        .map(({ enabled }) => enabled);
    expect(githubNewItemsEnabled(setting)).toBe(true);
    expect(entry()).toEqual([true]);
    // No switch is offered for it any more.
    expect(
      personal.list().some(({ id }) => id === 'github-automation-new-items'),
    ).toBe(false);
    const hosted = new FeaturePreviewRegistry(home, {
      info: () => undefined,
    } as never);
    expect(composeGitHubNewItemsSetting(hosted, true)).toBeUndefined();
    expect(hosted.graduated()).toEqual([]);
  });

  /**
   * Observations graduated on 2026-12-21. A home whose saved choice was not
   * "on" never polled its sources, so startup pauses each enabled one once;
   * a saved "on" leaves them on. Real `AutomationStore` and
   * `<home>/config/feature-previews.json`.
   */
  describe('the retired observations preview', () => {
    async function sourcesHome(saved?: boolean) {
      const dir = makeTempDir('station-retired-observations-');
      if (saved !== undefined) {
        const olderBuild = new FeaturePreviewRegistry(dir, {
          info: () => undefined,
        } as never);
        olderBuild.bind({
          id: 'github-automation-observations',
          label: 'GitHub automation observations',
          description: 'The observations preview.',
        });
        await olderBuild.setEnabled('github-automation-observations', saved);
      }
      const store = new AutomationStore(dir);
      const create = async (name: string) =>
        (
          await store.createSource({
            kind: 'github-poll',
            name,
            repository: 'kontourai/station',
            credentialSecretBinding: 'github-token',
          })
        ).source.id;
      const watched = await create('Watched');
      await create('Never on');
      await store.setEnabled({
        kind: 'source',
        id: watched,
        expectedFingerprint: automationConfigurationFingerprint(store.read()),
        enabled: true,
      });
      const enabled = () =>
        Object.fromEntries(
          store.read().sources.map(({ name, enabled }) => [name, enabled]),
        );
      return { dir, store, watched, enabled };
    }

    test.each([
      ['saved off', false],
      ['never saved', undefined],
    ] as const)(
      '%s: each enabled source is paused once',
      async (_label, saved) => {
        const { dir, store, watched, enabled } = await sourcesHome(saved);
        await expect(settleRetiredGitHubObservations(dir, store)).resolves.toBe(
          1,
        );
        expect(enabled()).toEqual({ Watched: false, 'Never on': false });
        // Turn on is kept: the next start pauses nothing.
        await store.setEnabled({
          kind: 'source',
          id: watched,
          expectedFingerprint: automationConfigurationFingerprint(store.read()),
          enabled: true,
        });
        await expect(settleRetiredGitHubObservations(dir, store)).resolves.toBe(
          0,
        );
        expect(enabled()).toEqual({ Watched: true, 'Never on': false });
      },
    );

    test('saved on: sources stay on', async () => {
      const { dir, store, enabled } = await sourcesHome(true);
      await expect(settleRetiredGitHubObservations(dir, store)).resolves.toBe(
        0,
      );
      expect(enabled()).toEqual({ Watched: true, 'Never on': false });
    });
  });
});
