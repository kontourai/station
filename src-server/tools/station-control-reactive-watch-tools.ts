/**
 * Reactive event-driven watches (`watch_pull_request` and
 * `watch_workflow_run`): register durable Telltale/webhook subscriptions for
 * the verified calling Session so the agent sleeps at 0 tokens and wakes on
 * matching PR check/merge or workflow completion events — never polling.
 *
 * Authority never comes from arguments: the REST side
 * (`routes/orchestration/reactive-watches.ts`) derives the calling Session and
 * conversation from the verified caller. Loaded by the stdio station-control
 * child too, so it imports nothing from Station's services: it speaks REST.
 */

import { REACTIVE_PR_WATCH_UNTIL } from '@kontourai/station-contracts/pull-request-watch';
import { z } from 'zod';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

const REACTIVE_WATCH_API_BASE = '/api/orchestration/station-control';
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const HEAD_SHA_PATTERN = /^[0-9a-f]{40}$/;

const WATCH_PULL_REQUEST_DESCRIPTION =
  'Register a durable event-driven watch on a GitHub pull request for your own conversation. End your turn after arming so you sleep at 0 tokens; Station wakes your conversation automatically when matching check/workflow or PR merge/close events arrive via Telltale webhooks, and cleans up automatically on terminal state. Never use polling loops.';

const WATCH_WORKFLOW_RUN_DESCRIPTION =
  'Register a durable event-driven watch on a GitHub Actions workflow run for your own conversation. End your turn after arming so you sleep at 0 tokens; Station wakes your conversation automatically when a matching `workflow_run.completed` event arrives via Telltale webhooks, and cleans up automatically on completion. Never use polling loops.';

const watchPullRequestShape = {
  repository: z
    .string()
    .regex(REPOSITORY_PATTERN)
    .describe('GitHub repository in "owner/repo" format.'),
  pullRequestNumber: z
    .number()
    .int()
    .positive()
    .describe('Pull request number to watch.'),
  until: z
    .enum(REACTIVE_PR_WATCH_UNTIL)
    .optional()
    .describe(
      'Terminal condition: "merged" (default), "checks" (wake and clean up on check settlement), or "closed".',
    ),
  headSha: z
    .string()
    .regex(HEAD_SHA_PATTERN)
    .optional()
    .describe(
      'Optional 40-char commit SHA to also wake on matching check_suite/workflow_run completion events.',
    ),
};

const watchWorkflowRunShape = {
  repository: z
    .string()
    .regex(REPOSITORY_PATTERN)
    .describe('GitHub repository in "owner/repo" format.'),
  workflowPath: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('Optional workflow path, e.g. ".github/workflows/ci.yml".'),
  runId: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .optional()
    .describe('Optional exact numeric GitHub workflow run id.'),
  headBranch: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('Optional same-repository head branch name.'),
  headSha: z
    .string()
    .regex(HEAD_SHA_PATTERN)
    .optional()
    .describe('Optional 40-char head commit SHA.'),
  conclusions: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(16)
    .optional()
    .describe(
      'Optional conclusions filter, e.g. ["failure", "timed_out", "success"].',
    ),
  oneShot: z
    .boolean()
    .optional()
    .describe(
      'Auto-cleanup after the first matching completion (default true).',
    ),
};

export function registerReactiveWatchTools(
  registry: StationControlToolRegistry,
) {
  registry.tool(
    'watch_pull_request',
    WATCH_PULL_REQUEST_DESCRIPTION,
    watchPullRequestShape,
    async (args) =>
      jsonToolResult(
        await api(`${REACTIVE_WATCH_API_BASE}/watch-pull-request`, {
          method: 'POST',
          body: JSON.stringify(args),
        }),
      ),
  );

  registry.tool(
    'watch_workflow_run',
    WATCH_WORKFLOW_RUN_DESCRIPTION,
    watchWorkflowRunShape,
    async (args) =>
      jsonToolResult(
        await api(`${REACTIVE_WATCH_API_BASE}/watch-workflow-run`, {
          method: 'POST',
          body: JSON.stringify(args),
        }),
      ),
  );
}
