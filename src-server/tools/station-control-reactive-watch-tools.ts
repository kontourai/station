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
  'Watch a GitHub PR in this conversation. End your turn after arming. Webhooks wake you on matching events. Do not poll.';

const WATCH_WORKFLOW_RUN_DESCRIPTION =
  'Watch GitHub Actions completions in this conversation. End your turn after arming. Webhooks wake you on a match. Do not poll.';

const repository = z.string().regex(REPOSITORY_PATTERN).describe('owner/repo');
const watchPullRequestShape = {
  repository,
  pullRequestNumber: z.number().int().positive(),
  until: z
    .enum(REACTIVE_PR_WATCH_UNTIL)
    .optional()
    .describe('Defaults to merged.'),
  headSha: z
    .string()
    .regex(HEAD_SHA_PATTERN)
    .optional()
    .describe('Also wake on checks for this SHA.'),
};

const watchWorkflowRunShape = {
  repository,
  workflowPath: z.string().min(1).max(256).optional(),
  runId: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .optional(),
  headBranch: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe('Same repository only.'),
  headSha: z.string().regex(HEAD_SHA_PATTERN).optional(),
  conclusions: z.array(z.string().min(1).max(64)).min(1).max(16).optional(),
  oneShot: z.boolean().optional().describe('Defaults to true.'),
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
