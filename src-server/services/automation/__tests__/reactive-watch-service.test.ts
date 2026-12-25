import type { AutomationEvent } from '@kontourai/station-contracts/automation';
import { afterEach, describe, expect, test } from 'vitest';
import { createReactiveWatchRoutes } from '../../../routes/orchestration/reactive-watches.js';
import { bindStationControlRequestAuthority } from '../../../security/station-control-request-authority.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import {
  ReactiveWatchService,
  type ReactiveWatchWakePayload,
} from '../reactive-watch-service.js';

const NOW = Date.parse('2026-12-25T18:00:00.000Z');
const SHA = 'c'.repeat(40);

function prEvent(
  action: 'synchronize' | 'closed',
  merged: boolean,
  prNumber = 123,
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
    semanticKey: `pull_request:99001:${action}`,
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
      'pull_request.head_sha': SHA,
      'pull_request.cross_repository': 'false',
      'pull_request.merged': merged ? 'true' : 'false',
    },
  };
}

function workflowRunEvent(
  runId: string,
  conclusion: string,
  workflowPath = '.github/workflows/ci.yml',
): AutomationEvent {
  return {
    schemaVersion: 1,
    eventId: `evt-run-${runId}`,
    sourceId: 'src-1',
    sourceKind: 'github-webhook',
    type: 'github.workflow_run.completed',
    semanticKey: `workflow_run:${runId}:1:completed`,
    occurredAt: new Date(NOW).toISOString(),
    receivedAt: new Date(NOW).toISOString(),
    fields: {
      repository: 'kontourai/station',
      'workflow.path': workflowPath,
      'run.id': runId,
      'run.run_attempt': '1',
      'run.event': 'pull_request',
      'run.conclusion': conclusion,
      'run.head_branch': 'feat/test',
      'run.head_sha': SHA,
      'run.html_url': `https://github.com/kontourai/station/actions/runs/${runId}`,
    },
  };
}

describe('ReactiveWatchService + routes (watch_pull_request & watch_workflow_run)', () => {
  const services: ReactiveWatchService[] = [];
  const makeService = (onWake?: (p: ReactiveWatchWakePayload) => void) => {
    const svc = new ReactiveWatchService({
      dbPath: ':memory:',
      onWake,
      now: () => NOW,
    });
    services.push(svc);
    return svc;
  };

  afterEach(() => {
    while (services.length) services.pop()!.close();
  });

  test('watch_pull_request registers idempotently, wakes on intermediate & terminal events, and auto-cleans up on merge', async () => {
    const wakes: ReactiveWatchWakePayload[] = [];
    const svc = makeService((payload) => {
      wakes.push(payload);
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

  test('watch_workflow_run wakes on matching workflow completion and auto-cleans up', async () => {
    const wakes: ReactiveWatchWakePayload[] = [];
    const svc = makeService((payload) => {
      wakes.push(payload);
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
      workflowRunEvent('6001', 'failure', '.github/workflows/docs.yml'),
    );
    expect(wakes).toHaveLength(0);

    // Matching workflow completion wakes and auto-cleans up (oneShot defaults to true)
    await svc.handleEvent(workflowRunEvent('6002', 'success'));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.terminal).toBe(true);
    expect(wakes[0]!.terminalReason).toBe('workflow_run_success');
    expect(svc.listWatches('conv-2')[0]!.state).toBe('terminal');
  });

  test('REST routes enforce internal-only, verified caller, and bind watch to caller conversation', async () => {
    const svc = makeService();
    const routes = createReactiveWatchRoutes({
      isInternalRequest: (req) => req.headers.get('x-internal') === '1',
      scope: undefined,
      watches: svc,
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

    // Verified caller succeeds and binds strictly to its own conversationId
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
    const ok = await routes.request(req);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      success: boolean;
      data: { status: string; watch: { conversationId: string } };
    };
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('armed');
    expect(body.data.watch.conversationId).toBe('conv-verified');
  });
});
