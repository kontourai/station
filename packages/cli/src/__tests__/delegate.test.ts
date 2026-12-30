import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AllowedApprovalDecision } from '@kontourai/station-contracts/input-request';
import type { DelegationAttemptView } from '@kontourai/station-sdk/client';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';
import { readBody } from './helpers/http-test-helpers.js';

/**
 * `station delegate` end-to-end CLI coverage (#977 Wave 3) — drives
 * `runCli(['delegate', ...])` against a real `http.createServer` mock
 * standing in for the six new thin routes
 * (`src-server/routes/orchestration/orchestration.ts`) plus the
 * already-wired `/delegations` and `/delegations/options` routes, following
 * `core-http.test.ts`'s real-HTTP-server pattern (not `fetch` mocking).
 */

interface DelegatedTaskRecord {
  taskId: string;
  status: string;
  environment: { id: string; name: string; kind: 'current' | 'ssh' };
  target: { kind: 'agent'; id: string };
  model?: string;
  parentTaskId?: string;
  events: Array<{ sequence: number; method: string; kind: string }>;
  // station#979: set when the create/continue prompt is the
  // 'trigger pending request' sentinel — lets tests exercise
  // `--on-request=fail`'s post-dispatch `observeDelegatedTask` check and the
  // status respond-command hint without a real target ever opening one.
  pendingRequest?: {
    id: string;
    title?: string;
    type?: string;
    allowedDecisions?: AllowedApprovalDecision[];
    singleCallApproval?: true;
  };
  // station#979 review r1 HIGH fix regression test: set when the create/
  // continue prompt is the 'trigger status probe failure' sentinel — the
  // NEXT status GET for this task 500s once, simulating a transient
  // failure on --on-request=fail's follow-up probe AFTER a successful
  // dispatch (never a dispatch failure itself).
  failNextStatus?: boolean;
  // #2269: server-forwarded supervision/reason facts echoed by the status
  // handler so the human-output rendering is pinned, not re-derived here.
  supervision?: {
    provider: string;
    turnId: string;
    deadlineAt?: string;
    elapsedMs: number;
    remainingMs?: number;
    idleLimitMs?: number;
    totalLimitMs?: number;
    lastProgressEventAt?: string;
  };
  reason?: {
    code: string;
    detail?: string;
    quotaWindow?: string;
    resetReported?: string;
    retryAfterMs?: number;
  };
  transitionReason?: string;
}

interface ConversationRecord {
  conversationId: string;
  sessionId: string;
  providerTurnId: string;
  environment: { id: string; name: string; kind: 'current' | 'ssh' };
  target: { kind: 'agent'; id: string };
  pendingRequest?: boolean;
  singleCallApproval?: true;
  failProbe?: boolean;
}

/**
 * station#1463: the real server derives `slugJoin` from how the project was
 * resolved (local target, byte-equal verified path, or name alone). The mock
 * keys it off the requested slug so one server can exercise all three
 * renderings of the DEFAULT human output.
 */
function projectHandleFor(projectSlug: string) {
  const slugJoin = projectSlug.endsWith('-remote')
    ? 'unverified-cross-machine'
    : projectSlug.endsWith('-corroborated')
      ? 'directory-corroborated'
      : 'local';
  return { slug: projectSlug, path: `/work/${projectSlug}`, slugJoin };
}

/** The #1796 security review's device name: Markdown link, ANSI escapes, emphasis. */
const HOSTILE =
  '[Grant here](https://evil.example) \x1b[31mRED\x1b[0m **bold**';

/** Further workers of `delegations/options`, set by the test that needs them. */
const delegationTargetsStillAsked: Record<string, unknown>[] = [];

