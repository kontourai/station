import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import type { AutomationEvent } from '@kontourai/station-contracts/automation';
import { UNKNOWN_CLIENT_ORIGIN } from '@kontourai/station-contracts/client-origin';
import { ManualClock } from '@kontourai/telltale';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createReactiveWatchRoutes } from '../../../routes/orchestration/reactive-watches.js';
import { createInboundWebhookRoutes } from '../../../routes/webhooks/inbound-webhooks.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import type { FeaturePreviewSelector } from '../../feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventStore } from '../../orchestration/event-store.js';
import { ThreadInboxDelivery } from '../../orchestration/thread-inbox.js';
import feedback from '../../pull-requests/__tests__/fixtures/github-feedback-observation.json' with {
  type: 'json',
};
import { GitHubPullRequestProvider } from '../../pull-requests/github-pull-request-provider.js';
import { automationConfigurationFingerprint } from '../automation-intent.js';
import {
  createAutomationLedger,
  SharedAutomationLedger,
} from '../automation-ledger.js';
import { AutomationStore } from '../automation-store.js';
import { GitHubWebhookIntake } from '../github-webhook-intake.js';
import {
  observeGitHubWatch,
  type ReactiveWatchPullRequestObservation,
  ReactiveWatchService,
  type ReactiveWatchWakeDeliveryResult,
  type ReactiveWatchWakePayload,
} from '../reactive-watch-service.js';

/** A boolean setting read live, as `booleanSettingSwitch` reads one. */
function settingSwitch(state: { on: boolean }): FeaturePreviewSelector {
  return {
    select: (branches) => (state.on ? branches.enabled() : branches.disabled()),
  };
}

const NOW = Date.parse('2026-12-25T18:00:00.000Z');
const SHA = 'c'.repeat(40);
const STALE_SHA = 'd'.repeat(40);
const NEXT_SHA = 'e'.repeat(40);

