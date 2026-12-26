import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { ManualClock } from '@kontourai/telltale';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createInboundWebhookRoutes } from '../../../routes/webhooks/inbound-webhooks.js';
import type { FeaturePreviewSelector } from '../../feature-previews/feature-preview-registry.js';
import {
  createAutomationLedger,
  SharedAutomationLedger,
} from '../automation-ledger.js';
import { planSourceProposal } from '../automation-proposals.js';
import { AutomationStore } from '../automation-store.js';
import { GitHubWebhookIntake } from '../github-webhook-intake.js';
import { normalizeGitHubWorkflowRun } from '../github-workflow-run.js';

const NOW = Date.parse('2026-12-25T18:00:00.000Z');
const SHA = 'a'.repeat(40);

function signGitHub(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function workflowRunPayload(overrides: Record<string, unknown> = {}) {
  return {
    action: 'completed',
    repository: { id: 101, full_name: 'kontourai/station' },
    workflow_run: {
      id: 9001,
      run_attempt: 2,
      status: 'completed',
      conclusion: 'failure',
      path: '.github/workflows/ci.yml',
      event: 'push',
      head_sha: SHA,
      head_branch: 'main',
      html_url: 'https://github.com/kontourai/station/actions/runs/9001',
      updated_at: '2026-12-25T17:55:00.000Z',
      repository: { id: 101, full_name: 'kontourai/station' },
      head_repository: { id: 101, full_name: 'kontourai/station' },
      ...overrides,
    },
  };
}

function pullRequestPayload(
  action: 'opened' | 'closed' = 'opened',
  merged = false,
) {
  return {
    action,
    repository: { id: 101, full_name: 'kontourai/station' },
    pull_request: {
      id: 777001,
      number: 42,
      html_url: 'https://github.com/kontourai/station/pull/42',
      author_association: 'MEMBER',
      created_at: '2026-12-25T17:50:00.000Z',
      updated_at: '2026-12-25T17:55:00.000Z',
      draft: false,
      merged,
      base: {
        ref: 'main',
        repo: { id: 101, full_name: 'kontourai/station' },
      },
      head: {
        sha: SHA,
        repo: { id: 101, full_name: 'kontourai/station' },
      },
    },
  };
}

function checkSuitePayload() {
  return {
    action: 'completed',
    repository: { id: 101, full_name: 'kontourai/station' },
    check_suite: {
      id: 55501,
      status: 'completed',
      conclusion: 'failure',
      head_sha: SHA,
      head_branch: 'main',
      updated_at: '2026-12-25T17:58:00.000Z',
      app: { id: 15368, slug: 'github-actions' },
    },
  };
}

describe('GitHubWebhookIntake (Telltale 0.1.4)', () => {
  const makeHome = trackTempDirs();

  test('verifies signed workflow_run & pull_request webhooks with exact dedupKey parity to github-poll and rejects bad signature & replays', async () => {
    const home = makeHome('station-gh-webhook-');
    const store = new AutomationStore(home);
    const created = await store.createSource({
      kind: 'github-webhook',
      name: 'Station CI Webhooks',
      repository: 'kontourai/station',
      grants: [
        {
          projectId: 'proj-1',
          agentId: 'guardian',
          actions: ['dispatch-task', 'post-to-thread'],
        },
      ],
    });
    expect(created.secret).toBeDefined();
    const secret = created.secret!;
    const sourceId = created.source.id;

    // Enable the source
    const fp1 = (
      await import('../automation-intent.js')
    ).automationConfigurationFingerprint(store.read());
    await store.setEnabled({
      kind: 'source',
      id: sourceId,
      expectedFingerprint: fp1,
      enabled: true,
    });

    // Add a live rule matching failed CI workflow runs
    const rule = await store.createRule({
      name: 'CI failure alert',
      sourceId,
      match: {
        type: 'github.workflow_run.completed',
        where: {
          'workflow.path': '.github/workflows/ci.yml',
          'run.conclusion': 'failure',
        },
      },
      episode: {
        keyFields: ['repository', 'workflow.path'],
        closeOn: {
          type: 'github.workflow_run.completed',
          where: {
            'workflow.path': '.github/workflows/ci.yml',
            'run.conclusion': 'success',
          },
        },
        maxAttempts: 2,
      },
      action: {
        kind: 'post-to-thread',
        projectId: 'proj-1',
        agentId: 'guardian',
        threadId: 'thread-guardian',
        instructions: 'Triage CI failure.',
        budget: { maxTurns: 4, maxTokens: 100_000, maxWallRuntimeMs: 60_000 },
      },
      rateLimit: { maxStartsPerHour: 6 },
    });
    const fp2 = (
      await import('../automation-intent.js')
    ).automationConfigurationFingerprint(store.read());
    await store.setEnabled({
      kind: 'rule',
      id: rule.id,
      expectedFingerprint: fp2,
      mode: 'live',
    });

    const ledger = new SharedAutomationLedger(
      () => createAutomationLedger({ directory: join(home, 'automation') }),
      () => true,
    );
    const receivedEvents: string[] = [];
    const clock = new ManualClock(NOW);
    const intake = new GitHubWebhookIntake({
      store,
      ledger,
      logger: { warn: () => undefined },
      clock,
      onEvent: (event) => {
        receivedEvents.push(`${event.type}:${event.semanticKey}`);
      },
    });

    const app = createInboundWebhookRoutes({
      homeDir: home,
      startTurn: async () => ({
        conversationId: 'c1',
        providerTurnId: 't1',
      }),
      logger: { warn: () => undefined },
      githubWebhookIntake: intake,
    });

    const body = JSON.stringify(workflowRunPayload());
    const validRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'workflow_run',
        'x-github-delivery': '11111111-1111-4111-8111-111111111111',
        'x-hub-signature-256': signGitHub(secret, body),
      },
      body,
    });
    expect(validRes.status).toBe(202);
    const validJson = (await validRes.json()) as {
      success: boolean;
      data: {
        type: string;
        semanticKey: string;
        intake: { outcome: string; matchedRuleIds: string[] };
      };
    };
    expect(validJson.success).toBe(true);
    expect(validJson.data.type).toBe('github.workflow_run.completed');
    expect(validJson.data.intake.outcome).toBe('matched');
    expect(validJson.data.intake.matchedRuleIds).toEqual([rule.id]);

    // Exact dedupKey parity with github-poll normalizer!
    const pollNormalized = normalizeGitHubWorkflowRun(
      workflowRunPayload().workflow_run,
      {
        source: {
          id: sourceId,
          kind: 'github-poll',
          repository: 'kontourai/station',
        },
        receivedAt: NOW,
      },
    );
    expect(pollNormalized.kind).toBe('event');
    if (pollNormalized.kind === 'event') {
      expect(validJson.data.semanticKey).toBe(pollNormalized.event.semanticKey);
    }

    // Byte-identical replay is rejected with 403 replay
    const replayRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'workflow_run',
        'x-github-delivery': '22222222-2222-4222-8222-222222222222',
        'x-hub-signature-256': signGitHub(secret, body),
      },
      body,
    });
    expect(replayRes.status).toBe(403);
    const replayJson = (await replayRes.json()) as { code: string };
    expect(replayJson.code).toBe('replay');

    // Invalid signature is rejected with 403 invalid_signature
    const badSigRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'workflow_run',
        'x-github-delivery': '33333333-3333-4333-8333-333333333333',
        'x-hub-signature-256': `sha256=${'f'.repeat(64)}`,
      },
      body,
    });
    expect(badSigRes.status).toBe(403);
    const badSigJson = (await badSigRes.json()) as { code: string };
    expect(badSigJson.code).toBe('invalid_signature');

    // Pull request closed (merged) and check_suite.completed also normalize cleanly
    const prBody = JSON.stringify(pullRequestPayload('closed', true));
    const prRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': '44444444-4444-4444-8444-444444444444',
        'x-hub-signature-256': signGitHub(secret, prBody),
      },
      body: prBody,
    });
    expect(prRes.status).toBe(202);
    const prJson = (await prRes.json()) as {
      data: { type: string; semanticKey: string };
    };
    expect(prJson.data.type).toBe('github.pull_request.closed');
    expect(prJson.data.semanticKey).toBe('pull_request:777001:closed');

    const csBody = JSON.stringify(checkSuitePayload());
    const csRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'check_suite',
        'x-github-delivery': '55555555-5555-4555-8555-555555555555',
        'x-hub-signature-256': signGitHub(secret, csBody),
      },
      body: csBody,
    });
    expect(csRes.status).toBe(202);
    const csJson = (await csRes.json()) as {
      data: { type: string; semanticKey: string };
    };
    expect(csJson.data.type).toBe('github.check_suite.completed');
    expect(csJson.data.semanticKey).toBe('check_suite:55501:completed');

    expect(receivedEvents).toEqual([
      'github.workflow_run.completed:workflow_run:9001:2:completed',
      'github.pull_request.closed:pull_request:777001:closed',
      'github.check_suite.completed:check_suite:55501:completed',
    ]);

    intake.close();
    ledger.close();
  });

  test('propose_automation_source accepts github-webhook without secret and refuses secret injection', async () => {
    const home = makeHome('station-gh-webhook-');
    const store = new AutomationStore(home);
    const context = {
      conversationId: 'conv-1',
      authority: {
        bind: async (projectId: string, agentId: string) => ({
          projectId,
          projectSlug: 'station',
          agentId,
          agentProject: null,
          agentDigest: 'digest-1',
          agentIncarnation: 'inc-1',
        }),
      },
      configuration: () => store.read(),
      proposal: () => undefined,
      untrusted: false,
    };

    const valid = await planSourceProposal(
      {
        kind: 'github-webhook',
        name: 'Station Push Webhooks',
        repository: 'kontourai/station',
        grants: [
          {
            projectId: 'proj-1',
            agentId: 'guardian',
            actions: ['post-to-thread'],
          },
        ],
      },
      context,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok && valid.kind === 'source') {
      expect(valid.source.kind).toBe('github-webhook');
      expect(valid.description.title).toContain('kontourai/station');
      expect(valid.description.watches).toContain('X-Hub-Signature-256');
      expect(valid.description.watches).toContain(
        'workflow run, check suite, pull request and issue',
      );
      expect(valid.description.watches).toContain('security/automations.json');
      expect(valid.source).not.toHaveProperty('secret');
    }

    // Secret in proposal body is refused as an authority escalation
    const withSecret = await planSourceProposal(
      {
        kind: 'github-webhook',
        name: 'Bad Proposal',
        repository: 'kontourai/station',
        secret: 's'.repeat(40),
      },
      context,
    );
    expect(withSecret.ok).toBe(false);
    if (!withSecret.ok) {
      expect(withSecret.code).toBe('automation_proposal_exceeds_authority');
    }
  });

  test('gates POST /github/:sourceId behind the githubAutomationObservations setting and new-item ledger intake behind its new-item switch', async () => {
    const home = makeHome('station-gh-webhook-preview-');
    // Production passes the one `githubAutomationObservations` setting for
    // both; the intake reads them apart, so each is a switch of its own here.
    const settings = { observations: false, newItems: false };
    const obsPreview: FeaturePreviewSelector = {
      select: (branches) =>
        settings.observations ? branches.enabled() : branches.disabled(),
    };
    const newItemsPreview: FeaturePreviewSelector = {
      select: (branches) =>
        settings.newItems ? branches.enabled() : branches.disabled(),
    };
    const store = new AutomationStore(home);
    const created = await store.createSource({
      kind: 'github-webhook',
      name: 'Preview Gated Webhook',
      repository: 'kontourai/station',
    });
    const sourceId = created.source.id;
    const secret = created.secret!;
    const fp = (
      await import('../automation-intent.js')
    ).automationConfigurationFingerprint(store.read());
    await store.setEnabled({
      kind: 'source',
      id: sourceId,
      expectedFingerprint: fp,
      enabled: true,
    });
    const ledger = new SharedAutomationLedger(
      () => createAutomationLedger({ directory: join(home, 'automation') }),
      () => true,
    );
    const receivedEvents: string[] = [];
    const intake = new GitHubWebhookIntake({
      store,
      ledger,
      logger: { warn: () => undefined },
      preview: obsPreview,
      newItemsPreview,
      clock: new ManualClock(NOW),
      onEvent: (event) => {
        receivedEvents.push(event.type);
      },
    });
    const app = createInboundWebhookRoutes({
      homeDir: home,
      startTurn: async () => ({
        conversationId: 'c1',
        providerTurnId: 't1',
      }),
      logger: { warn: () => undefined },
      githubWebhookIntake: intake,
    });

    const wfBody = JSON.stringify(workflowRunPayload());
    // Setting OFF -> typed 404 setting_disabled, zero side effects
    const offRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'workflow_run',
        'x-github-delivery': '66666666-6666-4666-8666-666666666666',
        'x-hub-signature-256': signGitHub(secret, wfBody),
      },
      body: wfBody,
    });
    expect(offRes.status).toBe(404);
    const offJson = (await offRes.json()) as {
      success: boolean;
      code: string;
      setting: string;
      settingsPath: string;
    };
    expect(offJson.success).toBe(false);
    expect(offJson.code).toBe('setting_disabled');
    expect(offJson.setting).toBe('githubAutomationObservations');
    expect(offJson.settingsPath).toBe(
      '/settings?view=agent-runs&highlight=github-automation-observations',
    );
    expect(receivedEvents).toHaveLength(0);

    // Enable observations, keep new-items OFF -> workflow_run accepted, pull_request.opened ignored by ledger
    settings.observations = true;
    const onWfRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'workflow_run',
        'x-github-delivery': '77777777-7777-4777-8777-777777777777',
        'x-hub-signature-256': signGitHub(secret, wfBody),
      },
      body: wfBody,
    });
    expect(onWfRes.status).toBe(202);
    expect(receivedEvents).toEqual(['github.workflow_run.completed']);

    const prOpenedBody = JSON.stringify(pullRequestPayload('opened', false));
    const prOffRes = await app.request(`/github/${sourceId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': '88888888-8888-4888-8888-888888888888',
        'x-hub-signature-256': signGitHub(secret, prOpenedBody),
      },
      body: prOpenedBody,
    });
    expect(prOffRes.status).toBe(202);
    const prOffJson = (await prOffRes.json()) as {
      data: { ignored?: boolean; intake?: unknown };
    };
    expect(prOffJson.data.ignored).toBe(true);
    expect(prOffJson.data.intake).toBeUndefined();

    intake.close();
    ledger.close();
  });
});