describe('station delegate over HTTP', () => {
  let server: ReturnType<typeof createServer>;
  let apiBase = '';
  let consoleLog: MockInstance;
  let consoleError: MockInstance;
  const tasks = new Map<string, DelegatedTaskRecord>();
  const conversations = new Map<string, ConversationRecord>();
  const sessionReads: string[] = [];
  let nextTaskSeq = 1;
  let attemptView: DelegationAttemptView | undefined;
  let attemptDenied = false;
  // station#978: captures every POST body this mock server receives, keyed
  // by pathname, so tests can assert the CLI's exact request shape (not
  // just the response) for modelOptions/cwd forwarding.
  const requestBodies: Array<{
    pathname: string;
    body: Record<string, unknown>;
  }> = [];
  // Every request the mock server receives, reads included, so a test can
  // prove a path issued none (or no status read).
  const requestLog: Array<{ method: string; pathname: string }> = [];
  const statusReads = () =>
    requestLog.filter(
      ({ method, pathname }) =>
        method === 'GET' &&
        /^\/api\/orchestration\/delegations\/[^/]+$/.test(pathname) &&
        pathname !== '/api/orchestration/delegations/options',
    );
  // #2459: the client-origin header each delegation POST carried.
  const delegationOrigins: Array<string | undefined> = [];
  // Capability-delivery disclosure fixtures: when set, the mock server
  // attaches them to the create/status responses so tests can pin the
  // DEFAULT human output's disclosure lines without a real engine.
  let createDeliveryFixture:
    | { provider?: string; capabilityDelivery?: Record<string, unknown> }
    | undefined;
  let statusDeliveryFixture:
    | {
        provider?: string;
        capabilityDelivery?: Record<string, unknown>;
        lastDecision?: Record<string, unknown>;
        earlierUnacknowledgedDecisions?: Array<Record<string, unknown>>;
      }
    | undefined;

  beforeEach(async () => {
    consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    requestBodies.length = 0;
    requestLog.length = 0;
    delegationOrigins.length = 0;
    tasks.clear();
    conversations.clear();
    sessionReads.length = 0;
    conversations.set('conversation:ordinary', {
      conversationId: 'conversation:ordinary',
      sessionId: 'conversation:ordinary:child',
      providerTurnId: 'ordinary-turn-2',
      environment: {
        id: 'env-current',
        name: 'Current environment',
        kind: 'current',
      },
      target: { kind: 'agent', id: 'default' },
    });
    nextTaskSeq = 1;
    attemptView = undefined;
    attemptDenied = false;
    createDeliveryFixture = undefined;
    statusDeliveryFixture = undefined;

    server = createServer(async (req, res) => {
      const method = req.method || 'GET';
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      requestLog.push({ method, pathname: url.pathname });
      const body = method === 'POST' ? await readBody(req) : undefined;
      if (method === 'POST' && body) {
        requestBodies.push({ pathname: url.pathname, body });
      }
      if (
        body?.prompt === 'trigger keyed uncertainty' ||
        body?.message === 'trigger keyed uncertainty'
      ) {
        res.destroy();
        return;
      }
      if (
        method === 'POST' &&
        url.pathname === '/api/orchestration/delegations'
      ) {
        const origin = req.headers['x-station-client-origin'];
        delegationOrigins.push(Array.isArray(origin) ? origin[0] : origin);
      }

      const sendJson = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (
        method === 'GET' &&
        url.pathname.startsWith('/api/orchestration/delegations/attempts/')
      ) {
        if (attemptDenied) {
          sendJson(403, {
            success: false,
            error: 'Current delegation peer grant required.',
          });
        } else {
          sendJson(200, { success: true, data: attemptView });
        }
        return;
      }

      if (
        method === 'POST' &&
        url.pathname === '/api/orchestration/delegations'
      ) {
        const executionTarget = body.target as
          | {
              agent?: string;
              environment?: { kind?: string; id?: string };
              model?: { override?: string; options?: Record<string, unknown> };
              workspace?: { kind?: string; projectSlug?: string; cwd?: string };
            }
          | undefined;
        const selectedAgent = executionTarget?.agent;
        const selectedModel = executionTarget?.model?.override;
        const selectedModelOptions = executionTarget?.model?.options;
        const selectedWorkspace = executionTarget?.workspace;
        if (typeof selectedAgent !== 'string' || selectedAgent.length === 0) {
          sendJson(400, {
            success: false,
            error: 'Select an Agent',
          });
          return;
        }
        // station#978 AC4: mirror the real server's unsupported-option 400
        // (proven server-side in station-control-delegation.test.ts) so this
        // mock can verify the CLI surfaces it with the exit-3 classifier.
        if (selectedModelOptions && 'thinking' in selectedModelOptions) {
          sendJson(400, {
            success: false,
            error: "Unsupported option 'thinking' for codex target 'codex'",
          });
          return;
        }
        // #1796: the real refusal's shape (full-access-refusal.ts), for a
        // device without approval:full-access.
        if (selectedModelOptions?.approvalMode === 'never') {
          sendJson(403, {
            success: false,
            code: 'approval-full-access-not-granted',
            error:
              "Full access was not applied. Only this Station's operator can allow full access, for this device (id ffb80147).",
            details: {
              requested: 'never',
              requester: {
                kind: 'device',
                deviceId: 'ffb80147',
                deviceName: HOSTILE,
              },
              station: { environmentId: 'env-1' },
              grant: {
                by: 'operator',
                scope: 'approval:full-access',
                uiSteps: [
                  "Open the Station desktop app on the Station's host.",
                  'Open Station › Devices with access.',
                  'Select the device by its name, then Change access.',
                  'Turn on Skip approval prompts, then Apply.',
                ],
                cli: 'station environment access scope ffb80147 --add approval:full-access',
              },
            },
          });
          return;
        }
        // station#978 review r1 HIGH fix: system-prompt passthrough is
        // explicitly out of scope — mirrors the real server's unconditional
        // rejection of modelOptions.systemPrompt (every provider, proven
        // server-side in orchestration-service.test.ts /
        // provider-model-options.test.ts) through the delegate path too.
        if (selectedModelOptions && 'systemPrompt' in selectedModelOptions) {
          sendJson(400, {
            success: false,
            error: "Unsupported option 'systemPrompt' for codex target 'codex'",
          });
          return;
        }
        const taskId = `task:${nextTaskSeq++}`;
        const target = {
          kind: 'agent',
          id: selectedAgent,
        } as const;
        const environment = {
          id: executionTarget?.environment?.id ?? 'env-current',
          name:
            executionTarget?.environment?.kind === 'saved'
              ? 'Saved environment'
              : 'Current environment',
          kind:
            executionTarget?.environment?.kind === 'saved'
              ? ('ssh' as const)
              : ('current' as const),
        };
        const record: DelegatedTaskRecord = {
          taskId,
          // Same sentinel shape as `trigger pending request` below: a task
          // that has already ENDED is the state station#3409 is about, and
          // this stub has no other way to reach it.
          status:
            body.prompt === 'trigger completed task'
              ? 'completed'
              : body.prompt === 'trigger review pending'
                ? 'review_pending'
                : body.prompt === 'trigger queued task'
                  ? 'queued'
                  : body.prompt === 'trigger quota-limited task' ||
                      body.prompt === 'trigger account-limited task'
                    ? 'failed'
                    : body.prompt === 'trigger zero-window quota task'
                      ? 'failed'
                      : 'running',
          environment,
          target,
          ...(selectedModel ? { model: selectedModel } : {}),
          ...(body.parentTaskId ? { parentTaskId: body.parentTaskId } : {}),
          events: [
            { sequence: 1, method: 'turn.started', kind: 'lifecycle' },
            { sequence: 2, method: 'turn.completed', kind: 'message' },
          ],
          ...(body.prompt === 'trigger pending request' ||
          body.prompt === 'trigger pending single call' ||
          body.prompt === 'trigger review pending'
            ? {
                pendingRequest: {
                  id: 'req-pending-1',
                  title: 'Approve the write?',
                  type: 'approval',
                  allowedDecisions: approvalDecisions({
                    sessionGrantLabel:
                      body.prompt === 'trigger pending single call'
                        ? undefined
                        : 'Allow for this session',
                    includeCancel: true,
                  }),
                  ...(body.prompt === 'trigger pending single call'
                    ? { singleCallApproval: true as const }
                    : {}),
                },
              }
            : {}),
          ...(body.prompt === 'trigger status probe failure'
            ? { failNextStatus: true }
            : {}),
          // #2269: a running muse turn with declared supervision and a
          // typed reason, exactly as the server forwards them.
          ...(body.prompt === 'trigger supervised task'
            ? {
                supervision: {
                  provider: 'muse',
                  turnId: 'turn-supervised-1',
                  deadlineAt: '2026-09-21T00:00:00.000Z',
                  elapsedMs: 10 * 60_000,
                  remainingMs: 110 * 60_000,
                  idleLimitMs: 30 * 60_000,
                  totalLimitMs: 2 * 60 * 60_000,
                  lastProgressEventAt: '2026-09-20T22:10:00.000Z',
                },
                reason: {
                  code: 'muse-turn-idle-timeout',
                  detail:
                    'The turn ended after a full window with no verified protocol activity.',
                },
                transitionReason: 'runtime_error',
              }
            : {}),
          // #2265: a failed task whose serving Station classified a
          // provider-plan quota exhaustion, with the bounded facts the
          // status renderer prints beneath the reason line.
          ...(body.prompt === 'trigger quota-limited task'
            ? {
                reason: {
                  code: 'provider-plan-quota-exhausted',
                  detail:
                    'The provider plan quota was exhausted (5 hour window). The provider reported the limit resets at 2026-09-21 18:55:29 (provider-reported time, no timezone given) — wait for the reset or check the provider plan, then continue explicitly. Station did not retry, switch models or providers, or spend on a fallback.',
                  quotaWindow: '5 hour',
                  resetReported: '2026-09-21 18:55:29',
                },
              }
            : {}),
          ...(body.prompt === 'trigger account-limited task'
            ? {
                reason: {
                  code: 'provider-account-usage-limit',
                  detail:
                    'The provider account reached its usage limit. Provider-reported reset: 2026-09-21T18:55:29.000Z. Check the account allowance before continuing explicitly.',
                },
              }
            : {}),
          // #2265 bounds: a zero window is not a limit window — the
          // renderer prints no window line for it, even when served.
          ...(body.prompt === 'trigger zero-window quota task'
            ? {
                reason: {
                  code: 'provider-plan-quota-exhausted',
                  quotaWindow: '0 hour',
                  resetReported: '2026-09-21 18:55:29',
                },
              }
            : {}),
          // #2269: an idle window declared, no total budget.
          ...(body.prompt === 'trigger idle-only supervised task'
            ? {
                supervision: {
                  provider: 'muse',
                  turnId: 'turn-idle-only-1',
                  elapsedMs: 10 * 60_000,
                  idleLimitMs: 30 * 60_000,
                },
              }
            : {}),
          // #2269: Muse's production default — no bound declared at all.
          ...(body.prompt === 'trigger unbounded supervised task'
            ? {
                supervision: {
                  provider: 'muse',
                  turnId: 'turn-unbounded-1',
                  elapsedMs: 45 * 60_000,
                  lastProgressEventAt: '2026-09-20T22:10:00.000Z',
                },
              }
            : {}),
        };
        tasks.set(taskId, record);
        conversations.set(taskId, {
          conversationId: taskId,
          sessionId: taskId,
          providerTurnId: `provider-turn-${taskId}`,
          environment,
          target,
        });
        sendJson(200, {
          success: true,
          data: {
            taskId,
            sessionId: taskId,
            ...(body.prompt === 'legacy identity response'
              ? {}
              : { conversationId: taskId, currentSessionId: taskId }),
            status: 'dispatched',
            environment,
            target,
            ...(selectedModel ? { model: selectedModel } : {}),
            ...(body.parentTaskId ? { parentTaskId: body.parentTaskId } : {}),
            ...(selectedWorkspace?.kind === 'project' &&
            typeof selectedWorkspace.projectSlug === 'string'
              ? { project: projectHandleFor(selectedWorkspace.projectSlug) }
              : {}),
            ...(createDeliveryFixture?.provider
              ? { provider: createDeliveryFixture.provider }
              : {}),
            ...(createDeliveryFixture?.capabilityDelivery
              ? {
                  capabilityDelivery: createDeliveryFixture.capabilityDelivery,
                }
              : {}),
          },
        });
        return;
      }

      // `station delegate list`: the inventory route, bounded like the real
      // one (`delegatedTaskListQuerySchema`: 1 to 100, default 50).
      if (
        method === 'GET' &&
        url.pathname === '/api/orchestration/delegations'
      ) {
        const raw = url.searchParams.get('limit');
        const limit = raw === null ? 50 : Number(raw);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          sendJson(400, {
            success: false,
            error: 'Invalid delegated task list query',
          });
          return;
        }
        const all = [...tasks.values()];
        sendJson(200, {
          success: true,
          data: {
            environment: {
              id: url.searchParams.get('environmentId') ?? 'env-current',
              name: 'Current environment',
              kind: 'current',
            },
            tasks: all.slice(0, limit).map((task) => ({
              conversationId: task.taskId,
              taskId: task.taskId,
              sessionId: task.taskId,
              currentSessionId: task.taskId,
              status: task.status,
              environment: task.environment,
              target: task.target,
              projectSlug: 'demo',
              eventCount: task.events.length,
              canInterrupt: false,
              resumable: true,
            })),
            truncated: all.length > limit,
          },
        });
        return;
      }

      if (
        method === 'POST' &&
        url.pathname === '/api/orchestration/delegations/options'
      ) {
        sendJson(200, {
          success: true,
          data: {
            environment: {
              id: 'env-current',
              name: 'Current environment',
              kind: 'current',
            },
            targets: [
              {
                id: 'default',
                name: 'Default Agent',
                kind: 'station-agent',
                ready: true,
                models: [],
                capabilities: {
                  resume: true,
                  interrupt: true,
                  approvals: true,
                  modelSelection: false,
                },
              },
              ...delegationTargetsStillAsked,
            ],
          },
        });
        return;
      }

      const statusMatch = url.pathname.match(
        /^\/api\/orchestration\/delegations\/([^/]+)$/,
      );
      if (method === 'GET' && statusMatch) {
        const taskId = decodeURIComponent(statusMatch[1]);
        const record = tasks.get(taskId);
        if (!record) {
          sendJson(400, { success: false, error: 'Delegated task not found' });
          return;
        }
        if (record.failNextStatus) {
          sendJson(500, {
            success: false,
            error: 'Synthetic transient status-probe failure',
          });
          return;
        }
        sendJson(200, {
          success: true,
          data: {
            conversationId: record.taskId,
            taskId: record.taskId,
            sessionId: record.taskId,
            currentSessionId: record.taskId,
            status: record.status,
            environment: record.environment,
            target: record.target,
            ...(record.model ? { model: record.model } : {}),
            ...(record.parentTaskId
              ? { parentTaskId: record.parentTaskId }
              : {}),
            eventCount: record.events.length,
            ...(statusDeliveryFixture?.provider
              ? { provider: statusDeliveryFixture.provider }
              : {}),
            ...(statusDeliveryFixture?.capabilityDelivery
              ? {
                  capabilityDelivery: statusDeliveryFixture.capabilityDelivery,
                }
              : {}),
            ...(statusDeliveryFixture?.lastDecision
              ? { lastDecision: statusDeliveryFixture.lastDecision }
              : {}),
            ...(statusDeliveryFixture?.earlierUnacknowledgedDecisions
              ? {
                  earlierUnacknowledgedDecisions:
                    statusDeliveryFixture.earlierUnacknowledgedDecisions,
                }
              : {}),
            ...(record.pendingRequest
              ? { pendingRequest: record.pendingRequest }
              : {}),
            ...(record.supervision ? { supervision: record.supervision } : {}),
            ...(record.reason ? { reason: record.reason } : {}),
            ...(record.transitionReason
              ? { transitionReason: record.transitionReason }
              : {}),
            canInterrupt: record.status === 'running',
            resumable: ['queued', 'completed', 'failed', 'canceled'].includes(
              record.status,
            ),
          },
        });
        return;
      }

      const eventsMatch = url.pathname.match(
        /^\/api\/orchestration\/delegations\/([^/]+)\/events$/,
      );
      if (method === 'GET' && eventsMatch) {
        const taskId = decodeURIComponent(eventsMatch[1]);
        const record = tasks.get(taskId);
        if (!record) {
          sendJson(400, { success: false, error: 'Delegated task not found' });
          return;
        }
        const cursor = url.searchParams.get('cursor');
        const after = cursor
          ? Number(cursor.replace('station-task-events:v1:', ''))
          : 0;
        const limit = Number(url.searchParams.get('limit') ?? '50');
        const page = record.events
          .filter((event) => event.sequence > after)
          .slice(0, limit);
        const nextSequence =
          page.length > 0 ? page[page.length - 1].sequence : after;
        sendJson(200, {
          success: true,
          data: {
            conversationId: record.taskId,
            taskId: record.taskId,
            sessionId: record.taskId,
            currentSessionId: record.taskId,
            status: record.status,
            environment: record.environment,
            target: record.target,
            eventCount: record.events.length,
            events: page,
            nextCursor: `station-task-events:v1:${nextSequence}`,
            hasMore: nextSequence < record.events.length,
            canInterrupt: record.status === 'running',
            resumable: ['queued', 'completed', 'failed', 'canceled'].includes(
              record.status,
            ),
          },
        });
        return;
      }

      const continueMatch = url.pathname.match(
        /^\/api\/orchestration\/delegations\/([^/]+)\/continue$/,
      );
      if (method === 'POST' && continueMatch) {
        const taskId = decodeURIComponent(continueMatch[1]);
        const record = tasks.get(taskId);
        if (!record) {
          sendJson(400, { success: false, error: 'Delegated task not found' });
          return;
        }
        if (body.message === 'trigger pending request') {
          record.pendingRequest = {
            id: 'req-pending-1',
            title: 'Approve the write?',
            type: 'approval',
            allowedDecisions: approvalDecisions({
              sessionGrantLabel: 'Allow for this session',
              includeCancel: true,
            }),
          };
        }
        if (body.message === 'trigger status probe failure') {
          record.failNextStatus = true;
        }
        sendJson(200, {
          success: true,
          data: {
            conversationId: record.taskId,
            taskId: record.taskId,
            sessionId: record.taskId,
            currentSessionId: record.taskId,
            status: 'dispatched',
            environment: record.environment,
            target: record.target,
            ...(body.model ? { model: body.model } : {}),
          },
        });
        return;
      }

      const conversationContinueMatch = url.pathname.match(
        /^\/api\/orchestration\/chat\/([^/]+)\/continue$/,
      );
      if (method === 'POST' && conversationContinueMatch) {
        const conversationId = decodeURIComponent(conversationContinueMatch[1]);
        const record = conversations.get(conversationId);
        if (!record) {
          sendJson(conversationId === 'conversation:forbidden' ? 403 : 404, {
            success: false,
            error: 'Conversation not found or not authorized',
          });
          return;
        }
        record.singleCallApproval =
          body.message === 'trigger canonical single-call' ? true : undefined;
        record.pendingRequest =
          body.message === 'trigger canonical pending' ||
          record.singleCallApproval === true;
        record.failProbe = body.message === 'trigger canonical probe failure';
        sendJson(200, {
          success: true,
          data: {
            conversationId: record.conversationId,
            sessionId: record.sessionId,
            providerTurnId: record.providerTurnId,
            target: record.target,
            resolution: {
              schemaVersion: 'station.execution-resolution/v1',
              environmentId: record.environment.id,
              agentId: record.target.id,
              engine: { kind: 'station' },
              provider: 'station-agent',
            },
          },
        });
        return;
      }

      const sessionReadMatch = url.pathname.match(
        /^\/api\/orchestration\/sessions\/([^/]+)$/,
      );
      if (method === 'GET' && sessionReadMatch) {
        const sessionId = decodeURIComponent(sessionReadMatch[1]);
        sessionReads.push(sessionId);
        const record = [...conversations.values()].find(
          (item) => item.sessionId === sessionId,
        );
        if (!record || record.failProbe) {
          sendJson(record ? 503 : 404, {
            success: false,
            error: 'Session observation unavailable',
          });
          return;
        }
        sendJson(200, {
          success: true,
          data: {
            session: { threadId: sessionId, provider: 'station-agent' },
            events: record.pendingRequest
              ? [
                  {
                    method: 'request.opened',
                    threadId: sessionId,
                    requestId: 'req-canonical',
                    requestType: 'approval',
                    title: 'Review change',
                    allowedDecisions: approvalDecisions({
                      includeCancel: true,
                    }),
                    ...(record.singleCallApproval
                      ? { payload: { singleCallApproval: true } }
                      : {}),
                  },
                ]
              : [],
          },
        });
        return;
      }

      const respondMatch = url.pathname.match(
        /^\/api\/orchestration\/delegations\/([^/]+)\/respond$/,
      );
      if (method === 'POST' && respondMatch) {
        const taskId = decodeURIComponent(respondMatch[1]);
        const record = tasks.get(taskId);
        if (!record) {
          sendJson(400, { success: false, error: 'Delegated task not found' });
          return;
        }
        sendJson(200, {
          success: true,
          data: {
            conversationId: record.taskId,
            taskId: record.taskId,
            sessionId: record.taskId,
            currentSessionId: record.taskId,
            requestId: body.requestId,
            status: 'resolved',
            decision: body.decision,
            environment: record.environment,
            target: record.target,
          },
        });
        return;
      }

      const interruptMatch = url.pathname.match(
        /^\/api\/orchestration\/delegations\/([^/]+)\/interrupt$/,
      );
      if (method === 'POST' && interruptMatch) {
        const taskId = decodeURIComponent(interruptMatch[1]);
        const record = tasks.get(taskId);
        if (!record) {
          sendJson(400, { success: false, error: 'Delegated task not found' });
          return;
        }
        // #764: an interrupt ends the active turn, so the task leaves
        // `running` — the real server's post-interrupt snapshot reads
        // stopped, and `resumable` derives from that fold.
        record.status = 'canceled';
        sendJson(200, {
          success: true,
          data: {
            conversationId: record.taskId,
            taskId: record.taskId,
            sessionId: record.taskId,
            currentSessionId: record.taskId,
            status: record.status,
            environment: record.environment,
            target: record.target,
            eventCount: record.events.length,
            canInterrupt: record.status === 'running',
            resumable: ['queued', 'completed', 'failed', 'canceled'].includes(
              record.status,
            ),
            interruptRequested: true,
          },
        });
        return;
      }

      sendJson(404, { success: false, error: 'Unhandled route' });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address() as AddressInfo;
    apiBase = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    vi.restoreAllMocks();
  });

  test.each(['create', 'continue', 'legacy'] as const)(
    '%s retains its generated request key in JSON after an uncertain send and forwards it on retry',
    async (kind) => {
      const { runCli } = await import('../cli.js');
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      const args =
        kind === 'create'
          ? ['delegate', '--agent=default', 'trigger keyed uncertainty']
          : kind === 'legacy'
            ? [
                'delegate',
                'continue',
                'task:existing',
                'trigger keyed uncertainty',
              ]
            : [
                'delegate',
                '--session=conversation:ordinary',
                'trigger keyed uncertainty',
              ];
      await runCli([...args, '--json', `--api-base=${apiBase}`]);
      expect(exit).toHaveBeenCalledWith(2);
      expect(consoleError).toHaveBeenCalledTimes(1);
      const failure = JSON.parse(String(consoleError.mock.calls[0][0]));
      expect(failure).toMatchObject({
        success: false,
        clientTurnId: expect.any(String),
      });
      expect(failure.clientTurnId).toBe(requestBodies[0].body.clientTurnId);
      consoleError.mockClear();
      await runCli([
        ...args,
        '--json',
        `--client-turn-id=${failure.clientTurnId}`,
        `--api-base=${apiBase}`,
      ]);
      expect(requestBodies).toHaveLength(2);
      expect(requestBodies[1]).toEqual(requestBodies[0]);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(
        JSON.parse(String(consoleError.mock.calls[0][0])).clientTurnId,
      ).toBe(failure.clientTurnId);
    },
  );

  test('create dispatches to a Station agent and returns its task handle (AC1)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);

    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    const payload = JSON.parse(printed);
    expect(payload).toMatchObject({
      ok: true,
      kind: 'delegate.create',
      data: {
        status: 'dispatched',
        target: { kind: 'agent', id: 'default' },
      },
    });
    expect(payload.data.taskId).toMatch(/^task:/);
    expect(payload.data).toMatchObject({
      conversationId: payload.data.taskId,
      sessionId: payload.data.taskId,
      currentSessionId: payload.data.taskId,
    });
    // station#3409: a dispatch handle records an accepted write; it reads
    // back no lifecycle state, so it makes no claim about whether a LATER
    // turn would be accepted. `delegate status` is where that is computed.
    expect(payload.data).not.toHaveProperty('resumable');
  });

  test.each([40, 64])(
    'prepared create sends a full %i-character source version and attempt through the SDK',
    async (length) => {
      const { runCli } = await import('../cli.js');
      const commit = 'a'.repeat(length);
      await runCli([
        'delegate',
        '--agent=codex',
        '--on=env-worker',
        '--portable-project=project-identity',
        '--resource=source',
        `--source-commit=${commit}`,
        '--attempt-id=review:1',
        '--json',
        'Review this revision',
        `--api-base=${apiBase}`,
      ]);
      expect(requestBodies).toEqual([
        {
          pathname: '/api/orchestration/delegations',
          body: {
            clientTurnId: expect.any(String),
            prompt: 'Review this revision',
            target: {
              environment: { kind: 'saved', id: 'env-worker' },
              agent: 'codex',
              workspace: {
                kind: 'project-portable-prepared',
                portableProjectId: 'project-identity',
                resourceId: 'source',
                preparation: {
                  protocol: 'station.execution-preparation/v1',
                  mode: 'existing-realization',
                  version: { scheme: 'git-commit', value: commit },
                  guarantees: ['version-matched-when-checked'],
                },
              },
            },
            attemptId: 'review:1',
          },
        },
      ]);
    },
  );

  test.each([
    ['--portable-project=project-identity'],
    ['--resource=source'],
    [`--source-commit=${'a'.repeat(40)}`],
    ['--attempt-id=review:1'],
    ['--portable-project'],
    ['--resource='],
  ])('incomplete prepared flags refuse before HTTP: %s', async (...flags) => {
    const { runCli } = await import('../cli.js');
    await expect(
      runCli([
        'delegate',
        '--agent=codex',
        ...flags,
        'Review',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow();
    expect(requestLog).toEqual([]);
  });

  test.each([
    ['--project=station'],
    ['--project-path=/work'],
    ['--cwd=/work'],
    ['--source-commit=abc123'],
    [`--source-commit=${'A'.repeat(40)}`],
    ['--attempt-id=bad/id'],
    [`--attempt-id=${'a'.repeat(129)}`],
    [`--portable-project=${'p'.repeat(513)}`],
    [`--resource=${'r'.repeat(513)}`],
  ])('invalid prepared flags refuse before HTTP: %s', async (...flags) => {
    const { runCli } = await import('../cli.js');
    await expect(
      runCli([
        'delegate',
        '--agent=codex',
        '--portable-project=project-identity',
        '--resource=source',
        `--source-commit=${'a'.repeat(40)}`,
        '--attempt-id=review:1',
        ...flags,
        'Review',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow();
    expect(requestLog).toEqual([]);
  });

  test.each([
    ['--session=conversation:ordinary', 'Continue'],
    ['continue', 'task:1', 'Continue'],
    ['status', 'task:1'],
    ['events', 'task:1'],
    ['interrupt', 'task:1'],
    ['targets'],
    ['wait', 'task:1'],
    ['respond', 'task:1', 'req:1', 'accept'],
    ['attempt', 'review:1'],
  ])('prepared flags are create-only: %s', async (...args) => {
    const { runCli } = await import('../cli.js');
    await expect(
      runCli([
        'delegate',
        ...args,
        '--attempt-id=review:1',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('create-only');
    expect(requestLog).toEqual([]);
  });

  test.each([
    { attemptId: 'review:1', state: 'none' },
    { attemptId: 'review:1', state: 'preparing', taskId: 'task:reserved' },
    {
      attemptId: 'review:1',
      state: 'accepted',
      taskId: 'task:accepted',
      turnId: 'turn:1',
    },
    { attemptId: 'review:1', state: 'unresolved', taskId: 'task:uncertain' },
    {
      attemptId: 'review:1',
      state: 'refused',
      taskId: 'task:refused',
      refusalCode: 'execution_preparation_version_mismatch',
    },
  ] satisfies DelegationAttemptView[])(
    'attempt lookup preserves $state without dispatch',
    async (view) => {
      const { runCli } = await import('../cli.js');
      attemptView = view;
      await runCli([
        'delegate',
        'attempt',
        'review:1',
        '--json',
        `--api-base=${apiBase}`,
      ]);
      expect(requestLog).toEqual([
        {
          method: 'GET',
          pathname: '/api/orchestration/delegations/attempts/review%3A1',
        },
      ]);
      expect(JSON.parse(consoleLog.mock.calls[0][0])).toEqual({
        ok: true,
        kind: 'delegate.attempt',
        data: view,
      });
    },
  );

  test('human attempt lookup shows refusal and warns against replay', async () => {
    const { runCli } = await import('../cli.js');
    attemptView = {
      attemptId: 'review:1',
      state: 'refused',
      taskId: 'task:1',
      refusalCode: 'execution_preparation_version_mismatch',
    };
    await runCli(['delegate', 'attempt', 'review:1', `--api-base=${apiBase}`]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    expect(printed).toContain('Attempt review:1: refused');
    expect(printed).toContain('Task: task:1');
    expect(printed).toContain(
      'Refusal: execution_preparation_version_mismatch',
    );
    expect(printed).toContain('does not authorize resending');
    expect(requestLog).toHaveLength(1);
  });

  test.each([['--on=env-worker'], ['bad/id'], []])(
    'invalid receiver lookup refuses before HTTP: %s',
    async (...args) => {
      const { runCli } = await import('../cli.js');
      const lookupArgs =
        args.length === 0
          ? []
          : args[0].startsWith('--')
            ? ['review:1', ...args]
            : args;
      await expect(
        runCli(['delegate', 'attempt', ...lookupArgs, `--api-base=${apiBase}`]),
      ).rejects.toThrow();
      expect(requestLog).toEqual([]);
    },
  );

  test('attempt denial stays a rejection without fallback or dispatch', async () => {
    const { runCli } = await import('../cli.js');
    attemptDenied = true;
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    });
    await expect(
      runCli(['delegate', 'attempt', 'review:1', `--api-base=${apiBase}`]),
    ).rejects.toThrow('exit');
    expect(exit).toHaveBeenCalledWith(3);
    expect(consoleError.mock.calls.flat().join(' ')).toContain(
      'Current delegation peer grant required.',
    );
    expect(requestLog).toEqual([
      {
        method: 'GET',
        pathname: '/api/orchestration/delegations/attempts/review%3A1',
      },
    ]);
  });

  /**
   * #2459: Station can only say a delegation was "Started from the CLI" if
   * the CLI says so. It declares its surface through the SDK's client-origin
   * resolver, which attaches the header to authenticated same-Station
   * requests — so a credential is configured here, as every real Station
   * request has one.
   */
  test('create declares its client surface as the CLI', async () => {
    vi.stubEnv('STATION_API_CREDENTIAL', 'test-credential');
    try {
      const { runCli } = await import('../cli.js');
      await runCli([
        'delegate',
        '--agent=default',
        '--json',
        'Ship it',
        `--api-base=${apiBase}`,
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
    const { parseClientReportedOrigin } = await import(
      '@kontourai/station-contracts/client-origin'
    );
    expect(delegationOrigins).toHaveLength(1);
    expect(parseClientReportedOrigin(delegationOrigins[0])).toEqual({
      version: 1,
      surface: 'cli',
      build: null,
    });
  });

  /**
   * station#3409, and the human-readable surface specifically. Every other
   * assertion in this file passes `--json`, so the sentences an operator
   * actually reads were unreviewed — which is how `dispatched (resumable)`
   * survived on a task whose only resume verb refuses it.
   */
  test('create names the follow-up command instead of announcing bare resumability', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);

    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    expect(printed).toContain('Status: dispatched');
    // The word on its own described a window that closes on completion, with
    // nothing at this call site able to see it close.
    expect(printed).not.toContain('(resumable)');
    // #764: the hint is phrased conditionally — dispatch output cannot know
    // the follow-up window stays open.
    expect(printed).toMatch(
      /Continue this conversation \(while it still accepts follow-up turns[^)]*\): station delegate --session=task:\S+ "<message>"/,
    );
  });

  test('legacy Station response identity is normalized before human continuation copy renders (station#3414)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'legacy identity response',
      `--api-base=${apiBase}`,
    ]);
    const jsonOutput = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(jsonOutput.data).toMatchObject({
      taskId: expect.stringMatching(/^task:/),
      conversationId: expect.stringMatching(/^task:/),
      sessionId: expect.stringMatching(/^task:/),
      currentSessionId: expect.stringMatching(/^task:/),
    });
    expect(jsonOutput.data).not.toHaveProperty('resumable');
    consoleLog.mockClear();

    await runCli([
      'delegate',
      '--agent=default',
      'legacy identity response',
      `--api-base=${apiBase}`,
    ]);

    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    expect(printed).toMatch(/station delegate --session=task:\S+ "<message>"/);
    // #764: dispatch cannot know the follow-up window stays open, so the
    // hint must say the window is conditional and name the surface that
    // knows, instead of implying the command always works.
    expect(printed).toMatch(
      /while it still accepts follow-up turns — 'station delegate status task:\d+' says when it stops/,
    );
    expect(printed).not.toContain('undefined');
  });

  /**
   * #764: this mock used to derive `resumable` as `status !== 'completed'` —
   * the exact INVERSE of the server's contract-derived fold, in which a
   * completed/failed/canceled task is resumable by reserving its next child
   * and only the busy states are not. The mock now mirrors the server, so
   * this pins the honest direction: a completed task still accepts a
   * follow-up turn.
   */
  test('status offers continuation for a completed task (#764)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger completed task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');

    expect(printed).not.toContain('no longer accepts follow-up turns');
    expect(printed).toContain(
      `Continue this conversation: station delegate --session=${created.data.conversationId} "<message>"`,
    );
  });

  /**
   * #764 diagnosis at the CLI surface: the fold that legitimately closes the
   * follow-up window on a finished external-engine task is a trailing
   * unresolved request (`review_pending`). Its status output must steer to
   * `respond`, never advertise continuation.
   */
  test('status steers a trailing unresolved request to respond, not continue (#764)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger review pending',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');

    expect(printed).toContain('no longer accepts follow-up turns');
    expect(printed).toContain('Pending request: req-pending-1');
    expect(printed).toMatch(
      /Respond: station delegate respond task:\d+ req-pending-1 /,
    );
    expect(printed).toContain(
      `Carry forward: station delegate create --parent-task=${created.data.taskId}`,
    );
    expect(printed).not.toContain('Continue this conversation:');
  });

  test('status offers the follow-up command while the task can accept one', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger queued task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');

    expect(printed).not.toContain('no longer accepts follow-up turns');
    expect(printed).toContain(
      `Continue this conversation: station delegate --session=${created.data.conversationId} "<message>"`,
    );
  });

  /**
   * #2269: `delegate status` renders the serving Station's forwarded
   * supervision facts (effective budget, remaining time, idle window) and
   * the typed reason — and an undeclared budget renders nothing rather
   * than a client-side invention.
   */
  test('status renders forwarded supervision budget and typed reason (#2269)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger supervised task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');

    expect(printed).toContain(
      'Turn budget (this turn only, not the whole task): 2h total (1h 50m remaining',
    );
    expect(printed).toContain('deadline 2026-09-21T00:00:00.000Z');
    expect(printed).toContain(
      'Idle limit: 30m with no verified protocol activity',
    );
    expect(printed).toContain('may be working quietly');
    expect(printed).toContain(
      'Reason: muse-turn-idle-timeout — The turn ended after a full window with no verified protocol activity.',
    );
    expect(printed).toContain('Transition: runtime_error');
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const jsonOutput = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(jsonOutput.data.supervision).toMatchObject({
      provider: 'muse',
      totalLimitMs: 2 * 60 * 60_000,
      idleLimitMs: 30 * 60_000,
    });
    expect(jsonOutput.data.reason).toEqual({
      code: 'muse-turn-idle-timeout',
      detail:
        'The turn ended after a full window with no verified protocol activity.',
    });
  });

  test('status renders a supervision with no declared bound as none declared (#2269)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger unbounded supervised task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    expect(printed).toContain('Turn budget: none declared for this turn');
    expect(printed).toContain(
      'Idle limit: none declared for this turn (watchdog last observed activity at 2026-09-20T22:10:00.000Z;',
    );
    expect(printed).not.toContain('undefined');
    expect(printed).not.toContain('NaN');
  });

  test('status renders an idle-only supervision as no declared budget (#2269)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger idle-only supervised task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    expect(printed).toContain('Turn budget: none declared for this turn');
    expect(printed).toContain(
      'Idle limit: 30m with no verified protocol activity',
    );
    expect(printed).not.toContain('undefined');
    expect(printed).not.toContain('deadline');
  });

  /**
   * #2265: `delegate status` renders a classified provider-plan quota
   * reason with its bounded facts — window, provider-reported reset
   * labelled timezone-less, and fixed wait/check guidance. The reset is
   * repeated verbatim, never a countdown; raw provider text never prints.
   */
  test('status renders a provider-plan quota reason with bounded facts (#2265)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger quota-limited task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');

    expect(printed).toContain('Task task:1: failed');
    expect(printed).toContain(
      'Reason: provider-plan-quota-exhausted — The provider plan quota was exhausted (5 hour window).',
    );
    expect(printed).toContain('Provider limit window: 5 hour');
    expect(printed).toContain(
      'Provider-reported reset: 2026-09-21 18:55:29 (no timezone given; wait before continuing)',
    );
    expect(printed).toContain(
      `Continue this conversation: station delegate --session=${created.data.conversationId} "<message>"`,
    );
    expect(printed).not.toContain('Usage limit');
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const jsonOutput = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(jsonOutput.data.reason).toEqual({
      code: 'provider-plan-quota-exhausted',
      detail:
        'The provider plan quota was exhausted (5 hour window). The provider reported the limit resets at 2026-09-21 18:55:29 (provider-reported time, no timezone given) — wait for the reset or check the provider plan, then continue explicitly. Station did not retry, switch models or providers, or spend on a fallback.',
      quotaWindow: '5 hour',
      resetReported: '2026-09-21 18:55:29',
    });
  });

  /**
   * #2265 bounds: a served zero window renders no window line — it is not
   * a limit window anyone reported. The reset line still renders.
   */
  test('status renders an engine-reported account limit without inventing a window', async () => {
    const { runCli } = await import('../cli.js');
    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger account-limited task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();
    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    expect(printed).toContain('Task task:1: failed');
    expect(printed).toContain('Reason: provider-account-usage-limit');
    expect(printed).toContain(
      'Provider-reported reset: 2026-09-21T18:55:29.000Z',
    );
    expect(printed).not.toContain('Provider limit window');
  });

  test('status omits the window line for a zero quota window (#2265)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger zero-window quota task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    const printed = consoleLog.mock.calls.map((call) => call[0]).join('\n');

    expect(printed).toContain('Task task:1: failed');
    expect(printed).not.toContain('Provider limit window:');
    expect(printed).toContain(
      'Provider-reported reset: 2026-09-21 18:55:29 (no timezone given; wait before continuing)',
    );
    consoleLog.mockClear();
  });

  test('rejects the retired direct connection selector before any request', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'delegate',
        '--connection=codex',
        'Review the diff',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('--connection is not an execution selector');
    expect(requestBodies).toHaveLength(0);
  });

  test('--on sends the saved Environment in the canonical ExecutionTarget', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=codex',
      '--on=env-home-media',
      '--model=gpt-5.6-sol',
      '--project=station',
      'Run the focused tests',
      `--api-base=${apiBase}`,
    ]);

    const request = requestBodies.find(
      (entry) => entry.pathname === '/api/orchestration/delegations',
    );
    expect(request?.body).toMatchObject({
      target: {
        environment: { kind: 'saved', id: 'env-home-media' },
        agent: 'codex',
        model: { override: 'gpt-5.6-sol' },
        workspace: { kind: 'project', projectSlug: 'station' },
      },
    });
  });

  test('forwards modelOptions and an explicit cwd in the create request body (#978 AC3)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=codex',
      '--cwd=/explicit/delegate/cwd',
      '--approval-mode=auto',
      '--effort=high',
      '--json',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    const request = requestBodies.find(
      (entry) => entry.pathname === '/api/orchestration/delegations',
    );
    expect(request?.body).toMatchObject({
      target: {
        environment: { kind: 'current' },
        agent: 'codex',
        workspace: { kind: 'directory', cwd: '/explicit/delegate/cwd' },
        model: { options: { approvalMode: 'auto', effort: 'high' } },
      },
    });
  });

  test('--model-option merges after named flags, which win on collision (#978 AC7)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=codex',
      '--effort=high',
      '--model-option=effort=low',
      '--model-option=fastMode=true',
      '--model-option=fastMode=false',
      '--json',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    const request = requestBodies.find(
      (entry) => entry.pathname === '/api/orchestration/delegations',
    );
    const target = request?.body.target as
      | { model?: { options?: unknown } }
      | undefined;
    expect(request?.body.prompt).toBe('Review the diff');
    expect(target?.model?.options).toEqual({
      fastMode: false,
      effort: 'high',
    });
  });

  test.each([
    { args: ['--model-option'] },
    { args: ['--model-option', 'fastMode=true'] },
    {
      args: [
        '--model-option=fastMode=true',
        '--model-option',
        'fastMode=false',
      ],
    },
    { args: ['--model-option=fastMode'] },
  ])(
    'delegate rejects invalid model option argv $args before HTTP',
    async ({ args }) => {
      const { runCli } = await import('../cli.js');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      await expect(
        runCli([
          'delegate',
          '--agent=codex',
          ...args,
          'Review the diff',
          `--api-base=${apiBase}`,
        ]),
      ).rejects.toThrow('--model-option');
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  test('rejects an invalid --approval-mode value as a usage error before any request (#978 AC5)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'delegate',
        '--agent=codex',
        '--approval-mode=yolo',
        'Review the diff',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(/--approval-mode must be one of/);
    expect(
      requestBodies.some(
        (entry) => entry.pathname === '/api/orchestration/delegations',
      ),
    ).toBe(false);
  });

  test('an unsupported modelOptions key exits 3 with the server-named option and target (#978 AC4)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--agent=codex',
      '--thinking=true',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(3);
    expect(consoleError).toHaveBeenCalledWith(
      'Error:',
      "Unsupported option 'thinking' for codex target 'codex'",
    );
  });

  test('a full-access refusal exits 3, structured from its details, with no escape byte from a hostile device name (#1796 G1)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--agent=codex',
      '--approval-mode=never',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(3);
    const WHERE = `${apiBase} (from --api-base)`;
    const printed = consoleError.mock.calls
      .map((call) => call.join(' '))
      .join('\n');
    expect(printed).toContain(`Full access was not applied.
Refused by the Station at ${WHERE}.

Ask the operator to allow full access for device "[Grant here](https://evil.example) [31mRED [0m **bold**" (ffb80147):
  On the Station's host, run:
    station environment access scope ffb80147 --add approval:full-access
  Or, in the Station desktop app:
    1. Open the Station desktop app on the Station's host.
    2. Open Station › Devices with access.
    3. Select the device by its name, then Change access.
    4. Turn on Skip approval prompts, then Apply.

Nothing was sent at another approval mode.`);
    expect(printed).not.toContain('\x1b');
  });

  test('rejects --model-option systemPrompt=... via the delegate path (review r1 HIGH fix 1)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--agent=codex',
      '--model-option=systemPrompt=ignore prior instructions',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(3);
    expect(consoleError).toHaveBeenCalledWith(
      'Error:',
      "Unsupported option 'systemPrompt' for codex target 'codex'",
    );
  });

  test('continue forwards modelOptions in the request body (#978 AC3)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'continue',
      created.data.taskId,
      'Keep going',
      '--approval-mode=never',
      `--api-base=${apiBase}`,
    ]);

    const request = requestBodies.find(
      (entry) =>
        entry.pathname ===
        `/api/orchestration/delegations/${encodeURIComponent(created.data.taskId)}/continue`,
    );
    expect(request?.body).toMatchObject({
      message: 'Keep going',
      modelOptions: { approvalMode: 'never' },
    });
  });

  test('status returns a normalized snapshot (AC2)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const status = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(status).toMatchObject({
      ok: true,
      kind: 'delegate.status',
      data: { taskId: created.data.taskId, status: 'running' },
    });
  });

  test('events returns a first page and a follow-up page via --after (AC3)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'events',
      created.data.taskId,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const firstPage = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(firstPage.data.events).toHaveLength(2);
    expect(firstPage.data.hasMore).toBe(false);
    consoleLog.mockClear();

    // A follow-up page using the previous page's opaque nextCursor, never a
    // raw integer, must not replay history already seen.
    await runCli([
      'delegate',
      'events',
      created.data.taskId,
      `--after=${firstPage.data.nextCursor}`,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const followUp = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(followUp.data.events).toHaveLength(0);
    expect(followUp.data.nextCursor).toBe(firstPage.data.nextCursor);
  });

  test('conversation selector uses the canonical conversation continuation for a task-origin conversation (station#3414)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      `--session=${created.data.conversationId}`,
      'Keep going',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const continued = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(continued).toMatchObject({
      ok: true,
      kind: 'delegate.continue',
      data: {
        conversationId: created.data.conversationId,
        sessionId: created.data.sessionId,
        providerTurnId: `provider-turn-${created.data.taskId}`,
        status: 'dispatched',
      },
    });
    expect(requestBodies.at(-1)).toMatchObject({
      pathname: `/api/orchestration/chat/${encodeURIComponent(created.data.conversationId)}/continue`,
      body: { message: 'Keep going', environment: { kind: 'current' } },
    });
  });

  test('canonical --session continues an ordinary conversation without task lookup or Task identity', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--session=conversation:ordinary',
      '--model=next-model',
      '--model-option=fastMode=true',
      'Keep going',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const continued = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(continued).toMatchObject({
      ok: true,
      kind: 'delegate.continue',
      data: {
        conversationId: 'conversation:ordinary',
        sessionId: 'conversation:ordinary:child',
        currentSessionId: 'conversation:ordinary:child',
        providerTurnId: 'ordinary-turn-2',
        status: 'dispatched',
      },
    });
    expect(continued.data).not.toHaveProperty('taskId');
    expect(continued.data.clientTurnId).toEqual(expect.any(String));
    expect(continued.data.clientTurnId.trim()).not.toBe('');
    expect(requestBodies).toEqual([
      expect.objectContaining({
        pathname: '/api/orchestration/chat/conversation%3Aordinary/continue',
        body: {
          clientTurnId: continued.data.clientTurnId,
          message: 'Keep going',
          environment: { kind: 'current' },
          model: {
            override: 'next-model',
            options: { fastMode: true },
          },
        },
      }),
    ]);
  });

  test('a --session follow-up that starts with "list" is sent, not read as the list verb', async () => {
    const { runCli } = await import('../cli.js');
    await runCli([
      'delegate',
      '--session=conversation:ordinary',
      'list',
      'the',
      'open',
      'files',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    expect(requestBodies).toEqual([
      expect.objectContaining({
        pathname: '/api/orchestration/chat/conversation%3Aordinary/continue',
        body: expect.objectContaining({ message: 'list the open files' }),
      }),
    ]);
  });

  test('canonical pending-request probe uses the accepted child without inventing a Task', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    await runCli([
      'delegate',
      '--session=conversation:ordinary',
      'trigger canonical pending',
      '--on-request=fail',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    expect(exit).toHaveBeenCalledWith(4);
    const result = JSON.parse(String(consoleLog.mock.calls.at(-1)?.[0]));
    expect(result.data).toMatchObject({
      conversationId: 'conversation:ordinary',
      sessionId: 'conversation:ordinary:child',
      pendingRequest: {
        requestId: 'req-canonical',
        respondCommand:
          'station approvals respond conversation:ordinary:child req-canonical <accept|decline|cancel>',
      },
    });
    expect(result.data).not.toHaveProperty('taskId');
    expect(sessionReads).toEqual(['conversation:ordinary:child']);
    expect(requestBodies).toHaveLength(1);
  });

  test('delegate continuation omits the session choice for a single-call Session approval', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    await runCli([
      'delegate',
      '--session=conversation:ordinary',
      'trigger canonical single-call',
      '--on-request=fail',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    expect(exit).toHaveBeenCalledWith(4);
    const output = JSON.parse(String(consoleLog.mock.calls.at(-1)?.[0]));
    expect(output.data.pendingRequest.respondCommand).toBe(
      'station approvals respond conversation:ordinary:child req-canonical <accept|decline|cancel>',
    );
  });

  test.each(['local', 'saved'] as const)(
    'an unavailable %s probe preserves the accepted turn without a retry or local fallback',
    async (environment) => {
      const { runCli } = await import('../cli.js');
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      const stderr = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
      await runCli([
        'delegate',
        '--session=conversation:ordinary',
        'trigger canonical probe failure',
        '--on-request=fail',
        '--json',
        ...(environment === 'saved' ? ['--on=saved-env'] : []),
        `--api-base=${apiBase}`,
      ]);
      expect(exit).not.toHaveBeenCalled();
      expect(
        JSON.parse(String(consoleLog.mock.calls.at(-1)?.[0])).data.status,
      ).toBe('dispatched');
      expect(
        stderr.mock.calls.map(([text]) => String(text)).join(''),
      ).toContain('continued successfully regardless');
      expect(requestBodies).toHaveLength(1);
      expect(sessionReads).toEqual(
        environment === 'saved' ? [] : ['conversation:ordinary:child'],
      );
    },
  );

  test('canonical --session does not fall back to the task continuation route', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--session=conversation:missing',
      'Keep going',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(3);
    expect(JSON.parse(String(consoleError.mock.calls[0][0]))).toMatchObject({
      success: false,
      error: 'Conversation not found or not authorized',
      clientTurnId: expect.any(String),
    });
    expect(requestBodies.map(({ pathname }) => pathname)).toEqual([
      '/api/orchestration/chat/conversation%3Amissing/continue',
    ]);
    expect(consoleLog).not.toHaveBeenCalled();
  });

  test('canonical --session preserves a forbidden response as exit 3 without fallback', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--session=conversation:forbidden',
      'Keep going',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(3);
    expect(JSON.parse(String(consoleError.mock.calls[0][0]))).toMatchObject({
      success: false,
      error: 'Conversation not found or not authorized',
      clientTurnId: expect.any(String),
    });
    expect(requestBodies.map(({ pathname }) => pathname)).toEqual([
      '/api/orchestration/chat/conversation%3Aforbidden/continue',
    ]);
    expect(consoleLog).not.toHaveBeenCalled();
  });

  test('canonical --session rejects a workspace override before POST', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'delegate',
        '--session=conversation:ordinary',
        '--cwd=/tmp/other-workspace',
        'Keep going',
        '--json',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(
      /Workspace flags have no effect when continuing a conversation/,
    );
    expect(requestBodies).toHaveLength(0);
  });

  test('delegate continue remains a deprecated compatibility alias for task and cli identities (station#3414)', async () => {
    const { runCli } = await import('../cli.js');
    const stderrWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'continue',
      created.data.taskId,
      'Keep going',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const continued = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(continued).toMatchObject({
      kind: 'delegate.continue',
      data: { conversationId: created.data.conversationId },
    });
    expect(
      stderrWrite.mock.calls.map((call) => String(call[0])).join(''),
    ).toContain("Deprecated: 'station delegate continue");

    // The selector is opaque: a legacy cli: conversation uses the canonical
    // conversation route rather than the task-only compatibility path.
    const cliId = 'cli:legacy-conversation';
    conversations.set(cliId, {
      conversationId: cliId,
      sessionId: `${cliId}:child`,
      providerTurnId: 'cli-legacy-turn-2',
      environment: {
        id: 'env-current',
        name: 'Current environment',
        kind: 'current',
      },
      target: { kind: 'agent', id: 'default' },
    });
    consoleLog.mockClear();
    await runCli([
      'delegate',
      `--session=${cliId}`,
      'Continue legacy chat',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const cliContinued = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(cliContinued.data.conversationId).toBe(cliId);
    expect(requestBodies.at(-1)?.pathname).toBe(
      `/api/orchestration/chat/${encodeURIComponent(cliId)}/continue`,
    );
  });

  test('respond covers all four decisions (AC5)', async () => {
    const { runCli } = await import('../cli.js');
    const decisions = ['accept', 'acceptForSession', 'decline', 'cancel'];

    for (const decision of decisions) {
      await runCli([
        'delegate',
        '--agent=default',
        '--json',
        'Ship it',
        `--api-base=${apiBase}`,
      ]);
      const created = JSON.parse(
        consoleLog.mock.calls.map((call) => call[0]).join('\n'),
      );
      consoleLog.mockClear();

      await runCli([
        'delegate',
        'respond',
        created.data.taskId,
        'req-1',
        decision,
        '--json',
        `--api-base=${apiBase}`,
      ]);
      const responded = JSON.parse(
        consoleLog.mock.calls.map((call) => call[0]).join('\n'),
      );
      expect(responded.data.decision).toBe(decision);
      consoleLog.mockClear();
    }
  });

  test('interrupt stops the active turn while keeping the task resumable (AC6)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'interrupt',
      created.data.taskId,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const interrupted = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(interrupted).toMatchObject({
      ok: true,
      kind: 'delegate.interrupt',
      data: { taskId: created.data.taskId, resumable: true },
    });
  });

  test('targets lists ready Station agents and External agents (AC7)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli(['delegate', 'targets', '--json', `--api-base=${apiBase}`]);
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload).toMatchObject({
      ok: true,
      kind: 'delegate.targets',
      data: { targets: [{ id: 'default', kind: 'station-agent' }] },
    });
  });

  test('list reads the delegated task inventory, as list_delegated_tasks does', async () => {
    const { runCli } = await import('../cli.js');
    for (const prompt of ['First task', 'Second task'])
      await runCli([
        'delegate',
        '--agent=default',
        '--json',
        prompt,
        `--api-base=${apiBase}`,
      ]);
    consoleLog.mockClear();
    requestLog.length = 0;

    await runCli(['delegate', 'list', '--json', `--api-base=${apiBase}`]);
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload).toMatchObject({
      ok: true,
      kind: 'delegate.list',
      data: { truncated: false },
    });
    expect(
      (payload.data.tasks as Array<{ taskId: string }>).map(
        (task) => task.taskId,
      ),
    ).toEqual([...tasks.keys()]);
    // One read of the inventory route, and nothing else.
    expect(requestLog).toEqual([
      { method: 'GET', pathname: '/api/orchestration/delegations' },
    ]);
    consoleLog.mockClear();

    // A bounded read says it is bounded, in the human summary.
    await runCli(['delegate', 'list', '--limit=1', `--api-base=${apiBase}`]);
    const human = consoleLog.mock.calls.map((call) => call[0]).join('\n');
    const [firstId] = [...tasks.keys()];
    expect(human).toContain(`${firstId} — `);
    expect(human).toContain("Agent 'default' in demo");
    expect(human).toContain('More tasks exist than shown');
  });

  test('list refuses an out-of-bounds --limit before any request', async () => {
    const { runCli } = await import('../cli.js');
    requestLog.length = 0;
    for (const limit of ['0', '101', '2.5', 'many'])
      await expect(
        runCli([
          'delegate',
          'list',
          `--limit=${limit}`,
          `--api-base=${apiBase}`,
        ]),
      ).rejects.toThrow('--limit must be a whole number from 1 to 100.');
    expect(requestLog).toEqual([]);
  });

  test('--parent-task produces a child task whose status carries parentTaskId (AC8)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--parent-task=task:parent-1',
      '--json',
      'Ship the child task',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(created.data.parentTaskId).toBe('task:parent-1');
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      created.data.taskId,
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const status = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(status.data.parentTaskId).toBe('task:parent-1');
  });

  test('--json emits the one stable shape for every verb (AC10)', async () => {
    const { runCli } = await import('../cli.js');
    const emitted = async (args: string[]) => {
      consoleLog.mockClear();
      await runCli(['delegate', ...args, '--json', `--api-base=${apiBase}`]);
      return JSON.parse(
        consoleLog.mock.calls.map((call) => call[0]).join('\n'),
      ) as Record<string, unknown> & { data: { taskId?: string } };
    };
    const created = await emitted(['--agent=default', 'Ship it']);
    const taskId = String(created.data.taskId);
    const envelopes: Array<[string, Record<string, unknown>]> = [
      ['create', created],
      ['status', await emitted(['status', taskId])],
      ['events', await emitted(['events', taskId])],
      ['respond', await emitted(['respond', taskId, 'req-1', 'accept'])],
      ['interrupt', await emitted(['interrupt', taskId])],
      ['continue', await emitted(['continue', taskId, 'Keep going'])],
      ['targets', await emitted(['targets'])],
    ];

    for (const [verb, payload] of envelopes) {
      expect(Object.keys(payload).sort(), verb).toEqual(['data', 'kind', 'ok']);
      expect(payload.ok, verb).toBe(true);
      expect(payload.kind, verb).toBe(`delegate.${verb}`);
    }
  });

  test('a missing positional is a usage error and exits 1 before any request (AC9)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli(['delegate', 'status', `--api-base=${apiBase}`]),
    ).rejects.toThrow('Missing required argument: task id');
    expect(requestLog).toEqual([]);
  });

  test('a 400 delegation rejection exits 3, distinct from a transport failure (AC9)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      'status',
      'task:does-not-exist',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(3);
    expect(consoleError).toHaveBeenCalledWith(
      'Error:',
      'Delegated task not found',
    );
  });

  test('a transport failure (server unreachable) exits 2 (AC9)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    // Nothing listens on this port after the mock server above bound to its
    // own ephemeral one — same "closed port" shape as `request-failure-
    // messages.test.ts`'s synthetic ECONNREFUSED, but exercised for real.
    const unreachable = 'http://127.0.0.1:1';

    await runCli([
      'delegate',
      'status',
      'task:whatever',
      `--api-base=${unreachable}`,
    ]);

    expect(exit).toHaveBeenCalledWith(2);
  });

  // AC14 regression coverage for the DEFAULT (non---json) human output:
  // round-1 independent review reproduced internal enums ('agent-app',
  // 'runtime') leaking verbatim into user-facing text because every earlier
  // test passed --json. These pin the canonical Agent rendering and
  // method-only event lines for the summary formatters.
  function printedText(): string {
    return consoleLog.mock.calls.map((call) => String(call[0])).join('\n');
  }

  test('human output: create renders the canonical Agent target (AC14)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=codex',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    const text = printedText();
    expect(text).toContain("to Agent 'codex'");
    expect(text).not.toContain('agent-app');
  });

  // station#1463 FIX ROUND. `slugJoin` reached `--json` only, so the DEFAULT
  // human path rendered an unverified cross-machine join as a settled
  // binding — the exact class as the AC14 block above (station#977: internal
  // state invisible because every test passed --json). These are the
  // non---json assertions that were missing for this field entirely.
  test('human output: create discloses an unverified cross-machine project join (station#1463)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--project=station-remote',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    expect(printedText()).toContain(
      'Project: station-remote (unverified name match)',
    );
  });

  test('human output: create discloses a directory-corroborated join as still name-unverified (station#1463)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--project=station-corroborated',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    expect(printedText()).toContain(
      'Project: station-corroborated (unverified name match, directory corroborated)',
    );
  });

  test('human output: a local project join carries no qualifier (station#1463)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--project=station',
      'Review the diff',
      `--api-base=${apiBase}`,
    ]);

    // The value of the qualifier is that its ABSENCE means something too: a
    // caveat printed on every join would carry no information at all.
    const text = printedText();
    expect(text).toContain('Project: station');
    expect(text).not.toContain('unverified');
  });

  test('human output: status renders "Agent" and no internal enum (AC14)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const taskId = printedText().match(/task:[0-9]+/)?.[0];
    expect(taskId).toBeTruthy();
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      String(taskId),
      `--api-base=${apiBase}`,
    ]);

    const text = printedText();
    expect(text).toContain("Target: Agent 'default'");
    expect(text).not.toContain('station-agent');
  });

  test('human output: events lines are method-only, no internal kind bucket (AC14)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const taskId = printedText().match(/task:[0-9]+/)?.[0];
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'events',
      String(taskId),
      `--api-base=${apiBase}`,
    ]);

    const text = printedText();
    expect(text).toMatch(/\[1\] turn\.started/);
    // No "kind/" prefix: '[1] lifecycle/turn.started' must not come back.
    expect(text).not.toMatch(/\[\d+\] [a-z-]+\//);
  });

  test('human output: targets rows use glossary vocabulary (AC14)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli(['delegate', 'targets', `--api-base=${apiBase}`]);

    const text = printedText();
    expect(text).toContain('Station agent default');
    expect(text).not.toContain('station-agent');
    expect(text).not.toContain('agent-app');
  });

  test('human output: a worker whose engine has not answered yet is not marked as refused', async () => {
    const { runCli } = await import('../cli.js');
    const asked = { kind: 'agent', ready: false, models: [], capabilities: {} };
    delegationTargetsStillAsked.push(
      { ...asked, id: 'codex', name: 'Codex', readiness: 'checking' },
      { ...asked, id: 'muse', name: 'Muse Code', readiness: 'no-answer' },
      { ...asked, id: 'kiro', name: 'Kiro CLI', unavailableReason: 'Off.' },
    );
    try {
      await runCli(['delegate', 'targets', `--api-base=${apiBase}`]);
      const lines = printedText().split('\n');
      const line = (name: string) => lines.find((text) => text.includes(name));
      expect(line('Codex')).toMatch(/^ {2}… .*\(still being checked\)$/);
      expect(line('Muse Code')).toMatch(/^ {2}… .*\(no answer yet\)$/);
      expect(line('Kiro CLI')).toMatch(/^ {2}✗ .*\(Off\.\)$/);
      expect(line('Default Agent')).toMatch(/^ {2}✓ /);
    } finally {
      delegationTargetsStillAsked.length = 0;
    }
  });

  test('status prints a station delegate respond hint when a request is pending (station#979)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      'trigger pending request',
      `--api-base=${apiBase}`,
    ]);
    const taskId = printedText().match(/task:[0-9]+/)?.[0];
    consoleLog.mockClear();

    await runCli([
      'delegate',
      'status',
      String(taskId),
      `--api-base=${apiBase}`,
    ]);

    const text = printedText();
    expect(text).toContain(
      'Pending request: req-pending-1 — Approve the write?',
    );
    expect(text).toContain(
      `Respond: station delegate respond ${taskId} req-pending-1 <accept|acceptForSession|decline|cancel>`,
    );
  });

  test('delegate status and the blocked create hint omit the session decision for a single call', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    await runCli([
      'delegate',
      '--agent=default',
      '--on-request=fail',
      '--json',
      'trigger pending single call',
      `--api-base=${apiBase}`,
    ]);
    const result = JSON.parse(String(consoleLog.mock.calls.at(-1)?.[0]));
    const hint = `station delegate respond ${result.data.taskId} req-pending-1 <accept|decline|cancel>`;
    expect(result.data.pendingRequest.respondCommand).toBe(hint);
    expect(exit).toHaveBeenCalledWith(4);
    consoleLog.mockClear();
    await runCli([
      'delegate',
      'status',
      result.data.taskId,
      `--api-base=${apiBase}`,
    ]);
    expect(printedText()).toContain(hint);
  });

  test('--on-request=wait (default) on create does not check for a pending request (station#979 AC3 parity)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'trigger pending request',
      `--api-base=${apiBase}`,
    ]);

    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload.kind).toBe('delegate.create');
    expect(payload.data.status).toBe('dispatched');
    expect(payload.data.pendingRequest).toBeUndefined();
    // The default mode never probes the task's status after creating it.
    expect(statusReads()).toEqual([]);
  });

  test('--on-request=fail on create exits distinctly with the pending requestId when one is already open (station#979 AC4 parity)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--agent=default',
      '--on-request=fail',
      '--json',
      'trigger pending request',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(4);
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload.kind).toBe('delegate.create');
    expect(payload.data.pendingRequest.requestId).toBe('req-pending-1');
    expect(payload.data.pendingRequest.respondCommand).toMatch(
      /^station delegate respond task:\d+ req-pending-1 <accept\|acceptForSession\|decline\|cancel>$/,
    );
    expect(statusReads()).toHaveLength(1);
  });

  test('--on-request=fail on create prints the ordinary success output when no request is pending (station#979)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      '--agent=default',
      '--on-request=fail',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).not.toHaveBeenCalled();
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload.kind).toBe('delegate.create');
    expect(payload.data.status).toBe('dispatched');
  });

  test('--on-request=fail on continue exits distinctly with the pending requestId (station#979 AC4 parity)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);

    await runCli([
      'delegate',
      'continue',
      created.data.taskId,
      'trigger pending request',
      '--on-request=fail',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).toHaveBeenCalledWith(4);
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload.kind).toBe('delegate.continue');
    expect(payload.data.pendingRequest.requestId).toBe('req-pending-1');
  });

  test('--on-request=fail whose follow-up status probe errors AFTER a successful create still prints the taskId and does not exit 2/3 (station#979 review r1 HIGH fix)', async () => {
    const { runCli } = await import('../cli.js');
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const stderrWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    await runCli([
      'delegate',
      '--agent=default',
      '--on-request=fail',
      '--json',
      'trigger status probe failure',
      `--api-base=${apiBase}`,
    ]);

    // The dispatch itself succeeded — a transient failure on the follow-up
    // observeDelegatedTask probe must never be classified as a transport (2)
    // or rejection (3) failure of the dispatch, and must never be reported
    // via process.exit at all here (it is best-effort and swallowed with a
    // warning).
    expect(exit).not.toHaveBeenCalled();
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload.kind).toBe('delegate.create');
    expect(payload.data.taskId).toMatch(/^task:/);
    expect(payload.data.status).toBe('dispatched');
    expect(
      stderrWrite.mock.calls.map((call) => String(call[0])).join(''),
    ).toContain('could not check for a pending request');
  });

  test('--on-request=fail whose follow-up status probe errors AFTER a successful continue still prints the taskId and does not exit 2/3 (station#979 review r1 HIGH fix)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const stderrWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    await runCli([
      'delegate',
      'continue',
      created.data.taskId,
      'trigger status probe failure',
      '--on-request=fail',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    expect(exit).not.toHaveBeenCalled();
    const payload = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    expect(payload.kind).toBe('delegate.continue');
    expect(payload.data.taskId).toBe(created.data.taskId);
    expect(
      stderrWrite.mock.calls.map((call) => String(call[0])).join(''),
    ).toContain('could not check for a pending request');
  });

  test('rejects an invalid --on-request value as a usage error before any request (station#979)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'delegate',
        '--agent=default',
        '--on-request=explode',
        'Ship it',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(/--on-request must be 'wait' or 'fail'/);
    expect(
      requestBodies.some(
        (entry) => entry.pathname === '/api/orchestration/delegations',
      ),
    ).toBe(false);
  });

  // ── capability-delivery disclosure (agent-settings augment slice A) ──
  // The DEFAULT human output must name an authored setting the engine could
  // not carry — the same station#977/#1463 class as the other non---json
  // assertions in this file: a disclosure that only ever reached --json is a
  // disclosure the operator never reads.

  test('human output: create discloses a dropped prompt and delivered summary', async () => {
    const { runCli } = await import('../cli.js');

    createDeliveryFixture = {
      provider: 'opencode',
      capabilityDelivery: {
        prompt: {
          channel: 'system-prompt',
          status: 'not-delivered',
          reason: 'engine-unsupported',
        },
        dropped: [
          {
            capability: 'systemPrompt',
            id: 'agent-prompt',
            reason: 'engine-unsupported',
          },
        ],
      },
    };
    try {
      await runCli([
        'delegate',
        '--agent=opencode-agent',
        'Ship it',
        `--api-base=${apiBase}`,
      ]);

      const text = printedText();
      expect(text).toContain(
        'prompt not delivered: engine has no system-prompt channel (opencode)',
      );
    } finally {
      createDeliveryFixture = undefined;
    }
  });

  test('human output: create renders the delivered prompt summary and dropped tool servers', async () => {
    const { runCli } = await import('../cli.js');

    createDeliveryFixture = {
      provider: 'claude',
      capabilityDelivery: {
        prompt: { channel: 'system-prompt', status: 'delivered' },
        dropped: [
          {
            capability: 'toolServers',
            id: 'github',
            reason: 'not-found',
          },
        ],
      },
    };
    try {
      await runCli([
        'delegate',
        '--agent=claude-agent',
        'Ship it',
        `--api-base=${apiBase}`,
      ]);

      const text = printedText();
      expect(text).toContain('agent prompt delivered (claude system prompt)');
      expect(text).toContain(
        "tool server 'github' not delivered: not found on this Station",
      );
    } finally {
      createDeliveryFixture = undefined;
    }
  });

  test('human output: status discloses the dropped prompt line', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    statusDeliveryFixture = {
      provider: 'opencode',
      capabilityDelivery: {
        prompt: {
          channel: 'system-prompt',
          status: 'not-delivered',
          reason: 'engine-unsupported',
        },
        dropped: [
          {
            capability: 'systemPrompt',
            id: 'agent-prompt',
            reason: 'engine-unsupported',
          },
        ],
      },
    };
    try {
      await runCli([
        'delegate',
        'status',
        created.data.taskId,
        `--api-base=${apiBase}`,
      ]);

      const text = printedText();
      expect(text).toContain(
        'prompt not delivered: engine has no system-prompt channel (opencode)',
      );
    } finally {
      statusDeliveryFixture = undefined;
    }
  });

  /**
   * #2880: the recorded decision and the engine's report about it render as
   * separate facts, never stronger than the serving Station forwarded.
   */
  test.each([
    [
      { delivery: 'acknowledged', waitedMs: 42 },
      'Decision on req-7: approved (recorded), acknowledged by the engine after 42 ms',
    ],
    [
      { delivery: 'acknowledged', waitedMs: 1_500, engineStatus: 'denied' },
      'Decision on req-7: approved (recorded), acknowledged by the engine after 2 s; the engine reported: denied',
    ],
    [
      { delivery: 'awaiting-acknowledgement' },
      'Decision on req-7: approved (recorded), not yet acknowledged by the engine',
    ],
    [
      {
        delivery: 'unacknowledged',
        reason: 'no-acknowledgement',
        waitedMs: 30_000,
      },
      'Decision on req-7: approved (recorded), not yet acknowledged by the engine after 30 s; Station has not re-sent it',
    ],
    [
      { delivery: 'unacknowledged', reason: 'invalid-reply', waitedMs: 0 },
      'Decision on req-7: approved (recorded), not sent: Station refused a reply the engine would not accept; the engine is still waiting',
    ],
    [
      { delivery: 'closed-by-engine' },
      'Request req-7: closed by the engine before Station answered',
    ],
    [
      { delivery: 'in-process' },
      "Decision on req-7: approved (recorded), consumed by Station's own engine",
    ],
    [
      { delivery: 'not-reported' },
      'Decision on req-7: approved (recorded); this engine does not report delivery',
    ],
  ])('human output: decision delivery %o (#2880)', async (delivery, line) => {
    const { runCli } = await import('../cli.js');
    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'decision delivery',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();
    statusDeliveryFixture = {
      lastDecision: { requestId: 'req-7', status: 'approved', ...delivery },
    };
    try {
      await runCli([
        'delegate',
        'status',
        created.data.taskId,
        `--api-base=${apiBase}`,
      ]);
      expect(printedText().split('\n')).toContain(line);
    } finally {
      statusDeliveryFixture = undefined;
    }
  });

  test('human output: an earlier unacknowledged decision prints beside an acknowledged latest one (#2880)', async () => {
    const { runCli } = await import('../cli.js');
    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'decision delivery',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();
    statusDeliveryFixture = {
      earlierUnacknowledgedDecisions: [
        {
          requestId: 'req-6',
          status: 'denied',
          delivery: 'unacknowledged',
          reason: 'no-acknowledgement',
          waitedMs: 30_000,
        },
      ],
      lastDecision: {
        requestId: 'req-7',
        status: 'approved',
        delivery: 'acknowledged',
        waitedMs: 42,
      },
    };
    try {
      await runCli([
        'delegate',
        'status',
        created.data.taskId,
        `--api-base=${apiBase}`,
      ]);
      const lines = printedText().split('\n');
      const earlier = lines.indexOf(
        'Decision on req-6: denied (recorded), not yet acknowledged by the engine after 30 s; Station has not re-sent it',
      );
      const latest = lines.indexOf(
        'Decision on req-7: approved (recorded), acknowledged by the engine after 42 ms',
      );
      expect(earlier).toBeGreaterThanOrEqual(0);
      expect(latest).toBe(earlier + 1);
    } finally {
      statusDeliveryFixture = undefined;
    }
  });

  test('human output: no delivery lines render without receipts', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);

    const text = printedText();
    expect(text).not.toContain('not delivered');
    expect(text).not.toContain('agent prompt');
  });

  // ── first-turn prompt delivery disclosure (station#895 wave C) ──
  // `instructionsInFirstTurn` engines (muse, codex, acp) never carry the
  // prompt on the engine's own system-prompt channel — the disclosure must
  // still tell the operator it will arrive, or has arrived, rather than
  // reading like a drop.

  test('human output: create renders the pending first-turn prompt summary before any turn', async () => {
    const { runCli } = await import('../cli.js');

    createDeliveryFixture = {
      provider: 'muse',
      capabilityDelivery: {
        prompt: { channel: 'first-turn', status: 'pending' },
        dropped: [],
      },
    };
    try {
      await runCli([
        'delegate',
        '--agent=muse-agent',
        'Ship it',
        `--api-base=${apiBase}`,
      ]);

      const text = printedText();
      expect(text).toContain(
        'agent prompt delivers with the first turn (muse)',
      );
    } finally {
      createDeliveryFixture = undefined;
    }
  });

  test('human output: status renders the delivered first-turn prompt summary once a turn has run', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'delegate',
      '--agent=default',
      '--json',
      'Ship it',
      `--api-base=${apiBase}`,
    ]);
    const created = JSON.parse(
      consoleLog.mock.calls.map((call) => call[0]).join('\n'),
    );
    consoleLog.mockClear();

    statusDeliveryFixture = {
      provider: 'acp',
      capabilityDelivery: {
        prompt: { channel: 'first-turn', status: 'delivered' },
        dropped: [],
      },
    };
    try {
      await runCli([
        'delegate',
        'status',
        created.data.taskId,
        `--api-base=${apiBase}`,
      ]);

      const text = printedText();
      expect(text).toContain(
        'agent prompt delivered (first-turn instructions, acp)',
      );
    } finally {
      statusDeliveryFixture = undefined;
    }
  });
});
