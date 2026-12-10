import { readFileSync } from 'node:fs';
import * as subpath from '@kontourai/station-contracts/automation';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  AutomationAction,
  AutomationDeliveryOutcome,
  AutomationEvent,
  AutomationEventType,
  AutomationMatcher,
  AutomationSource,
  AutomationSourceProjection,
} from '../automation.js';

describe('@kontourai/station-contracts/automation', () => {
  it('is published as its own package subpath', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { exports: Record<string, string> };
    expect(manifest.exports['./automation']).toBe('./src/automation.ts');
    expect(subpath.AUTOMATION_SCHEMA_VERSION).toBe(1);
  });

  it('publishes item poll events while keeping the GitHub webhook allow-list workflow-only', () => {
    const eventTypes = [
      'github.workflow_run.completed',
      'github.issue.opened',
      'github.pull_request.opened',
    ] as const;
    expect(subpath.GITHUB_AUTOMATION_EVENT_ALLOWLIST).toEqual({
      workflow_run: ['completed'],
    });
    expect(subpath.AUTOMATION_EVENT_TYPES).toEqual(eventTypes);
    expect(Object.keys(subpath.AUTOMATION_EVENT_FIELDS)).toEqual(eventTypes);
    expectTypeOf<AutomationEventType>().toEqualTypeOf<
      (typeof eventTypes)[number]
    >();
  });

  it('derives the poll streams from the new item table, after workflow runs', () => {
    const resources = Object.values(subpath.GITHUB_NEW_ITEM_EVENTS).map(
      ({ resource }) => resource,
    );
    expect(subpath.AUTOMATION_POLL_STREAMS).toEqual([
      'workflow_run',
      ...resources,
    ]);
    // Every new item type has its stream, and no stream is listed twice.
    expect(new Set(subpath.AUTOMATION_POLL_STREAMS).size).toBe(
      subpath.AUTOMATION_POLL_STREAMS.length,
    );
    expect(resources).toEqual(['issue', 'pull_request']);
    expectTypeOf<
      (typeof subpath.AUTOMATION_POLL_STREAMS)[number]
    >().toEqualTypeOf<'workflow_run' | 'issue' | 'pull_request'>();
  });

  it('keeps the delivery outcome union closed', () => {
    // #4513: no `received` — nothing ever wrote it.
    expect(subpath.AUTOMATION_DELIVERY_OUTCOMES).toEqual([
      'duplicate',
      'refused',
      'ignored',
      'no-match',
      'matched',
      'suppressed',
      'started',
      'failed',
      // A person stopped the turn the delivery started.
      'stopped',
      'indeterminate',
    ]);
    expectTypeOf<AutomationDeliveryOutcome>().toEqualTypeOf<
      (typeof subpath.AUTOMATION_DELIVERY_OUTCOMES)[number]
    >();
    // @ts-expect-error an outcome outside the closed list is not an outcome
    const invented: AutomationDeliveryOutcome = 'retried';
    expect(invented).toBe('retried');
  });

  it('never carries a webhook secret in the API projection', () => {
    type WebhookProjection = Extract<
      AutomationSourceProjection,
      { kind: 'github-webhook' }
    >;
    expectTypeOf<WebhookProjection>().not.toHaveProperty('secret');
    expectTypeOf<WebhookProjection['hasSecret']>().toEqualTypeOf<true>();
    expectTypeOf<
      Extract<AutomationSource, { kind: 'github-webhook' }>['secret']
    >().toEqualTypeOf<string>();
  });

  it('accepts only exact string values in a matcher', () => {
    const matcher: AutomationMatcher = {
      type: 'github.workflow_run.completed',
      where: {
        'run.conclusion': ['failure', 'timed_out'],
        'run.event': 'schedule',
      },
    };
    expect(matcher.where['run.event']).toBe('schedule');
    const regex: AutomationMatcher = {
      type: 'github.workflow_run.completed',
      // @ts-expect-error a regex is not an exact value
      where: { 'run.head_branch': /main/ },
    };
    expect(regex.type).toBe('github.workflow_run.completed');
  });

  it('exposes every operator verb to API and CLI, and only reads to MCP', () => {
    const surface = subpath.AUTOMATION_OPERATOR_SURFACE;
    expect(Object.keys(surface).sort()).toEqual(
      [...subpath.AUTOMATION_OPERATOR_OPERATIONS].sort(),
    );
    const cli = Object.values(surface).map(({ cli }) => cli);
    expect(new Set(cli).size).toBe(cli.length);
    for (const [operation, entry] of Object.entries(surface)) {
      expect(entry.path.startsWith('/automations/'), operation).toBe(true);
      // An agent must never create, widen or enable its own triggers.
      if (entry.method === 'GET')
        expect(entry.mcp, operation).toMatch(/^[a-z_]+$/);
      else expect(entry.mcp, operation).toBeNull();
    }
  });

  it('names no notify action: it was validated but never executed (#4513)', () => {
    expect(subpath.AUTOMATION_ACTION_KINDS).toEqual([
      'dispatch-task',
      'isolated-repair',
      'publish-branch',
    ]);
    expectTypeOf<AutomationAction['kind']>().toEqualTypeOf<
      'dispatch-task' | 'isolated-repair'
    >();
  });

  it('keeps every default inside its published bounds', () => {
    const limits = subpath.AUTOMATION_EXECUTION_LIMITS;
    expect(limits.defaultEpisodeMaxAttempts).toBeLessThanOrEqual(
      limits.maxEpisodeAttempts,
    );
    expect(limits.defaultMaxStartsPerHour).toBeLessThanOrEqual(
      limits.maxStartsPerHour,
    );
    expect(limits.minPollIntervalMs).toBeLessThanOrEqual(
      limits.defaultPollIntervalMs,
    );
    expect(limits.defaultPollIntervalMs).toBeLessThanOrEqual(
      limits.maxPollIntervalMs,
    );
    expect(limits.minWebhookSecretLength).toBeLessThan(
      limits.maxWebhookSecretLength,
    );
    // Dedupe must outlive the freshness window: an event young enough to be
    // accepted must still find its dedupe row.
    expect(limits.deliveryRetentionMs).toBeGreaterThan(limits.maxEventAgeMs);
  });

  it('carries event fields as strings so matching is string equality', () => {
    const event: AutomationEvent['fields'] = { 'run.id': '123' };
    expect(event['run.id']).toBe('123');
    // @ts-expect-error numbers are canonicalized to strings by the normalizer
    const numeric: AutomationEvent['fields'] = { 'run.id': 123 };
    expect(numeric['run.id']).toBe(123);
    // A matcher value '1' therefore never meets an un-normalized number 1.
    expectTypeOf<AutomationEvent['fields'][string]>().toEqualTypeOf<string>();
  });

  it('lets only accepted outcomes take part in semantic dedupe', () => {
    const accepted: readonly string[] =
      subpath.AUTOMATION_SEMANTIC_DEDUPE_OUTCOMES;
    expect(accepted).not.toContain('refused');
    expect(accepted).not.toContain('duplicate');
  });
});