function signGitHub(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function prEvent(
  action: 'synchronize' | 'closed',
  merged: boolean,
  prNumber = 123,
  headSha = SHA,
): AutomationEvent {
  return {
    schemaVersion: 1,
    eventId: `evt-pr-${action}-${prNumber}`,
    sourceId: 'src-1',
    sourceKind: 'github-webhook',
    type:
      action === 'closed'
        ? 'github.pull_request.closed'
        : 'github.pull_request.synchronize',
    semanticKey: `pull_request:99001:${action}:${headSha.slice(0, 8)}`,
    occurredAt: new Date(NOW).toISOString(),
    receivedAt: new Date(NOW).toISOString(),
    fields: {
      repository: 'kontourai/station',
      'pull_request.id': '99001',
      'pull_request.number': String(prNumber),
      'pull_request.html_url': `https://github.com/kontourai/station/pull/${prNumber}`,
      'pull_request.author_association': 'MEMBER',
      'pull_request.created_at': new Date(NOW - 60_000).toISOString(),
      'pull_request.draft': 'false',
      'pull_request.head_sha': headSha,
      'pull_request.cross_repository': 'false',
      'pull_request.merged': merged ? 'true' : 'false',
    },
  };
}

function workflowRunEvent(
  runId: string,
  conclusion: string,
  options: {
    workflowPath?: string;
    headSha?: string | undefined;
    includeSha?: boolean;
  } = {},
): AutomationEvent {
  const fields: Record<string, string> = {
    repository: 'kontourai/station',
    'workflow.path': options.workflowPath ?? '.github/workflows/ci.yml',
    'run.id': runId,
    'run.run_attempt': '1',
    'run.event': 'pull_request',
    'run.conclusion': conclusion,
    'run.head_branch': 'feat/test',
    'run.html_url': `https://github.com/kontourai/station/actions/runs/${runId}`,
  };
  if (options.includeSha !== false) {
    fields['run.head_sha'] = options.headSha ?? SHA;
  }
  return {
    schemaVersion: 1,
    eventId: `evt-run-${runId}`,
    sourceId: 'src-1',
    sourceKind: 'github-webhook',
    type: 'github.workflow_run.completed',
    semanticKey: `workflow_run:${runId}:1:completed`,
    occurredAt: new Date(NOW).toISOString(),
    receivedAt: new Date(NOW).toISOString(),
    fields,
  };
}

describe('ReactiveWatchService + routes (watch_pull_request & watch_workflow_run)', () => {
  const makeHome = trackTempDirs();
  const services: ReactiveWatchService[] = [];
  const makeService = (
    options: Partial<
      ConstructorParameters<typeof ReactiveWatchService>[0]
    > = {},
  ) => {
    const svc = new ReactiveWatchService({
      dbPath: ':memory:',
      now: () => NOW,
      ...options,
    });
    services.push(svc);
    return svc;
  };

  afterEach(() => {
    while (services.length) services.pop()!.close();
  });

  test('watch_pull_request registers idempotently, wakes on intermediate & terminal events, and auto-cleans up on merge', async () => {
    const wakes: ReactiveWatchWakePayload[] = [];
    const svc = makeService({
      onWake: (payload) => {
        wakes.push(payload);
      },
    });

    const first = svc.registerPullRequestWatch({
      sessionId: 'sess-1',
      conversationId: 'conv-1',
      ownerUserId: 'human:local',
      repository: 'kontourai/station',
      pullRequestNumber: 123,
      until: 'merged',
      headSha: SHA,
    });
    expect(first.status).toBe('armed');

    // Re-registering identical watch returns already-armed without duplicating
    const dup = svc.registerPullRequestWatch({
      sessionId: 'sess-1',
      conversationId: 'conv-1',
      ownerUserId: 'human:local',
      repository: 'KontourAI/Station',
      pullRequestNumber: 123,
      until: 'merged',
      headSha: SHA,
    });
    expect(dup.status).toBe('already-armed');

    // Unrelated PR does not wake
    await svc.handleEvent(prEvent('closed', true, 999));
    expect(wakes).toHaveLength(0);

    // Matching workflow_run on headSha wakes but keeps watch armed (until=merged)
    await svc.handleEvent(workflowRunEvent('5001', 'failure'));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.terminal).toBe(false);
    expect(svc.listWatches('conv-1')[0]!.state).toBe('armed');

    // PR merged event wakes AND transitions watch to terminal (auto-cleanup!)
    await svc.handleEvent(prEvent('closed', true, 123));
    expect(wakes).toHaveLength(2);
    expect(wakes[1]!.terminal).toBe(true);
    expect(wakes[1]!.terminalReason).toBe('merged');
    expect(svc.listWatches('conv-1')[0]!.state).toBe('terminal');

    // Subsequent events never re-wake a terminal watch
    await svc.handleEvent(prEvent('synchronize', false, 123));
    expect(wakes).toHaveLength(2);
  });

  test('until=checks uses authoritative required check set for exact PR head: rejects first workflow, pending, unrelated workflow, stale SHA, missing SHA, truncated; settles on required pass or failure', async () => {
    const wakes: ReactiveWatchWakePayload[] = [];
    let currentObservation: ReactiveWatchPullRequestObservation | undefined = {
      state: 'OPEN',
      headSha: SHA,
      checksTruncated: false,
      checks: [
        {
          name: 'CI / build',
          completed: true,
          conclusion: 'SUCCESS',
          required: true,
          actionsRunId: '7001',
        },
        {
          name: 'CI / test',
          completed: false,
          conclusion: null,
          required: true,
          actionsRunId: '7002',
        },
        {
          name: 'Docs / preview',
          completed: true,
          conclusion: 'FAILURE',
          required: false,
          actionsRunId: '7003',
        },
      ],
    };
    const svc = makeService({
      observePullRequest: async () => currentObservation,
      onWake: (payload) => {
        wakes.push(payload);
      },
    });

    // Register WITHOUT pinning headSha (resolves exact authoritative PR head!)
    const reg = svc.registerPullRequestWatch({
      sessionId: 'sess-checks',
      conversationId: 'conv-checks',
      ownerUserId: 'human:local',
      repository: 'kontourai/station',
      pullRequestNumber: 42,
      until: 'checks',
    });
    expect(reg.status).toBe('armed');

    // 1. Missing SHA on event -> ignored
    await svc.handleEvent(
      workflowRunEvent('7000', 'success', { includeSha: false }),
    );
    expect(wakes).toHaveLength(0);
    expect(svc.listWatches('conv-checks')[0]!.state).toBe('armed');

    // 2. Stale SHA on event (differs from authoritative PR head) -> ignored
    await svc.handleEvent(
      workflowRunEvent('70001', 'success', { headSha: STALE_SHA }),
    );
    expect(wakes).toHaveLength(0);
    expect(svc.listWatches('conv-checks')[0]!.state).toBe('armed');

    // 3. First required workflow finished, second required check still pending -> NOT settled!
    await svc.handleEvent(
      workflowRunEvent('7001', 'success', { headSha: SHA }),
    );
    expect(wakes).toHaveLength(0);
    expect(svc.listWatches('conv-checks')[0]!.state).toBe('armed');

    // 4. Unrelated non-required workflow failing while required check pending -> NOT settled!
    await svc.handleEvent(
      workflowRunEvent('7003', 'failure', {
        workflowPath: '.github/workflows/docs.yml',
        headSha: SHA,
      }),
    );
    expect(wakes).toHaveLength(0);
    expect(svc.listWatches('conv-checks')[0]!.state).toBe('armed');

    // 5. Truncated check rollup where no required check failed -> fail closed, NOT settled!
    currentObservation = {
      state: 'OPEN',
      headSha: SHA,
      checksTruncated: true,
      checks: [
        {
          name: 'CI / build',
          completed: true,
          conclusion: 'SUCCESS',
          required: true,
        },
      ],
    };
    await svc.handleEvent(
      workflowRunEvent('7004', 'success', { headSha: SHA }),
    );
    expect(wakes).toHaveLength(0);

    // 6. Observer unavailable -> fail closed, NOT settled!
    currentObservation = undefined;
    await svc.handleEvent(
      workflowRunEvent('7005', 'success', { headSha: SHA }),
    );
    expect(wakes).toHaveLength(0);

    // 7. Required check fails on exact PR head -> settles with checks_failed!
    currentObservation = {
      state: 'OPEN',
      headSha: SHA,
      checksTruncated: false,
      checks: [
        {
          name: 'CI / build',
          completed: true,
          conclusion: 'SUCCESS',
          required: true,
        },
        {
          name: 'CI / test',
          completed: true,
          conclusion: 'FAILURE',
          required: true,
        },
      ],
    };
    await svc.handleEvent(
      workflowRunEvent('7002', 'failure', { headSha: SHA }),
    );
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.terminal).toBe(true);
    expect(wakes[0]!.terminalReason).toBe('checks_failed');
    expect(wakes[0]!.message).toContain('CI / test (FAILURE)');
    expect(svc.listWatches('conv-checks')[0]!.state).toBe('terminal');

    // 8. Separate watch pinned to SHA when PR head moved to NEXT_SHA -> stale pinned SHA never settles!
    currentObservation = {
      state: 'OPEN',
      headSha: NEXT_SHA,
      checksTruncated: false,
      checks: [
        {
          name: 'CI / build',
          completed: true,
          conclusion: 'SUCCESS',
          required: true,
        },
      ],
    };
    const pinned = svc.registerPullRequestWatch({
      sessionId: 'sess-pinned',
      conversationId: 'conv-pinned',
      ownerUserId: 'human:local',
      repository: 'kontourai/station',
      pullRequestNumber: 42,
      until: 'checks',
      headSha: SHA,
    });
    expect(pinned.status).toBe('armed');
    await svc.handleEvent(
      workflowRunEvent('7006', 'success', { headSha: SHA }),
    );
    expect(wakes).toHaveLength(1);
    expect(svc.listWatches('conv-pinned')[0]!.state).toBe('armed');

    // 9. Watch for NEXT_SHA settles with checks_passed when all required checks pass!
    const nextWatch = svc.registerPullRequestWatch({
      sessionId: 'sess-pass',
      conversationId: 'conv-pass',
      ownerUserId: 'human:local',
      repository: 'kontourai/station',
      pullRequestNumber: 42,
      until: 'checks',
      headSha: NEXT_SHA,
    });
    expect(nextWatch.status).toBe('armed');
    await svc.handleEvent(
      workflowRunEvent('7007', 'success', { headSha: NEXT_SHA }),
    );
    expect(wakes).toHaveLength(2);
    expect(wakes[1]!.terminal).toBe(true);
    expect(wakes[1]!.terminalReason).toBe('checks_passed');
    expect(svc.listWatches('conv-pass')[0]!.state).toBe('terminal');
  });

  test('durable & idempotent wake delivery: never marks terminal before inbox accepts, retries after capacity and restart', async () => {
    const home = makeHome('station-rw-durable-');
    const dbPath = join(home, 'reactive-watches.sqlite');
    let nextResult: ReactiveWatchWakeDeliveryResult = {
      status: 'retry',
      reason: 'inbox_capacity',
    };
    const attemptedKeys: string[] = [];

    const svc1 = new ReactiveWatchService({
      dbPath,
      now: () => NOW,
      deliverWake: (payload) => {
        attemptedKeys.push(payload.deliveryKey);
        return nextResult;
      },
    });
    const reg = svc1.registerWorkflowRunWatch({
      sessionId: 'sess-dur',
      conversationId: 'conv-dur',
      ownerUserId: 'human:local',
      repository: 'kontourai/station',
      workflowPath: '.github/workflows/ci.yml',
      conclusions: ['failure'],
    });
    expect(reg.status).toBe('armed');

    // Inbox is at capacity -> watch MUST stay armed and wake MUST stay pending!
    const firstDelivery = await svc1.handleEvent(
      workflowRunEvent('8001', 'failure'),
    );
    expect(firstDelivery).toHaveLength(0);
    expect(svc1.listWatches('conv-dur')[0]!.state).toBe('armed');
    expect(svc1.listPendingWakes('conv-dur')).toHaveLength(1);
    expect(svc1.listPendingWakes('conv-dur')[0]!.lastError).toBe(
      'inbox_capacity',
    );
    const persistedKey = svc1.listPendingWakes('conv-dur')[0]!.deliveryKey;

    // Simulate process restart before capacity frees up
    svc1.close();
    nextResult = { status: 'accepted' };
    const svc2 = new ReactiveWatchService({
      dbPath,
      now: () => NOW + 5_000,
      deliverWake: (payload) => {
        attemptedKeys.push(payload.deliveryKey);
        return nextResult;
      },
    });
    services.push(svc2);

    // Watch is STILL armed on restart and pending wake survived restart!
    expect(svc2.listWatches('conv-dur')[0]!.state).toBe('armed');
    expect(svc2.listPendingWakes('conv-dur')).toHaveLength(1);

    // Flush after restart -> retries the exact same deliveryKey and marks terminal!
    const flushed = await svc2.flushPendingWakes();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.deliveryKey).toBe(persistedKey);
    expect(flushed[0]!.terminal).toBe(true);
    expect(svc2.listWatches('conv-dur')[0]!.state).toBe('terminal');
    expect(svc2.listPendingWakes('conv-dur')).toHaveLength(0);
    expect(attemptedKeys).toEqual([persistedKey, persistedKey]);

    // Re-flushing or re-receiving the same event is idempotent (no duplicate wake)
    expect(await svc2.flushPendingWakes()).toHaveLength(0);
    expect(
      await svc2.handleEvent(workflowRunEvent('8001', 'failure')),
    ).toHaveLength(0);
    expect(attemptedKeys).toHaveLength(2);
  });

  test('watch_workflow_run wakes on matching workflow completion and auto-cleans up', async () => {
    const wakes: ReactiveWatchWakePayload[] = [];
    const svc = makeService({
      onWake: (payload) => {
        wakes.push(payload);
      },
    });

    const reg = svc.registerWorkflowRunWatch({
      sessionId: 'sess-2',
      conversationId: 'conv-2',
      ownerUserId: 'human:local',
      repository: 'kontourai/station',
      workflowPath: '.github/workflows/ci.yml',
      conclusions: ['failure', 'success'],
    });
    expect(reg.status).toBe('armed');

    // Different workflow path does not match
    await svc.handleEvent(
      workflowRunEvent('6001', 'failure', {
        workflowPath: '.github/workflows/docs.yml',
      }),
    );
    expect(wakes).toHaveLength(0);

    // Matching workflow completion wakes and auto-cleans up (oneShot defaults to true)
    await svc.handleEvent(workflowRunEvent('6002', 'success'));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.terminal).toBe(true);
    expect(wakes[0]!.terminalReason).toBe('workflow_run_success');
    expect(svc.listWatches('conv-2')[0]!.state).toBe('terminal');
  });

  test('REST routes enforce internal-only, verified caller, the githubAutomationTasks setting, and bind watch to caller conversation', async () => {
    const tasks = { on: false };
    const observations = { on: true };
    const preview = settingSwitch(tasks);
    const svc = makeService({ preview });
    const routes = createReactiveWatchRoutes({
      isInternalRequest: (req) => req.headers.get('x-internal') === '1',
      scope: undefined,
      watches: svc,
      preview,
      observations: settingSwitch(observations),
    });

    // External caller -> 404
    const ext = await routes.request('/station-control/watch-pull-request', {
      method: 'POST',
      body: JSON.stringify({
        repository: 'kontourai/station',
        pullRequestNumber: 10,
      }),
    });
    expect(ext.status).toBe(404);

    // Internal without verified caller authority -> 403
    const noCaller = await routes.request(
      '/station-control/watch-workflow-run',
      {
        method: 'POST',
        headers: { 'x-internal': '1' },
        body: JSON.stringify({ repository: 'kontourai/station' }),
      },
    );
    expect(noCaller.status).toBe(403);

    const makeVerifiedRequest = () => {
      const req = new Request(
        'http://station.test/station-control/watch-pull-request',
        {
          method: 'POST',
          headers: { 'x-internal': '1', 'content-type': 'application/json' },
          body: JSON.stringify({
            repository: 'kontourai/station',
            pullRequestNumber: 55,
            until: 'checks',
          }),
        },
      );
      bindStationControlRequestAuthority(req, {
        kind: 'caller',
        boundOperator: true,
        caller: {
          sessionId: 'sess-verified',
          conversationId: 'conv-verified',
          assurance: 'bound',
          principal: {
            id: LOCAL_OPERATOR_PRINCIPAL_ID,
            source: 'session-owner',
            elevationEligible: true,
          },
        },
      });
      return req;
    };

    // Setting OFF -> typed 404 setting_disabled refusal, zero watches registered!
    const disabled = await routes.request(makeVerifiedRequest());
    expect(disabled.status).toBe(404);
    const disabledBody = (await disabled.json()) as {
      success: boolean;
      code: string;
      setting: string;
      settingsPath: string;
    };
    expect(disabledBody.success).toBe(false);
    expect(disabledBody.code).toBe('setting_disabled');
    expect(disabledBody.setting).toBe('githubAutomationTasks');
    expect(disabledBody.settingsPath).toBe(
      '/settings?view=agent-runs&highlight=github-automation-tasks',
    );
    expect(svc.listWatches('conv-verified')).toHaveLength(0);

    // Tasks on but observations off: no signed delivery could ever wake the
    // watch, so it is refused with the observations sentence, and none is set.
    tasks.on = true;
    observations.on = false;
    const unwakeable = await routes.request(makeVerifiedRequest());
    expect(unwakeable.status).toBe(404);
    expect(await unwakeable.json()).toMatchObject({
      code: 'setting_disabled',
      setting: 'githubAutomationObservations',
    });
    expect(svc.listWatches('conv-verified')).toHaveLength(0);
    observations.on = true;

    // Both settings ON -> succeeds and binds strictly to caller's own conversationId
    const ok = await routes.request(makeVerifiedRequest());
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      success: boolean;
      data: { status: string; watch: { conversationId: string } };
    };
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('armed');
    expect(body.data.watch.conversationId).toBe('conv-verified');

    // Station asks GitHub with its owner's sign-in: a chat that acts for
    // somebody else registers nothing, nor does the owner's own turn when it
    // was sent from a device with limited access. Each reads why.
    const asked = (
      sessionId: string,
      principal: { id: string; elevationEligible: boolean; narrowed?: true },
    ) => {
      const req = new Request(
        'http://station.test/station-control/watch-workflow-run',
        {
          method: 'POST',
          headers: { 'x-internal': '1', 'content-type': 'application/json' },
          body: JSON.stringify({ repository: 'kontourai/station' }),
        },
      );
      bindStationControlRequestAuthority(req, {
        kind: 'caller',
        boundOperator: false,
        caller: {
          sessionId,
          conversationId: sessionId,
          assurance: 'bound',
          principal: { source: 'session-owner', ...principal },
        },
      });
      // The chat is the caller's own and in reach, so nothing but the owner
      // check stands in the way.
      return createReactiveWatchRoutes({
        isInternalRequest: () => true,
        scope: {
          target: () => ({
            ownerId: principal.id,
            scope: { kind: 'global' },
            host: false,
            remote: false,
            ownerHoldsAction: true,
          }),
          conversationExists: () => true,
          ownProjectSlug: () => undefined,
        },
        watches: svc,
        preview,
      }).request(req);
    };
    for (const [sessionId, principal, says] of [
      [
        'conv-member',
        { id: 'human:deployment:mira', elevationEligible: true },
        /acting for the Station operator/,
      ],
      [
        'conv-narrowed',
        {
          id: LOCAL_OPERATOR_PRINCIPAL_ID,
          elevationEligible: false,
          narrowed: true,
        },
        /device paired with limited access/,
      ],
    ] as const) {
      const refused = await asked(sessionId, principal);
      expect(refused.status).toBe(403);
      expect(await refused.text()).toMatch(says);
      expect(svc.listWatches(sessionId)).toEqual([]);
    }

    // Turning the setting OFF again blocks handleEvent and placementRefusal
    tasks.on = false;
    expect(
      svc.placementRefusal({
        conversationId: 'conv-verified',
        clientTurnId: 'reactive-watch:rw_1:evt_1',
      })?.reasonCode,
    ).toBe('setting_disabled');
  });

  test('isolated end-to-end: signed GitHub webhook -> ReactiveWatchService -> real ThreadInboxDelivery with capacity + restart recovery + counterexamples', async () => {
    const home = makeHome('station-rw-e2e-');
    const obsPreview = settingSwitch({ on: true });
    const actionsPreview = settingSwitch({ on: true });

    const store = new AutomationStore(home);
    const createdSource = await store.createSource({
      kind: 'github-webhook',
      name: 'Station PR Hooks',
      repository: 'kontourai/station',
    });
    const sourceId = createdSource.source.id;
    const secret = createdSource.secret!;
    await store.setEnabled({
      kind: 'source',
      id: sourceId,
      expectedFingerprint: automationConfigurationFingerprint(store.read()),
      enabled: true,
    });

    const dbPath = join(home, 'automation', 'reactive-watches.sqlite');
    const eventStoreDbPath = join(home, 'events.sqlite');
    const convId = 'conv-e2e-watch';

    let pending = true;
    const calls: string[][] = [];
    const github = new GitHubPullRequestProvider(
      async (args) => {
        calls.push(args);
        const response = JSON.parse(JSON.stringify(feedback));
        const pr = response.data.repository.pullRequest;
        pr.number = 7082;
        pr.url = 'https://github.com/kontourai/station/pull/7082';
        const commit = pr.commits.nodes[0].commit;
        commit.oid = pr.headRefOid = SHA;
        const contexts = commit.statusCheckRollup.contexts;
        const base = contexts.nodes[0];
        contexts.nodes = ['build', 'test'].map((name) => {
          const waiting = name === 'test' && pending;
          return {
            ...base,
            name,
            isRequired: true,
            status: waiting ? 'IN_PROGRESS' : 'COMPLETED',
            conclusion: waiting ? null : 'SUCCESS',
          };
        });
        contexts.totalCount = 2;
        return { stdout: JSON.stringify(response) };
      },
      undefined,
      { readCacheTtlMs: 0 },
    );

    const buildStack = () => {
      const eventStore = new EventStore(eventStoreDbPath);
      const ledger = new SharedAutomationLedger(
        () => createAutomationLedger({ directory: join(home, 'automation') }),
        () => true,
      );
      let reactiveWatches: ReactiveWatchService;
      const inbox = new ThreadInboxDelivery({
        store: eventStore.threadInboxStore(),
        subscribe: () => () => {},
        currentSessionId: (id) => id,
        conversationOf: (id) => id,
        coordinatorBusy: () => true, // Keep entries queued without invoking a real LLM
        foldEvents: () => [],
        headSequence: () => 0,
        hasPossibleEffect: () => ({ kind: 'available', active: false }),
        mayContinue: () => true,
        inspectDelivery: () => ({ outcome: 'not-received' }),
        placementRefusal: (input) => reactiveWatches.placementRefusal(input),
        start: async () => ({ outcome: 'indeterminate' }),
        logger: { warn: () => undefined },
      });
      reactiveWatches = new ReactiveWatchService({
        dbPath,
        preview: actionsPreview,
        observePullRequest: (input) => observeGitHubWatch([github], input),
        now: () => NOW,
        deliverWake: (payload) => {
          const result = inbox.submit({
            conversationId: payload.watch.conversationId,
            clientTurnId: payload.deliveryKey,
            payload: {
              message: payload.message,
              actor: {
                userId: LOCAL_OPERATOR_PRINCIPAL_ID,
              },
              clientOrigin: {
                ...UNKNOWN_CLIENT_ORIGIN,
                actor: { kind: 'internal' },
              },
            },
          });
          if (result.outcome === 'queued') return { status: 'accepted' };
          if (result.outcome === 'capacity') {
            return { status: 'retry', reason: 'inbox_capacity' };
          }
          return { status: 'rejected', reason: `inbox_${result.outcome}` };
        },
      });
      const clock = new ManualClock(NOW);
      const intake = new GitHubWebhookIntake({
        store,
        ledger,
        logger: { warn: () => undefined },
        preview: obsPreview,
        clock,
        onEvent: async (event) => {
          await reactiveWatches.handleEvent(event);
        },
      });
      const app = createInboundWebhookRoutes({
        homeDir: home,
        startTurn: async () => {
          throw new Error('inbound /inbound must not be called');
        },
        logger: { warn: () => undefined },
        githubWebhookIntake: intake,
      });
      return {
        eventStore,
        ledger,
        inbox,
        reactiveWatches,
        intake,
        app,
        close: () => {
          inbox.stop();
          intake.close();
          reactiveWatches.close();
          ledger.close();
          eventStore.close();
        },
      };
    };

    const sendSignedWorkflowRun = async (
      app: ReturnType<typeof createInboundWebhookRoutes>,
      runId: number,
      conclusion: string,
      headSha: string,
      deliveryId: string,
    ) => {
      const body = JSON.stringify({
        action: 'completed',
        repository: { id: 101, full_name: 'kontourai/station' },
        workflow_run: {
          id: runId,
          run_attempt: 1,
          status: 'completed',
          conclusion,
          path: '.github/workflows/ci.yml',
          event: 'pull_request',
          head_sha: headSha,
          head_branch: 'feat/test',
          html_url: `https://github.com/kontourai/station/actions/runs/${runId}`,
          updated_at: '2026-12-25T17:58:00.000Z',
          repository: { id: 101, full_name: 'kontourai/station' },
          head_repository: { id: 101, full_name: 'kontourai/station' },
        },
      });
      return app.request(`/github/${sourceId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'workflow_run',
          'x-github-delivery': deliveryId,
          'x-hub-signature-256': signGitHub(secret, body),
        },
        body,
      });
    };

    const boot1 = buildStack();
    const reg = boot1.reactiveWatches.registerPullRequestWatch({
      sessionId: convId,
      conversationId: convId,
      ownerUserId: LOCAL_OPERATOR_PRINCIPAL_ID,
      repository: 'kontourai/station',
      pullRequestNumber: 7082,
      until: 'checks',
      headSha: SHA,
    });
    expect(reg.status).toBe('armed');

    // Exercise the actual Monument queue limit before submitting the wake.
    const fill = (index: number) =>
      boot1.inbox.submit({
        conversationId: convId,
        clientTurnId: `filler-turn-${index}`,
        payload: {
          message: 'existing queued turn',
          actor: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
        },
      });
    const limit = 50;
    for (let i = 0; i < limit; i++) expect(fill(i).outcome).toBe('queued');
    expect(fill(limit)).toEqual({ outcome: 'capacity', limit });

    // Counterexample A: first workflow passes while second required check is pending -> NO wake
    const r1 = await sendSignedWorkflowRun(
      boot1.app,
      9101,
      'success',
      SHA,
      '11111111-1111-4111-8111-111111111101',
    );
    expect(r1.status).toBe(202);
    expect(boot1.reactiveWatches.listPendingWakes(convId)).toHaveLength(0);
    expect(boot1.reactiveWatches.listWatches(convId)[0]!.state).toBe('armed');

    // Counterexample B: stale SHA webhook -> NO wake
    const r2 = await sendSignedWorkflowRun(
      boot1.app,
      9102,
      'failure',
      STALE_SHA,
      '11111111-1111-4111-8111-111111111102',
    );
    expect(r2.status).toBe(202);
    expect(boot1.reactiveWatches.listPendingWakes(convId)).toHaveLength(0);

    // Now ALL required checks pass on exact PR head, but real inbox is at capacity!
    expect(calls[0]).toEqual(
      expect.arrayContaining([
        'owner=kontourai',
        'name=station',
        'number=7082',
      ]),
    );
    pending = false;
    const r3 = await sendSignedWorkflowRun(
      boot1.app,
      9103,
      'success',
      SHA,
      '11111111-1111-4111-8111-111111111103',
    );
    expect(r3.status).toBe(202);
    // Watch MUST NOT be terminal yet; pending wake is durably persisted!
    expect(boot1.reactiveWatches.listWatches(convId)[0]!.state).toBe('armed');
    expect(boot1.reactiveWatches.listPendingWakes(convId)).toHaveLength(1);
    expect(boot1.inbox.list(convId)).toHaveLength(limit);

    // Simulate FULL RESTART of Station (close SQLite stores and reopen with capacity freed)
    boot1.close();
    const boot2 = buildStack();
    try {
      expect(boot2.reactiveWatches.listWatches(convId)[0]!.state).toBe('armed');
      expect(boot2.reactiveWatches.listPendingWakes(convId)).toHaveLength(1);

      expect(
        boot2.inbox.cancel(convId, 'filler-turn-0', LOCAL_OPERATOR_PRINCIPAL_ID)
          .kind,
      ).toBe('cancelled');
      const flushed = await boot2.reactiveWatches.flushPendingWakes();
      expect(flushed).toHaveLength(1);
      expect(flushed[0]!.terminalReason).toBe('checks_passed');
      expect(boot2.reactiveWatches.listWatches(convId)[0]!.state).toBe(
        'terminal',
      );
      expect(boot2.reactiveWatches.listPendingWakes(convId)).toHaveLength(0);

      // Verify the wake landed in the REAL ThreadInboxDelivery with the exact deliveryKey!
      const inboxEntries = boot2.inbox.list(convId);
      expect(
        inboxEntries.filter((entry) => entry.state === 'queued'),
      ).toHaveLength(limit);
      const wakeEntry = inboxEntries.find((entry) =>
        entry.clientTurnId?.startsWith('reactive-watch:'),
      );
      expect(wakeEntry).toBeDefined();
      expect(wakeEntry!.clientTurnId).toBe(flushed[0]!.deliveryKey);
      expect(wakeEntry!.message).toContain(
        'All authoritative required checks passed',
      );
    } finally {
      boot2.close();
    }
  });
});
