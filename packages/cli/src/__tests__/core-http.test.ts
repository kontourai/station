import { constants } from 'node:buffer';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { restoreApprovalDecisions } from '../../../../src-server/services/orchestration/approval-choices.js';
import { describeApiError, streamSse } from '../commands/core-api.js';
import {
  getProfileCredentialStore,
  setProfileCredentialStore,
} from '../commands/profile-credentials.js';
import { upsertProfile } from '../commands/profile-store.js';
import { consumeSseFrames } from '../commands/session-client.js';
import { readBody } from './helpers/http-test-helpers.js';

// Node freezes the real constants. Give these tests a local copy for small limits.
vi.mock(import('node:buffer'), async (importOriginal) => {
  const buffer = await importOriginal();
  return { ...buffer, constants: { ...buffer.constants } };
});

function publishFixtureEvent(event: Record<string, unknown>) {
  if (event.method !== 'request.opened') return event;
  return restoreApprovalDecisions(event as unknown as RequestOpenedEvent);
}

const defaultWireDecisions = [
  expect.objectContaining({ decision: 'accept' }),
  expect.objectContaining({ decision: 'acceptForSession' }),
  expect.objectContaining({ decision: 'decline' }),
  expect.objectContaining({ decision: 'cancel' }),
];

type AgentRecord = {
  slug: string;
  name: string;
  prompt?: string;
  execution?: { agentConnectionId?: string };
  /**
   * station#977: the enriched `/api/agents` payload's engine identity for a
   * persisted agent bound to a runtime connection ('station' for Station's
   * own engine, otherwise the engine's canonical id, e.g. 'claude-code' /
   * 'codex' / 'acp') — see `enriched-agents.ts`'s `buildAgentPayload`.
   */
  engineId?: string;
};
type ProjectRecord = { slug: string; name: string; workingDirectory?: string };
type SkillRecord = { name: string; body: string };
type ConversationRecord = {
  id: string;
  resourceId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};
type ConnectionRecord = {
  id: string;
  kind: string;
  type: string;
  name: string;
  enabled: boolean;
  capabilities: string[];
  config: Record<string, unknown>;
  status: string;
  prerequisites: unknown[];
};

const defaultConnections = (): ConnectionRecord[] => [
  {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    capabilities: ['agent-runtime', 'resume'],
    config: { provider: 'claude', engineId: 'claude-code' },
    status: 'ready',
    prerequisites: [],
  },
  {
    id: 'codex',
    kind: 'agent',
    type: 'codex',
    name: 'Codex',
    enabled: true,
    capabilities: ['agent-runtime', 'resume'],
    config: { provider: 'codex', engineId: 'codex' },
    status: 'ready',
    prerequisites: [],
  },
  {
    id: 'kiro',
    kind: 'agent',
    type: 'acp',
    name: 'Kiro',
    enabled: true,
    capabilities: ['agent-runtime', 'acp', 'resume'],
    config: { engineId: 'kiro' },
    status: 'ready',
    prerequisites: [],
  },
  {
    id: 'custom-box',
    kind: 'agent',
    type: 'custom',
    name: 'Custom runtime',
    enabled: true,
    capabilities: ['agent-runtime'],
    config: { provider: 'custom-provider', engineId: 'custom' },
    status: 'ready',
    prerequisites: [],
  },
];

const defaultAgents = (): AgentRecord[] => [
  { slug: 'station', name: 'Station', prompt: 'Be helpful.' },
  { slug: 'custom-agent', name: 'Custom agent', prompt: 'Be helpful.' },
  {
    slug: 'claude',
    name: 'Claude Code',
    execution: { agentConnectionId: 'claude' },
    engineId: 'claude-code',
  },
  {
    slug: 'codex',
    name: 'Codex',
    execution: { agentConnectionId: 'codex' },
    engineId: 'codex',
  },
  {
    slug: 'kiro',
    name: 'Kiro',
    execution: { agentConnectionId: 'kiro' },
    engineId: 'kiro',
  },
  {
    slug: 'custom-box',
    name: 'Custom runtime',
    execution: { agentConnectionId: 'custom-box' },
    engineId: 'custom',
  },
];

describe('CLI core commands over HTTP', () => {
  const makeTempDir = trackTempDirs();
  const executableCleanups: Array<() => Promise<void>> = [];
  let server: ReturnType<typeof createServer>;
  let apiBase = '';
  let stdoutWrite: MockInstance;
  let _consoleLog: MockInstance;
  const orchestrationCommands: Array<Record<string, unknown>> = [];
  const chatRequests: Array<{
    path: string;
    message: string;
    conversationId?: string;
    clientTurnId?: string;
  }> = [];
  const lostChatTargets: unknown[] = [];
  const chatRequestEvents: Array<Record<string, unknown>> = [];
  const authorizationHeaders: Array<string | undefined> = [];
  // Populated per-`beforeEach` below. Lets a test assert the *client*
  // actually tore down its SSE connection (rather than the mock server
  // ending the response itself) — see the scripted `/api/orchestration/
  // events` branch's comment for why this matters (#165 iteration-2
  // code-review HIGH fix).
  let waitForWatchStreamClose: (threadId: string) => Promise<void>;
  // The plain (non-`--watch`, non-`threadId`-scoped) `/api/orchestration/
  // events` fetch carries no `threadId` query param
  // (the real route multiplexes every thread; the client filters
  // client-side), and is content-agnostic until the mock server actually
  // knows which thread's turn to simulate completing. Rather than guessing
  // that timing with a fixed `setTimeout` (racy — the canonical execution
  // request can itself take longer than a short fixed delay
  // depending on machine load, as a hang while developing this mock
  // discovered), the handler below stores the still-open response and the
  // canonical chat handler writes the synthetic
  // `content.text-delta`/`turn.completed` events directly from the request
  // that determines the thread id — deterministic
  // regardless of a fresh, never-loaded thread id (#184) or the pre-seeded
  // `'runtime-thread'`.
  let pendingChatEventsResponse: import('node:http').ServerResponse | null =
    null;
  // Resolves when the client tears down the plain (non-scripted) chat event
  // stream. Lets a test prove chat's `finally` aborts its SSE reader
  // on every exit path — including a canonical endpoint rejection — instead of leaking
  // the open socket and hanging the CLI forever (#chat).
  let chatEventsClosed: Promise<void>;
  let resolveChatEventsClosed: () => void = () => undefined;
  const structuredErrorPaths = new Set<string>();

  const state: {
    agents: AgentRecord[];
    projects: ProjectRecord[];
    skills: SkillRecord[];
    conversations: ConversationRecord[];
    conversationMessages: Record<string, Array<Record<string, unknown>>>;
    connections: ConnectionRecord[];
    runtimeSessions: Array<Record<string, unknown>>;
    runtimeSessionEvents: Record<string, Array<Record<string, unknown>>>;
    runtimeSessionRecoveries: Record<string, Record<string, unknown>>;
    sseEventsByThread: Record<string, Array<Record<string, unknown>>>;
    /**
     * station#1782 AC5 rejection path: thread ids whose session-detail
     * response omits the `session` member entirely, standing in for a peer
     * that returns events without a summary. The join then has nothing to
     * read, which must render an explicit `answerability unknown` marker
     * rather than fold to "answerable".
     */
    detailOmitsSession: Set<string>;
  } = {
    agents: defaultAgents(),
    projects: [],
    skills: [],
    conversations: [
      {
        id: 'conv-http-test',
        resourceId: 'station',
        title: 'hello http world',
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
      },
    ],
    conversationMessages: {
      'conv-http-test': [
        { role: 'user', content: 'hello http world' },
        { role: 'assistant', content: 'Echo: hello http world' },
      ],
    },
    connections: defaultConnections(),
    runtimeSessions: [
      {
        provider: 'codex',
        threadId: 'runtime-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 2,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
        lastEventMethod: 'turn.completed',
      },
    ],
    runtimeSessionEvents: {},
    runtimeSessionRecoveries: {},
    sseEventsByThread: {},
    detailOmitsSession: new Set<string>(),
  };

  beforeEach(async () => {
    stdoutWrite = vi.spyOn(process.stdout, 'write');
    stdoutWrite.mockImplementation(() => true);
    _consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
    pendingChatEventsResponse = null;
    chatEventsClosed = new Promise<void>((resolve) => {
      resolveChatEventsClosed = resolve;
    });

    const watchStreamCloseResolvers = new Map<string, () => void>();
    const closedWatchThreads = new Set<string>();
    waitForWatchStreamClose = (threadId: string) =>
      closedWatchThreads.has(threadId)
        ? Promise.resolve()
        : new Promise<void>((resolvePromise) => {
            watchStreamCloseResolvers.set(threadId, resolvePromise);
          });

    server = createServer(async (req, res) => {
      const method = req.method || 'GET';
      authorizationHeaders.push(req.headers.authorization);
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const body =
        method === 'POST' || method === 'PUT' || method === 'PATCH'
          ? await readBody(req)
          : undefined;

      const sendJson = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (structuredErrorPaths.has(url.pathname)) {
        sendJson(401, {
          success: false,
          error: { code: 'authentication_required' },
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/agents') {
        sendJson(200, { success: true, data: state.agents });
        return;
      }

      // station#977 review fix: the CLI's managed-agent-external-engine
      // classification (`resolveManagedAgentExternalEngineTarget`,
      // session-client.ts) hits this cheap, reload-free endpoint instead of
      // the full `GET /api/agents` listing — see `enriched-agents.ts`'s
      // `/:slug/binding` route docblock for why (avoiding a full
      // `reloadAgents()` on every `station chat <slug>`).
      const agentBindingMatch = url.pathname.match(
        /^\/api\/agents\/([^/]+)\/binding$/,
      );
      if (method === 'GET' && agentBindingMatch) {
        const slug = decodeURIComponent(agentBindingMatch[1]);
        const agent = state.agents.find((entry) => entry.slug === slug);
        if (!agent) {
          sendJson(404, { success: false, error: 'Agent not found' });
          return;
        }
        sendJson(200, {
          success: true,
          data: {
            ...(agent.execution?.agentConnectionId
              ? { agentConnectionId: agent.execution.agentConnectionId }
              : {}),
            ...(agent.engineId ? { engineId: agent.engineId } : {}),
          },
        });
        return;
      }

      const agentGetMatch = url.pathname.match(/^\/api\/agents\/([^/]+)$/);
      if (method === 'GET' && agentGetMatch) {
        const slug = decodeURIComponent(agentGetMatch[1]);
        if (slug === 'boom-agent') {
          sendJson(500, { success: false, error: 'Synthetic agents failure' });
          return;
        }
        const agent = state.agents.find((entry) => entry.slug === slug);
        if (!agent) {
          sendJson(404, { success: false, error: 'Agent not found' });
          return;
        }
        sendJson(200, { success: true, data: agent });
        return;
      }

      if (method === 'POST' && url.pathname === '/agents') {
        const nextAgent = {
          slug: body.slug || `agent-${state.agents.length + 1}`,
          name: body.name,
          prompt: body.prompt,
        };
        state.agents.push(nextAgent);
        sendJson(201, { success: true, data: nextAgent });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/projects') {
        sendJson(200, { success: true, data: state.projects });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/projects') {
        const nextProject = {
          slug: body.slug || `project-${state.projects.length + 1}`,
          name: body.name,
        };
        state.projects.push(nextProject);
        sendJson(201, { success: true, data: nextProject });
        return;
      }

      const projectGetMatch = url.pathname.match(/^\/api\/projects\/([^/]+)$/);
      if (method === 'GET' && projectGetMatch) {
        const slug = decodeURIComponent(projectGetMatch[1]);
        const project = state.projects.find((entry) => entry.slug === slug);
        if (!project) {
          sendJson(404, { success: false, error: 'Project not found' });
          return;
        }
        sendJson(200, { success: true, data: project });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/skills') {
        sendJson(200, { success: true, data: state.skills });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/skills/local') {
        state.skills.push({ name: body.name, body: body.body });
        sendJson(201, {
          success: true,
          data: { success: true, message: 'Created' },
        });
        return;
      }

      // station#977 guard test: generalized from the original literal
      // '/api/agents/station/chat' match so a Station-engine-bound agent
      // OTHER than 'station' can also be asserted as still landing on this
      // (Station-engine) `/chat` path rather than orchestration — the body
      // below never reads the slug, so this is a pure widening, not a
      // behavior change for any existing 'station'-only test.
      const managedChatMatch = url.pathname.match(
        /^\/api\/agents\/([^/]+)\/chat$/,
      );
      if (method === 'POST' && managedChatMatch) {
        if (body.input === 'trigger stream error') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              error: { message: 'Synthetic stream failure' },
            })}\n\n`,
          );
          res.end('data: [DONE]\n\n');
          return;
        }
        // station#979 AC6: the managed (Station-agent) tool-approval-request
        // SSE chunk — a real approvalId/toolName shape distinct from the
        // canonical `request.opened` runtime event (see
        // `printManagedPendingRequestNotice`'s docblock in session-client.ts).
        if (body.input === 'trigger tool approval') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            `data: ${JSON.stringify({
              type: 'tool-approval-request',
              approvalId: 'approval-1',
              toolName: 'bash',
              server: 'local',
              tool: 'bash',
              toolDescription: 'Run rm -rf tmp/?',
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              type: 'finish',
              finishReason: 'stop',
            })}\n\n`,
          );
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            type: 'conversation-started',
            conversationId: 'conv-http-test',
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({ type: 'text-delta', text: 'Echo: ' })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: 'text-delta',
            text: body.input,
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            type: 'finish',
            finishReason: 'stop',
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }

      const conversationsMatch = url.pathname.match(
        /^\/agents\/([^/]+)\/conversations$/,
      );
      if (method === 'GET' && conversationsMatch) {
        const slug = decodeURIComponent(conversationsMatch[1]);
        sendJson(200, {
          success: true,
          // The real route's page envelope, not a bare array.
          data: {
            items: state.conversations.filter(
              (conversation) => conversation.resourceId === slug,
            ),
            hasMore: false,
          },
        });
        return;
      }

      const messagesMatch = url.pathname.match(
        /^\/agents\/([^/]+)\/conversations\/([^/]+)\/messages$/,
      );
      if (method === 'GET' && messagesMatch) {
        const conversationId = decodeURIComponent(messagesMatch[2]);
        sendJson(200, {
          success: true,
          data: state.conversationMessages[conversationId] || [],
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/orchestration/events') {
        const watchedThreadId = url.searchParams.get('threadId');
        const scripted = watchedThreadId
          ? state.sseEventsByThread[watchedThreadId]
          : undefined;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // #168 regression coverage: the real route always opens with an
        // `orchestration:snapshot` frame (`{sessions}`, no `method` field
        // — `src-server/routes/orchestration/orchestration.ts:305-309`) before any
        // per-thread events. Emitting it here unconditionally, for every
        // `/api/orchestration/events` connection this mock serves,
        // verifies pre-#168 callers (`sendMessage`'s single-thread stream
        // below, `approvals.ts`'s `--watch`) are byte-for-byte unaffected
        // by the `consumeSseFrames` extension: neither passes `onSnapshot`,
        // so this frame must be silently skipped exactly as it always was
        // (previously dropped by the `threadId` filter since the snapshot
        // frame carries no `threadId`; now dropped by the new snapshot
        // classification instead) — every existing assertion in this file
        // that exercises `/api/orchestration/events` (the full suite below)
        // is this regression's evidence.
        res.write(
          `data: ${JSON.stringify({ sessions: state.runtimeSessions })}\n\n`,
        );
        if (scripted) {
          // Approvals `--watch` tests: stream a fixed, ordered script of
          // canonical runtime events (nested under `{event}`, matching the
          // real `/api/orchestration/events` payload shape) for the
          // requested thread, then — matching the real route's actual
          // behavior (`src-server/routes/orchestration/orchestration.ts:319-362`, which
          // never ends its own response and only stops via
          // `stream.onAbort()`) — KEEP THE CONNECTION OPEN. No `res.end()`
          // here; the response only ends when the client disconnects
          // (`req.on('close')` below), same as the non-scripted branch a
          // few lines down. This is what makes the `--watch` auto-exit test
          // prove the *client* calls `AbortController.abort()`/
          // `reader.cancel()` after `session.exited` instead of merely
          // reacting to the server ending the stream on its own (#165
          // iteration-2 code-review HIGH fix — the mock previously called
          // `res.end()` immediately, which masked a missing client-side
          // abort).
          for (const scriptedEvent of scripted) {
            res.write(`data: ${JSON.stringify({ event: scriptedEvent })}\n\n`);
          }
          req.on('close', () => {
            if (watchedThreadId) {
              closedWatchThreads.add(watchedThreadId);
              watchStreamCloseResolvers.get(watchedThreadId)?.();
            }
            res.end();
          });
          return;
        }
        // `res.writeHead()` alone does not flush the response to the
        // socket — Node defers sending headers until the first `write()`/
        // `end()` call. Without an immediate write here, the client's
        // `fetch('/api/orchestration/events')` would never resolve (it
        // needs the response to actually arrive), which would deadlock
        // against the canonical execution request that only fires *after*
        // that fetch resolves. A blank SSE comment line (`:\n\n`, the standard
        // SSE keep-alive/no-op frame — ignored by `extractSseData`, which
        // only looks for `data: ` lines) forces the flush immediately, and
        // the real scripted events are written later, off the canonical
        // request (#184 — discovered via a hang while developing this
        // mock).
        res.write(':\n\n');
        pendingChatEventsResponse = res;
        res.on('close', () => {
          if (pendingChatEventsResponse === res) {
            pendingChatEventsResponse = null;
          }
          resolveChatEventsClosed();
          res.end();
        });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/orchestration/commands') {
        orchestrationCommands.push(body);
        if (
          body.type === 'interruptTurn' &&
          typeof body.threadId === 'string'
        ) {
          state.runtimeSessions = state.runtimeSessions.map((session) =>
            session.threadId === body.threadId
              ? {
                  ...session,
                  status: 'interrupted',
                  lastEventMethod: 'turn.aborted',
                }
              : session,
          );
        }
        if (body.type === 'respondToRequest') {
          sendJson(200, {
            success: true,
            data: { ok: true },
            receipt: {
              commandId: `receipt-${body.requestId}`,
              type: body.type,
              threadId: body.threadId,
            },
          });
          return;
        }
        sendJson(200, { success: true, data: { ok: true } });
        return;
      }

      const continueChatMatch = url.pathname.match(
        /^\/api\/orchestration\/chat\/([^/]+)\/continue$/,
      );
      if (
        method === 'POST' &&
        (url.pathname === '/api/orchestration/chat' || continueChatMatch)
      ) {
        chatRequests.push({
          path: url.pathname,
          message: body.message,
          conversationId: body.conversationId,
          clientTurnId: body.clientTurnId,
        });
        if (body.message === 'trigger lost acceptance') {
          lostChatTargets.push(body.target);
          res.destroy();
          return;
        }
        if (body.message === 'trigger conversation refusal') {
          sendJson(403, {
            success: false,
            error: 'Conversation access denied',
          });
          return;
        }
        // #1796: the real refusal's shape, for a device without the grant.
        if (body.message === 'refuse full access') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: false,
              code: 'approval-full-access-not-granted',
              error:
                "Full access was not applied. Only this Station's operator can allow full access, for this device (id c74f5951).",
              details: {
                requested: 'never',
                requester: {
                  kind: 'device',
                  deviceId: 'c74f5951',
                  deviceName: 'Laptop \u001b[31mCLI',
                },
                station: {},
                grant: {
                  by: 'operator',
                  scope: 'approval:full-access',
                  uiSteps: ['Open the Station desktop app.'],
                  cli: 'station environment access scope c74f5951 --add approval:full-access',
                },
              },
            }),
          );
          return;
        }
        const chatThreadId = continueChatMatch
          ? decodeURIComponent(continueChatMatch[1])
          : body.conversationId;
        const continuedAgent = chatThreadId.startsWith('managed-')
          ? 'station'
          : chatThreadId === 'kiro-thread'
            ? 'kiro'
            : chatThreadId === 'dogfood-thread'
              ? 'custom-box'
              : 'codex';
        orchestrationCommands.push({
          type: continueChatMatch ? 'continueTarget' : 'executeTarget',
          input: body,
        });
        const chatInputText = body.message;
        const childContinuation = chatInputText.startsWith('trigger child');
        const acceptedChatSessionId = childContinuation
          ? `${chatThreadId}:child`
          : chatThreadId;
        const acceptedChatTurnId = childContinuation
          ? 'child-turn-2'
          : 'turn-1';
        const target = (
          continueChatMatch
            ? { agent: continuedAgent, environment: body.environment }
            : body.target
        ) as {
          agent?: string;
          environment?: { kind?: string; id?: string };
          model?: { override?: string; options?: Record<string, unknown> };
          workspace?: { kind?: string; cwd?: string };
        };
        if (target.model?.override === 'trigger-start-400') {
          sendJson(400, {
            success: false,
            error: 'Ollama adapter requires a launchable model selector.',
          });
          return;
        }
        if (target.model?.override === 'trigger-acp-model-override') {
          sendJson(400, {
            success: false,
            error: 'model-override-unsupported: override-unsupported',
          });
          return;
        }
        if (target.model?.options?.systemPrompt) {
          sendJson(400, {
            success: false,
            error: `Unsupported option 'systemPrompt' for codex target '${chatThreadId}'`,
          });
          return;
        }
        if (
          target.workspace?.kind === 'directory' &&
          target.workspace.cwd === '/never/created/directory'
        ) {
          sendJson(400, {
            success: false,
            error:
              'Requested working directory does not exist: /never/created/directory',
          });
          return;
        }
        if (pendingChatEventsResponse) {
          if (childContinuation) {
            const stream = pendingChatEventsResponse;
            const emit = (event: Record<string, unknown>) =>
              stream.write(`data: ${JSON.stringify(event)}\n\n`);
            // A predecessor's terminal and another turn on the accepted
            // child must never settle this invocation or enter its output.
            emit({
              method: 'turn.completed',
              threadId: chatThreadId,
              turnId: 'predecessor-turn',
            });
            emit({
              method: 'content.text-delta',
              threadId: acceptedChatSessionId,
              turnId: 'old-turn',
              delta: 'WRONG',
            });
            emit({
              method: 'turn.completed',
              threadId: acceptedChatSessionId,
              turnId: 'old-turn',
            });
            if (chatInputText === 'trigger child overflow') {
              for (let index = 0; index < 513; index++)
                emit({
                  method: 'content.text-delta',
                  threadId: `other-${index}`,
                  turnId: 'other',
                  delta: 'unrelated',
                });
            } else {
              emit({
                method: 'content.text-delta',
                threadId: acceptedChatSessionId,
                turnId: acceptedChatTurnId,
                delta: 'CHILD_CONTEXT_OK',
              });
              const stopped = /^trigger child stop: (.*)$/.exec(chatInputText);
              if (chatInputText === 'trigger child eof') stream.end();
              else if (stopped)
                emit({
                  method: 'turn.aborted',
                  threadId: acceptedChatSessionId,
                  turnId: acceptedChatTurnId,
                  reason: stopped[1],
                });
              else
                emit({
                  method: 'turn.completed',
                  threadId: acceptedChatSessionId,
                  turnId: acceptedChatTurnId,
                  finishReason: 'stop',
                });
            }
            // Overflow must reach the pre-acceptance buffer before the receipt
            // binds a Session and starts discarding unrelated frames.
            if (chatInputText === 'trigger child overflow')
              await chatEventsClosed;
            else await new Promise((resolve) => setTimeout(resolve, 20));
          } else if (chatInputText === 'trigger stream error') {
            pendingChatEventsResponse.write(
              `data: ${JSON.stringify({
                provider: 'station',
                threadId: chatThreadId,
                createdAt: new Date().toISOString(),
                method: 'runtime.error',
                message: 'Synthetic stream failure',
              })}\n\n`,
            );
          } else if (chatInputText.startsWith('trigger request opened')) {
            const opening = {
              method: 'request.opened',
              eventId: 'evt-open-1',
              requestId: 'req-open-1',
              requestType: 'approval',
              title: 'Approve the write?',
              sessionState: 'needs_input',
              ...(chatInputText === 'trigger request opened fixture'
                ? state.runtimeSessionEvents[chatThreadId]?.[0]
                : {}),
            };
            for (const event of [opening, ...chatRequestEvents]) {
              pendingChatEventsResponse.write(
                `data: ${JSON.stringify(
                  publishFixtureEvent({
                    provider: 'codex',
                    threadId: chatThreadId,
                    createdAt: '2026-04-18T00:00:00.000Z',
                    turnId: acceptedChatTurnId,
                    ...event,
                  }),
                )}\n\n`,
              );
            }
            if (chatInputText === 'trigger request opened') {
              pendingChatEventsResponse.write(
                `data: ${JSON.stringify({
                  provider: 'codex',
                  threadId: chatThreadId,
                  createdAt: new Date().toISOString(),
                  method: 'turn.completed',
                  turnId: 'turn-1',
                  finishReason: 'stop',
                })}\n\n`,
              );
            }
          } else {
            const deltas =
              target.agent === 'station'
                ? ['Echo: ', chatInputText]
                : ['CODEX_RUNTIME_OK'];
            for (const delta of deltas) {
              pendingChatEventsResponse.write(
                `data: ${JSON.stringify({
                  provider: 'codex',
                  threadId: chatThreadId,
                  createdAt: new Date().toISOString(),
                  method: 'content.text-delta',
                  itemId: 'content-1',
                  turnId: acceptedChatTurnId,
                  delta,
                })}\n\n`,
              );
            }
            pendingChatEventsResponse.write(
              `data: ${JSON.stringify({
                provider: 'codex',
                threadId: chatThreadId,
                createdAt: new Date().toISOString(),
                method: 'turn.completed',
                turnId: 'turn-1',
                finishReason: 'stop',
              })}\n\n`,
            );
          }
        }
        sendJson(200, {
          success: true,
          data: {
            conversationId: chatThreadId,
            sessionId: acceptedChatSessionId,
            // A successful foreground receipt must carry the exact terminal
            // correlation. The stream fixture above uses the same provider
            // turn, so this models an accepted dispatch rather than the
            // explicit missing-identity/indeterminate path.
            providerTurnId: acceptedChatTurnId,
            target: { kind: 'agent', id: target.agent },
            resolution: {
              schemaVersion: 'station.execution-resolution/v1',
              resolvedAt: new Date().toISOString(),
              environmentId: target.environment?.id ?? 'env-current',
              agentId: target.agent,
              engineConnectionId: target.agent,
              provider: 'codex',
              modelLaunchPlan: { selection: 'engine' },
            },
          },
        });
        return;
      }

      const connectionMatch = url.pathname.match(
        /^\/api\/connections\/([^/]+)$/,
      );
      if (method === 'GET' && connectionMatch) {
        const connectionId = decodeURIComponent(connectionMatch[1]);
        const connection = state.connections.find(
          (candidate) => candidate.id === connectionId,
        );
        if (!connection) {
          sendJson(404, { success: false, error: 'Connection not found' });
          return;
        }
        sendJson(200, { success: true, data: connection });
        return;
      }

      if (
        method === 'GET' &&
        url.pathname === '/api/orchestration/sessions/read-model'
      ) {
        sendJson(200, { success: true, data: state.runtimeSessions });
        return;
      }

      const runtimeSessionMatch = url.pathname.match(
        /^\/api\/orchestration\/sessions\/([^/]+)$/,
      );
      const requestInspectionMatch = url.pathname.match(
        /^\/api\/orchestration\/sessions\/([^/]+)\/requests\/([^/]+)$/,
      );
      if (method === 'GET' && requestInspectionMatch) {
        const [, threadId, requestId] = requestInspectionMatch;
        const requestEventId = url.searchParams.get('eventId');
        const session = state.runtimeSessions.find(
          (entry) => entry.threadId === threadId,
        );
        const events = state.runtimeSessionEvents[threadId] ?? [];
        const current = events
          .slice()
          .reverse()
          .find((event) => event.requestId === requestId);
        const reference = { threadId, requestId, requestEventId };
        if (
          current?.method !== 'request.opened' ||
          current.eventId !== requestEventId
        ) {
          sendJson(200, {
            success: true,
            data: { reference, state: 'changed', message: 'Request changed' },
          });
          return;
        }
        sendJson(200, {
          success: true,
          data: {
            reference,
            state: 'open',
            provider: 'codex',
            requestType: 'approval',
            title: current.title,
            openedAt: '2026-04-18T00:00:00.000Z',
            answerability: session?.answerability,
            canRespond: session?.answerability !== undefined,
          },
        });
        return;
      }
      if (method === 'GET' && runtimeSessionMatch) {
        const threadId = decodeURIComponent(runtimeSessionMatch[1]);
        const session = state.runtimeSessions.find(
          (entry) => entry.threadId === threadId,
        );
        if (!session) {
          sendJson(404, { success: false, error: 'Not found' });
          return;
        }
        const events = state.runtimeSessionEvents[threadId] ?? [
          {
            provider: 'codex',
            threadId,
            eventId: 'evt-1',
            createdAt: '2026-04-18T00:00:00.000Z',
            method: 'turn.started',
            turnId: 'turn-1',
          },
          {
            provider: 'codex',
            threadId,
            eventId: 'evt-2',
            createdAt: '2026-04-18T00:00:01.000Z',
            method: 'turn.completed',
            turnId: 'turn-1',
            finishReason: 'stop',
          },
        ];
        if (
          url.searchParams.get('view') === 'window-v1' &&
          !state.detailOmitsSession.has(threadId)
        ) {
          sendJson(200, {
            success: true,
            data: {
              protocolVersion: 1,
              session,
              events: events.map((event, index) => ({
                sequence: index + 1,
                event: publishFixtureEvent({ threadId, ...event }),
              })),
              hasMore: false,
              watermark: events.length,
            },
          });
          return;
        }
        if (state.detailOmitsSession.has(threadId)) {
          sendJson(200, {
            success: true,
            data: { events: events.map(publishFixtureEvent) },
          });
          return;
        }
        sendJson(200, {
          success: true,
          data: {
            session,
            events: events.map(publishFixtureEvent),
            ...(state.runtimeSessionRecoveries[threadId]
              ? { recovery: state.runtimeSessionRecoveries[threadId] }
              : {}),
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
    for (const cleanup of executableCleanups.splice(0)) await cleanup();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    vi.restoreAllMocks();
    state.agents = defaultAgents();
    state.projects = [];
    chatRequestEvents.length = 0;
    lostChatTargets.length = 0;
    state.skills = [];
    state.conversations = [
      {
        id: 'conv-http-test',
        resourceId: 'station',
        title: 'hello http world',
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
      },
    ];
    state.conversationMessages = {
      'conv-http-test': [
        { role: 'user', content: 'hello http world' },
        { role: 'assistant', content: 'Echo: hello http world' },
      ],
    };
    state.connections = defaultConnections();
    state.runtimeSessions = [
      {
        provider: 'codex',
        threadId: 'runtime-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 2,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
        lastEventMethod: 'turn.completed',
      },
    ];
    state.runtimeSessionEvents = {};
    state.sseEventsByThread = {};
    state.detailOmitsSession = new Set<string>();
    structuredErrorPaths.clear();
    orchestrationCommands.length = 0;
    chatRequests.length = 0;
    authorizationHeaders.length = 0;
  });

  test('supports CRUD-style resource commands and chat through the shared CLI surface', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'agents',
      'create',
      `--api-base=${apiBase}`,
      '--data={"name":"Planner","slug":"planner","prompt":"Plan carefully."}',
    ]);
    await runCli([
      'projects',
      'create',
      `--api-base=${apiBase}`,
      '--data={"name":"Launchpad","slug":"launchpad"}',
    ]);
    await runCli([
      'skills',
      'create',
      `--api-base=${apiBase}`,
      '--data={"name":"ship-it","body":"Execute the task."}',
    ]);
    await runCli([
      'chat',
      'station',
      'hello http world',
      `--api-base=${apiBase}`,
    ]);

    expect(state.agents.map((agent) => agent.slug)).toContain('planner');
    expect(state.projects.map((project) => project.slug)).toContain(
      'launchpad',
    );
    expect(state.skills.map((skill) => skill.name)).toContain('ship-it');
    expect(stdoutWrite).toHaveBeenCalledWith('Echo: ');
    expect(stdoutWrite).toHaveBeenCalledWith('hello http world');
  });

  test.each([['chat'], ['agents', 'chat']])(
    '%j gives each new user turn a distinct key and returns it without an API echo',
    async (...command) => {
      const { runCli } = await import('../cli.js');
      for (let turn = 0; turn < 2; turn += 1) {
        await runCli([
          ...command,
          'station',
          'same message',
          '--json',
          `--api-base=${apiBase}`,
        ]);
        expect(chatRequests[turn].clientTurnId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        );
        expect(
          JSON.parse(String(_consoleLog.mock.calls.at(-1)?.[0])),
        ).toMatchObject({
          clientTurnId: chatRequests[turn].clientTurnId,
          conversationId: chatRequests[turn].conversationId,
          text: 'Echo: same message',
        });
      }
      expect(chatRequests).toHaveLength(2);
      expect(chatRequests[1].clientTurnId).not.toBe(
        chatRequests[0].clientTurnId,
      );
      expect(chatRequests[1].conversationId).not.toBe(
        chatRequests[0].conversationId,
      );
    },
  );

  test.each([undefined, 'runtime-thread'])(
    'two deliberate retries retain the exact caller key and conversation binding (%s)',
    async (conversationId) => {
      const { runCli } = await import('../cli.js');
      const key = '  retry:opaque/key?é  ';
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await runCli([
          'chat',
          'codex',
          'same retry',
          '--json',
          `--client-turn-id=${key}`,
          ...(conversationId ? [`--session=${conversationId}`] : []),
          `--api-base=${apiBase}`,
        ]);
        expect(
          JSON.parse(String(_consoleLog.mock.calls.at(-1)?.[0])),
        ).toMatchObject({
          clientTurnId: key,
          ...(conversationId ? { conversationId } : {}),
        });
      }
      expect(chatRequests).toHaveLength(2);
      expect(chatRequests[0].clientTurnId).toBe(key);
      expect(chatRequests[1]).toEqual(chatRequests[0]);
      expect(chatRequests[0].path).toBe(
        conversationId
          ? `/api/orchestration/chat/${conversationId}/continue`
          : '/api/orchestration/chat',
      );
    },
  );

  test.each([
    '--client-turn-id',
    '--client-turn-id=',
    '--client-turn-id=   ',
    `--client-turn-id=${'x'.repeat(201)}`,
  ])('rejects invalid caller key %s before HTTP', async (flag) => {
    const { runCli } = await import('../cli.js');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(
      runCli(['chat', 'codex', 'hi', flag, `--api-base=${apiBase}`]),
    ).rejects.toThrow(/--client-turn-id/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(chatRequests).toEqual([]);
  });

  test('a refused explicit conversation never falls back to a new chat', async () => {
    const { runCli, reportCliError, describeCliError } = await import(
      '../cli.js'
    );
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = await runCli([
      'chat',
      'codex',
      'trigger conversation refusal',
      '--json',
      '--conversation=private-conversation',
      '--client-turn-id=retry-private',
      `--api-base=${apiBase}`,
    ]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ status: 403 });
    reportCliError(failure);
    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        success: false,
        error: describeCliError(failure),
        clientTurnId: 'retry-private',
        conversationId: 'private-conversation',
      }),
    );
    expect(chatRequests).toEqual([
      {
        path: '/api/orchestration/chat/private-conversation/continue',
        message: 'trigger conversation refusal',
        clientTurnId: 'retry-private',
        conversationId: undefined,
      },
    ]);
  });

  test.each([
    'packages/cli/src/bin.ts',
    'scripts/station-cli.ts',
    ...(process.platform === 'win32' ? [] : ['station']),
  ])(
    '%s retains a lost acceptance handle in one JSON error and never resends',
    async (entrypoint) => {
      const home = makeTempDir('station-cli-turn-key-');
      const invocationDirectory = realpathSync(
        makeTempDir('station-cli-invocation-'),
      );
      const launcher = entrypoint === 'station';
      const result = await new Promise<{
        code: number | null;
        stdout: string;
        stderr: string;
      }>((resolveResult, reject) => {
        const child = spawn(
          launcher ? resolve(entrypoint) : process.execPath,
          [
            ...(launcher
              ? []
              : ['--import', import.meta.resolve('tsx'), resolve(entrypoint)]),
            'chat',
            'codex',
            'trigger lost acceptance',
            '--json',
            `--api-base=${apiBase}`,
          ],
          {
            cwd: invocationDirectory,
            env: {
              ...process.env,
              STATION_INVOKED_CWD: '',
              STATION_HOME: home,
              STATION_ROOT: home,
              STATION_INSTANCE_NAME: 'cli-stable-key-test',
            },
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
            timeout: 20000,
            killSignal: 'SIGKILL',
          },
        );
        const closed = new Promise<void>((resolveClose) => {
          child.once('close', () => resolveClose());
        });
        executableCleanups.push(async () => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill('SIGKILL');
          await closed;
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
          stdout += chunk;
        });
        child.stderr.on('data', (chunk) => {
          stderr += chunk;
        });
        child.once('error', reject);
        child.once('close', (code) => resolveResult({ code, stdout, stderr }));
      });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(chatRequests).toHaveLength(1);
      expect(lostChatTargets).toEqual([
        expect.objectContaining({
          workspace: { kind: 'directory', cwd: invocationDirectory },
        }),
      ]);
      expect(result.stderr.trim().split('\n')).toHaveLength(1);
      expect(result.stderr).toMatch(/^\{"success":false,/);
      const failure = JSON.parse(result.stderr);
      expect(failure).toMatchObject({
        success: false,
        error: expect.any(String),
        clientTurnId: chatRequests[0].clientTurnId,
        conversationId: chatRequests[0].conversationId,
      });
      expect(failure.clientTurnId).toEqual(expect.any(String));
      expect(failure.conversationId).toEqual(expect.any(String));
      const { runCli } = await import('../cli.js');
      await expect(
        runCli([
          'chat',
          'codex',
          'trigger lost acceptance',
          '--json',
          `--client-turn-id=${failure.clientTurnId}`,
          `--api-base=${apiBase}`,
        ]),
      ).rejects.toBeInstanceOf(TypeError);
      expect(chatRequests).toHaveLength(2);
      expect(chatRequests[1]).toEqual(chatRequests[0]);
    },
    30000,
  );

  test('representative generic verbs render structured API error codes, never objects', async () => {
    const { runCli } = await import('../cli.js');
    const cases = [
      { args: ['connections', 'list'], path: '/api/connections' },
      { args: ['agents', 'list'], path: '/api/agents' },
      { args: ['projects', 'list'], path: '/api/projects' },
    ];

    for (const testCase of cases) {
      structuredErrorPaths.add(testCase.path);
      let failure: unknown;
      try {
        await runCli([...testCase.args, `--api-base=${apiBase}`]);
      } catch (error) {
        failure = error;
      }
      expect(failure, testCase.args.join(' ')).toBeInstanceOf(Error);
      expect((failure as Error).message, testCase.args.join(' ')).toContain(
        'authentication_required',
      );
      structuredErrorPaths.delete(testCase.path);
    }
  });

  test('surfaces structured stream errors from chat responses', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'chat',
        'station',
        'trigger stream error',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('Synthetic stream failure');
  });

  test('continues a bound Agent conversation through orchestration streaming', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'say runtime ok',
      '--conversation=runtime-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands).toEqual([
      {
        type: 'continueTarget',
        input: {
          clientTurnId: expect.any(String),
          message: 'say runtime ok',
          environment: { kind: 'current' },
        },
      },
    ]);
    expect(stdoutWrite).toHaveBeenCalledWith('CODEX_RUNTIME_OK');
  });

  test('sends a custom Agent through the canonical execution target', async () => {
    state.agents.push({
      slug: 'engine-lab',
      name: 'Engine Lab',
      execution: { agentConnectionId: 'codex' },
      engineId: 'codex',
    });
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'engine-lab',
      'say routed ok',
      '--model=gpt-5.4',
      `--api-base=${apiBase}`,
    ]);

    // Never hit the Station-engine `/chat` lens for this agent.
    expect(orchestrationCommands).toContainEqual({
      type: 'executeTarget',
      input: {
        clientTurnId: expect.any(String),
        message: 'say routed ok',
        conversationId: expect.any(String),
        target: {
          environment: { kind: 'current' },
          agent: 'engine-lab',
          workspace: { kind: 'directory', cwd: process.cwd() },
          model: { override: 'gpt-5.4' },
        },
      },
    });
    expect(stdoutWrite).toHaveBeenCalledWith('CODEX_RUNTIME_OK');
  });

  test('sends a Station-engine-bound Agent through the same canonical chat endpoint', async () => {
    state.agents.push({
      slug: 'station-writer',
      name: 'Station Writer',
      execution: { agentConnectionId: 'bedrock-main' },
      engineId: 'station',
    });
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'station-writer',
      'hello http world',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands).toContainEqual(
      expect.objectContaining({
        type: 'executeTarget',
        input: expect.objectContaining({
          target: expect.objectContaining({ agent: 'station-writer' }),
        }),
      }),
    );
  });

  test('routes an ACP-backed Agent without exposing connection metadata', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'kiro',
      'hello from kiro',
      '--session=kiro-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands).toEqual([
      {
        type: 'continueTarget',
        input: {
          clientTurnId: expect.any(String),
          message: 'hello from kiro',
          environment: { kind: 'current' },
        },
      },
    ]);
  });

  test('canonical chat is orchestration-backed for every Agent kind', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'station',
      'say hi flag off',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands).toContainEqual(
      expect.objectContaining({
        type: 'executeTarget',
        input: expect.objectContaining({
          target: expect.objectContaining({ agent: 'station' }),
        }),
      }),
    );
    expect(stdoutWrite).toHaveBeenCalledWith('Echo: ');
    expect(stdoutWrite).toHaveBeenCalledWith('say hi flag off');
  });

  test('a pending request surfaces through the canonical orchestration vocabulary', async () => {
    const { runCli } = await import('../cli.js');
    const stderrWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    await runCli([
      'chat',
      'station',
      'trigger request opened',
      '--session=managed-approval-thread',
      `--api-base=${apiBase}`,
    ]);

    const stderrText = stderrWrite.mock.calls
      .map((call) => String(call[0]))
      .join('');
    // The canonical `request.opened` runtime vocabulary and
    // `station approvals respond` hint, not the managed-only `tool-approval-
    // request` shape — proof the flag-on path is really on the orchestration
    // dispatcher, not the direct-`/chat` elicitation flow.
    expect(stderrText).toContain(
      'Pending approval request: Approve the write? (id: req-open-1) on thread managed-approval-thread',
    );
    expect(stderrText).toContain(
      'station approvals respond managed-approval-thread req-open-1 <accept|acceptForSession|decline|cancel>',
    );
  });

  test('sends model options inside the canonical ExecutionTarget (#978 AC1)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'say runtime ok',
      '--approval-mode=auto',
      '--effort=high',
      '--thinking=true',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands[0]).toMatchObject({
      type: 'executeTarget',
      input: {
        conversationId: expect.any(String),
        clientTurnId: expect.any(String),
        message: 'say runtime ok',
        target: {
          agent: 'codex',
          workspace: { kind: 'directory', cwd: process.cwd() },
          model: {
            options: { approvalMode: 'auto', effort: 'high', thinking: true },
          },
        },
      },
    });
  });

  test('--cwd becomes a directory workspace without requiring a registered project (#978 AC2)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'say runtime ok',
      '--cwd=/explicit/no-project-dir',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands[0]).toEqual({
      type: 'executeTarget',
      input: {
        conversationId: expect.any(String),
        clientTurnId: expect.any(String),
        message: 'say runtime ok',
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          workspace: { kind: 'directory', cwd: '/explicit/no-project-dir' },
        },
      },
    });
  });

  test('binds a new CLI chat to the invoking shell directory by default', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'use the current workspace',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands[0]).toEqual({
      type: 'executeTarget',
      input: {
        conversationId: expect.any(String),
        clientTurnId: expect.any(String),
        message: 'use the current workspace',
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          workspace: { kind: 'directory', cwd: process.cwd() },
        },
      },
    });
  });

  test("does not send this machine's shell directory to another Environment by default", async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'use the remote workspace',
      '--on=remote-env',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands[0]).toEqual({
      type: 'executeTarget',
      input: {
        conversationId: expect.any(String),
        clientTurnId: expect.any(String),
        message: 'use the remote workspace',
        target: {
          environment: { kind: 'saved', id: 'remote-env' },
          agent: 'codex',
        },
      },
    });
  });

  test('rejects --cwd combined with --project as a usage error before any request (review r1 HIGH fix 2)', async () => {
    const { runCli } = await import('../cli.js');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(
      runCli([
        'chat',
        'codex',
        'say runtime ok',
        '--conversation=cwd-and-project-thread',
        '--cwd=/explicit/dir',
        '--project=launchpad',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('Use --project or --cwd, not both.');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(orchestrationCommands).toEqual([]);
  });

  test('surfaces the nonexistent-cwd validation error through the CLI (review r1 fix 3)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'chat',
        'codex',
        'say runtime ok',
        '--cwd=/never/created/directory',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(
      'Requested working directory does not exist: /never/created/directory',
    );
    await chatEventsClosed;
  }, 5000);

  // station#978 review r1 fix 3, RESTRUCTURED by station#1155: this used to
  // assert a hard zero-network-call usage error for ANY plain agent slug
  // carrying per-invocation engine settings. That contract was wrong for a
  // plain slug bound to an EXTERNAL engine connection (station#977) — that
  // population routes through orchestration, which already accepts these
  // settings, so a real decision requires classifying the agent's binding
  // first (one cheap `GET .../binding` call). This test now pins the
  // classify-then-reject shape for a Station-engine-bound (here: unbound)
  // agent: exactly ONE fetch (the classification lookup) before the usage
  // error, never a second network call. The allow-for-external branch is
  // covered by the "engine-lab"-style tests below.
  test('rejects an invalid --approval-mode value as a usage error before any request (#978 AC5)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'chat',
        'codex',
        'say runtime ok',
        '--conversation=bad-approval-mode-thread',
        '--approval-mode=yolo',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(/--approval-mode must be one of/);
    expect(orchestrationCommands).toEqual([]);
  });

  test('continuing a session applies a model change through the bound Agent (#978 AC6)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'say runtime ok',
      '--conversation=runtime-thread',
      '--approval-mode=never',
      `--api-base=${apiBase}`,
    ]);
    expect(orchestrationCommands).toEqual([
      {
        type: 'continueTarget',
        input: {
          clientTurnId: expect.any(String),
          message: 'say runtime ok',
          environment: { kind: 'current' },
          model: { options: { approvalMode: 'never' } },
        },
      },
    ]);
  });

  test('a full-access refusal reaches the CLI printer with its details (#1796)', async () => {
    const { describeCliError, runCli } = await import('../cli.js');
    const error = await runCli([
      'chat',
      'codex',
      'refuse full access',
      '--approval-mode=never',
      `--api-base=${apiBase}`,
    ]).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      code: 'approval-full-access-not-granted',
      details: { requester: { kind: 'device', deviceId: 'c74f5951' } },
    });
    const printed = describeCliError(error);
    expect(printed).toContain(
      'Ask the operator to allow full access for device "Laptop [31mCLI" (c74f5951):',
    );
    expect(printed).toContain(
      '    station environment access scope c74f5951 --add approval:full-access',
    );
    expect(printed).not.toContain('\u001b');
  });

  test('--model-option merges after named flags, which win on collision (#978 AC7)', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'chat',
      'codex',
      'say runtime ok',
      '--effort=high',
      '--model-option=effort=low',
      '--model-option=fastMode=false',
      '--model-option=fastMode=true',
      '--model-option=anotherMode=false',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands[0]).toEqual({
      type: 'executeTarget',
      input: {
        conversationId: expect.any(String),
        clientTurnId: expect.any(String),
        message: 'say runtime ok',
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          workspace: { kind: 'directory', cwd: process.cwd() },
          model: {
            options: { fastMode: true, anotherMode: false, effort: 'high' },
          },
        },
      },
    });
  });

  test.each([
    ['--model-option'],
    ['--model-option', 'fastMode=true'],
    ['--model-option=fastMode=true', '--model-option', 'fastMode=false'],
    ['--model-option=fastMode'],
  ])(
    'rejects invalid model option argv %j before opening the event stream',
    async (...options) => {
      const { runCli } = await import('../cli.js');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      await expect(
        runCli([
          'chat',
          'codex',
          'Keep the prompt',
          ...options,
          `--api-base=${apiBase}`,
        ]),
      ).rejects.toThrow('--model-option');
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  test.each(['--session', '--conversation'])(
    '%s rejects single workspace overrides before any HTTP',
    async (flag) => {
      const { runCli } = await import('../cli.js');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      for (const workspace of ['--cwd=relative', '--project=launchpad']) {
        await expect(
          runCli([
            'chat',
            'codex',
            'Continue',
            `${flag}=thread`,
            workspace,
            `--api-base=${apiBase}`,
          ]),
        ).rejects.toThrow('retains its workspace binding');
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  test.each([
    { options: ['--cwd=relative'], cwd: resolve('relative') },
    { options: ['--cwd=~/remote-project'], cwd: '~/remote-project' },
    { options: ['--on=env-remote', '--cwd=relative'], cwd: 'relative' },
  ])(
    'chat resolves directory selection from $options',
    async ({ options, cwd }) => {
      const { runCli } = await import('../cli.js');
      await runCli([
        'chat',
        'codex',
        'Start',
        ...options,
        `--api-base=${apiBase}`,
      ]);
      expect(orchestrationCommands[0]).toMatchObject({
        input: { target: { workspace: { kind: 'directory', cwd } } },
      });
    },
  );

  test('resumes a persisted runtime session through the canonical --session flag', async () => {
    const { runCli } = await import('../cli.js');
    state.runtimeSessions.push({
      provider: 'codex',
      threadId: 'persisted-codex-thread',
      status: 'stopped',
      isLoaded: false,
      isPersisted: true,
      resumeCursor: { providerThreadId: 'provider-resume-123' },
    });

    await runCli([
      'chat',
      'codex',
      'continue the work',
      '--session=persisted-codex-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands[0]).toEqual({
      type: 'continueTarget',
      input: {
        clientTurnId: expect.any(String),
        message: 'continue the work',
        environment: { kind: 'current' },
      },
    });
  });

  test('observes the accepted child and exact turn while retaining the durable conversation', async () => {
    const { runCli } = await import('../cli.js');
    await runCli([
      'chat',
      'codex',
      'trigger child continuation',
      '--session=runtime-thread',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    const output = JSON.parse(String(_consoleLog.mock.calls.at(-1)?.[0]));
    expect(output).toMatchObject({
      conversationId: 'runtime-thread',
      sessionId: 'runtime-thread:child',
      providerTurnId: 'child-turn-2',
      text: 'CHILD_CONTEXT_OK',
      finishReason: 'stop',
    });
    expect(orchestrationCommands).toHaveLength(1);
    await chatEventsClosed;
  });

  test.each([
    ['interrupted', 'Canceled'],
    ['superseded', 'Replaced by a newer message'],
    ['Quota reached.', 'Quota reached.'],
  ])('says in words that a turn stopped with %s', async (reason, line) => {
    const { runCli } = await import('../cli.js');
    await expect(
      runCli([
        'chat',
        'codex',
        `trigger child stop: ${reason}`,
        '--session=runtime-thread',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(new Error(line));
    await chatEventsClosed;
  });

  test.each(['eof', 'overflow'])(
    'reports unavailable child observation after %s without resending the accepted turn',
    async (failure) => {
      const { runCli } = await import('../cli.js');
      await expect(
        runCli([
          'chat',
          'codex',
          `trigger child ${failure}`,
          '--session=runtime-thread',
          '--json',
          `--api-base=${apiBase}`,
        ]),
      ).rejects.toThrow(
        failure === 'eof'
          ? 'Chat observation ended before accepted turn'
          : 'early-event buffer',
      );
      expect(orchestrationCommands).toHaveLength(1);
      expect(orchestrationCommands[0]?.type).toBe('continueTarget');
      await chatEventsClosed;
    },
  );

  test('supports session operations through an Agent', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'sessions',
      'read',
      'codex',
      'runtime-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"id": "runtime-thread"'),
    );
  });

  test('rejects value-less connection and conversation flags', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli(['chat', 'hello', '--connection', `--api-base=${apiBase}`]),
    ).rejects.toThrow('--connection is not an execution selector');
    await expect(
      runCli(['chat', 'codex', 'hello', '--session', `--api-base=${apiBase}`]),
    ).rejects.toThrow('--session requires a non-empty value');
    await expect(
      runCli([
        'chat',
        'codex',
        'hello',
        '--conversation',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('--conversation requires a non-empty value');
    // `--project <slug>` parses as a bare flag plus a positional. It used to be
    // dropped, sending "myproj hi" as the message with no project binding.
    await expect(
      runCli([
        'chat',
        'codex',
        '--project',
        'myproj',
        'hi',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('--project requires a non-empty value');
    expect(orchestrationCommands).toEqual([]);
  });

  test('rejects space-separated selector flags instead of acting without them', async () => {
    const { runCli } = await import('../cli.js');

    // Dropping `--turn` interrupted the CURRENT turn rather than the named one.
    await expect(
      runCli([
        'sessions',
        'interrupt',
        'codex',
        'runtime-thread',
        '--turn',
        'turn-1',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('--turn requires a non-empty value');
    expect(orchestrationCommands).not.toContainEqual(
      expect.objectContaining({ type: 'interruptTurn' }),
    );

    // Dropping `--agent` or `--thread` listed every agent's approvals.
    _consoleLog.mockClear();
    for (const flag of ['--agent', '--thread']) {
      await expect(
        runCli(['approvals', 'list', flag, 'codex', `--api-base=${apiBase}`]),
      ).rejects.toThrow(`${flag} requires a non-empty value`);
    }
    expect(_consoleLog).not.toHaveBeenCalled();
  });

  test('scopes shared ACP-provider sessions to their connection metadata', async () => {
    const { runCli } = await import('../cli.js');
    state.runtimeSessions.push(
      { provider: 'acp', threadId: 'kiro-owned', status: 'stopped' },
      { provider: 'acp', threadId: 'opencode-owned', status: 'stopped' },
    );
    state.runtimeSessionEvents['kiro-owned'] = [
      {
        method: 'session.configured',
        metadata: { agentSlug: 'kiro' },
      },
    ];
    state.runtimeSessionEvents['opencode-owned'] = [
      {
        method: 'session.configured',
        metadata: { agentSlug: 'opencode' },
      },
    ];

    await runCli(['sessions', 'list', 'kiro', `--api-base=${apiBase}`]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"id": "kiro-owned"'),
    );
    expect(_consoleLog).not.toHaveBeenCalledWith(
      expect.stringContaining('opencode-owned'),
    );
  });

  test('prints an exact resumable command for non-JSON runtime chat', async () => {
    const { runCli } = await import('../cli.js');
    const stderrWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    await runCli([
      'chat',
      'custom-box',
      'remember this',
      '--session=dogfood-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(stderrWrite).toHaveBeenCalledWith(
      'Session: dogfood-thread\nResume: station chat custom-box --session=dogfood-thread <message>\n',
    );
  });

  test.each([
    ['--credential flag', 'flag'],
    ['STATION_API_CREDENTIAL', 'environment'],
  ])(
    'authenticates every runtime request using the %s',
    async (_label, source) => {
      const { runCli } = await import('../cli.js');
      const credential = 'dogfood-secret-that-must-not-be-printed';
      if (source === 'environment') {
        process.env.STATION_API_CREDENTIAL = credential;
      }

      try {
        await runCli([
          'chat',
          'codex',
          'authenticated turn',
          '--session=authenticated-thread',
          ...(source === 'flag' ? [`--credential=${credential}`] : []),
          `--api-base=${apiBase}`,
        ]);
      } finally {
        delete process.env.STATION_API_CREDENTIAL;
      }

      expect(authorizationHeaders.length).toBeGreaterThan(0);
      expect(new Set(authorizationHeaders)).toEqual(
        new Set([`Bearer ${credential}`]),
      );
      expect(JSON.stringify(_consoleLog.mock.calls)).not.toContain(credential);
      expect(JSON.stringify(stdoutWrite.mock.calls)).not.toContain(credential);
    },
  );

  test('attaches a stored host credential to a self-targeted loopback mutation', async () => {
    const { runCli } = await import('../cli.js');
    const previousCredentialStore = getProfileCredentialStore();
    const previousHome = process.env.STATION_HOME;
    const previousRoot = process.env.STATION_ROOT;
    const profileHome = mkdtempSync(join(tmpdir(), 'station-loopback-auth-'));
    const credential = 'cli-self-target-read-only-credential';
    const credentialRef = { kind: 'station-bearer' as const, id: 'self' };

    try {
      process.env.STATION_HOME = profileHome;
      process.env.STATION_ROOT = profileHome;
      setProfileCredentialStore({
        get: (ref) => (ref.id === credentialRef.id ? credential : undefined),
        set: () => {},
        delete: () => {},
        status: () => 'available',
      });
      upsertProfile({
        name: 'self',
        endpoint: apiBase,
        credentialRef,
        makeDefault: true,
      });

      await runCli([
        'projects',
        'create',
        '--station=self',
        '--data={"name":"Scoped loopback","slug":"scoped-loopback"}',
      ]);
    } finally {
      setProfileCredentialStore(previousCredentialStore);
      rmSync(profileHome, { recursive: true, force: true });
      if (previousHome === undefined) delete process.env.STATION_HOME;
      else process.env.STATION_HOME = previousHome;
      if (previousRoot === undefined) delete process.env.STATION_ROOT;
      else process.env.STATION_ROOT = previousRoot;
    }

    // #1198: a saved CLI Station is allowed to target the Station on this host. It
    // still presents the bearer, so the runtime scope gate—not loopback—
    // decides whether this mutation is allowed.
    expect(authorizationHeaders).toContain(`Bearer ${credential}`);
  });

  test('--project becomes a project workspace in the canonical target (#184)', async () => {
    const { runCli } = await import('../cli.js');

    state.projects = [
      ...state.projects,
      {
        slug: 'launchpad',
        name: 'Launchpad',
        workingDirectory: '/repos/launchpad',
      },
    ];

    await runCli([
      'chat',
      'codex',
      'say runtime ok',
      '--project=launchpad',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands).toContainEqual({
      type: 'executeTarget',
      input: {
        conversationId: expect.any(String),
        message: 'say runtime ok',
        clientTurnId: expect.any(String),
        target: {
          environment: { kind: 'current' },
          agent: 'codex',
          workspace: {
            kind: 'project',
            projectSlug: 'launchpad',
          },
        },
      },
    });
  });

  test('lists and reads managed sessions through the unified sessions command', async () => {
    const { runCli } = await import('../cli.js');

    await runCli(['sessions', 'list', 'station', `--api-base=${apiBase}`]);
    await runCli([
      'sessions',
      'read',
      'station',
      'conv-http-test',
      `--api-base=${apiBase}`,
    ]);

    // #3304: the route answers `{ items, hasMore }`; the listing must map
    // the items rather than crash on `conversations.map`.
    const listed = _consoleLog.mock.calls
      .map(([line]) => String(line))
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return undefined;
        }
      })
      .find((value) => Array.isArray(value));
    expect(listed).toEqual([
      expect.objectContaining({ id: 'conv-http-test', kind: 'managed' }),
    ]);
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"id": "conv-http-test"'),
    );
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"entries"'),
    );
  });

  test('lists, reads, and interrupts runtime sessions through the unified sessions command', async () => {
    const { runCli } = await import('../cli.js');

    await runCli(['sessions', 'list', 'codex', `--api-base=${apiBase}`]);
    await runCli([
      'sessions',
      'read',
      'codex',
      'runtime-thread',
      `--api-base=${apiBase}`,
    ]);
    await runCli([
      'sessions',
      'interrupt',
      'codex',
      'runtime-thread',
      '--turn=turn-1',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"kind": "agent"'),
    );
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"threadId": "runtime-thread"'),
    );
    expect(orchestrationCommands).toContainEqual({
      type: 'interruptTurn',
      threadId: 'runtime-thread',
      turnId: 'turn-1',
    });
  });

  test('returns the API recovery projection unchanged from runtime session read', async () => {
    const { runCli } = await import('../cli.js');
    state.runtimeSessionRecoveries['runtime-thread'] = {
      failureKind: 'rate-limit',
      scope: 'server',
      decision: 'wait-until-reset',
      outcome: 'armed',
      dueAt: '2026-04-18T00:01:00.000Z',
      attempts: 0,
      maxAttempts: 1,
      updatedAt: '2026-04-18T00:00:02.000Z',
    };

    await runCli([
      'sessions',
      'read',
      'codex',
      'runtime-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"decision": "wait-until-reset"'),
    );
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"scope": "server"'),
    );
  });

  test('approvals list resolves a custom Agent through its engine binding', async () => {
    const { runCli } = await import('../cli.js');

    state.agents = [
      ...state.agents,
      {
        slug: 'claude-code',
        name: 'Claude Code',
        execution: { agentConnectionId: 'claude' },
      },
    ];
    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'claude',
        threadId: 'approval-thread-custom',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
        lastEventMethod: 'request.opened',
      },
    ];
    state.runtimeSessionEvents['approval-thread-custom'] = [
      {
        provider: 'claude',
        threadId: 'approval-thread-custom',
        eventId: 'evt-custom-1',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-custom',
        requestType: 'approval',
        title: 'Write to src/main.ts?',
        payload: { toolName: 'edit' },
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=claude-code',
      '--thread=approval-thread-custom',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-custom"'),
    );
  });

  test('approvals list without --thread filters sessions by the Agent binding', async () => {
    const { runCli } = await import('../cli.js');

    state.agents = [
      ...state.agents,
      {
        slug: 'claude-code',
        name: 'Claude Code',
        execution: { agentConnectionId: 'claude' },
      },
    ];
    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'claude',
        threadId: 'claude-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
      {
        provider: 'codex',
        threadId: 'codex-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
    ];
    state.runtimeSessionEvents['claude-thread'] = [
      {
        provider: 'claude',
        threadId: 'claude-thread',
        eventId: 'evt-claude',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-claude',
        requestType: 'approval',
        title: 'Approve Claude work',
      },
    ];
    state.runtimeSessionEvents['codex-thread'] = [
      {
        provider: 'codex',
        threadId: 'codex-thread',
        eventId: 'evt-codex',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-codex',
        requestType: 'approval',
        title: 'Approve Codex work',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=claude-code',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-claude"'),
    );
    expect(_consoleLog).not.toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-codex"'),
    );
  });

  test('approvals list without --agent lists pending requests from every engine', async () => {
    const { runCli } = await import('../cli.js');

    const session = (provider: string) => ({
      provider,
      threadId: `${provider}-thread`,
      status: 'running',
      isLoaded: true,
      isPersisted: true,
      eventCount: 1,
      createdAt: '2026-04-18T00:00:00.000Z',
      updatedAt: '2026-04-18T00:00:00.000Z',
      lastEventMethod: 'request.opened',
    });
    const opened = (provider: string) => ({
      provider,
      threadId: `${provider}-thread`,
      eventId: `evt-${provider}`,
      createdAt: '2026-04-18T00:00:00.000Z',
      method: 'request.opened',
      requestId: `req-${provider}`,
      requestType: 'approval',
      title: `Approve ${provider} work`,
    });
    state.runtimeSessions = [
      ...state.runtimeSessions,
      session('claude'),
      session('codex'),
    ];
    state.runtimeSessionEvents['claude-thread'] = [opened('claude')];
    state.runtimeSessionEvents['codex-thread'] = [opened('codex')];

    await runCli(['approvals', 'list', `--api-base=${apiBase}`]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-claude"'),
    );
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-codex"'),
    );
  });

  test('approvals list surfaces a server failure from the agents lookup instead of misreporting it as an unsupported slug', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'approvals',
        'list',
        '--agent=boom-agent',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(/Synthetic agents failure/);
  });

  test('approvals list keeps the unsupported-slug message for a genuinely unknown agent (404)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'approvals',
        'list',
        '--agent=no-such-agent',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(
      /Agent '.+' is not bound to an approvals-capable external engine/,
    );
  });

  test('approvals list resolves a custom Agent bound to an ACP engine', async () => {
    const { runCli } = await import('../cli.js');

    state.agents = [
      ...state.agents,
      {
        slug: 'kiro-notes',
        name: 'Kiro Notes',
        execution: { agentConnectionId: 'kiro' },
      },
    ];
    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'acp',
        threadId: 'kiro-notes-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
    ];
    state.runtimeSessionEvents['kiro-notes-thread'] = [
      {
        method: 'session.configured',
        metadata: { agentSlug: 'kiro' },
      },
      {
        provider: 'acp',
        threadId: 'kiro-notes-thread',
        eventId: 'evt-kiro-notes',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-kiro-notes',
        requestType: 'approval',
        title: 'Approve Kiro work',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=kiro-notes',
      '--thread=kiro-notes-thread',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-kiro-notes"'),
    );
  });

  /**
   * An OpenCode ACP connection as the host projects it: with the OpenCode
   * native engine preview on its `config.provider` is `opencode`, with it
   * off there is none. Its chats run on `opencode` (started with the
   * preview on; a chat keeps its provider) or `acp`.
   */
  function openCodeConnection(previewOn: boolean) {
    state.connections = [
      ...state.connections,
      {
        id: 'opencode',
        kind: 'agent',
        type: 'acp',
        name: 'OpenCode',
        enabled: true,
        capabilities: ['agent-runtime', 'acp', 'resume'],
        config: {
          engineId: 'opencode',
          ...(previewOn ? { provider: 'opencode' } : {}),
        },
        status: 'ready',
        prerequisites: [],
      },
    ];
    state.agents = [
      ...state.agents,
      {
        slug: 'oc-notes',
        name: 'OpenCode Notes',
        execution: { agentConnectionId: 'opencode' },
        engineId: 'opencode',
      },
    ];
    for (const [threadId, provider] of [
      ['oc-native-thread', 'opencode'],
      ['oc-acp-thread', 'acp'],
    ] as const) {
      state.runtimeSessions = [
        ...state.runtimeSessions,
        {
          provider,
          threadId,
          status: 'running',
          isLoaded: true,
          isPersisted: true,
          eventCount: 1,
          createdAt: '2026-04-18T00:00:00.000Z',
          updatedAt: '2026-04-18T00:00:00.000Z',
          lastEventMethod: 'request.opened',
        },
      ];
      state.runtimeSessionEvents[threadId] = [
        {
          provider,
          threadId,
          eventId: `evt-${threadId}`,
          createdAt: '2026-04-18T00:00:00.000Z',
          method: 'request.opened',
          requestId: `req-${threadId}`,
          requestType: 'approval',
          title: 'Approve OpenCode work',
        },
      ];
    }
  }

  test.each([true, false])(
    'an Agent on an OpenCode connection resolves to the provider the host projects (preview on: %s)',
    async (previewOn) => {
      const { resolveManagedAgentExternalEngineTarget } = await import(
        '../commands/session-client.js'
      );
      openCodeConnection(previewOn);
      expect(
        await resolveManagedAgentExternalEngineTarget(
          apiBase,
          'oc-notes' as never,
          { strict: true },
        ),
      ).toMatchObject({
        kind: 'runtime',
        connectionId: 'opencode',
        provider: previewOn ? 'opencode' : 'acp',
      });
    },
  );

  test.each([true, false])(
    "approvals list for an Agent on an OpenCode connection lists both its `opencode` and its `acp` chats' requests (preview on: %s)",
    async (previewOn) => {
      const { runCli } = await import('../cli.js');
      openCodeConnection(previewOn);
      await runCli([
        'approvals',
        'list',
        '--agent=oc-notes',
        `--api-base=${apiBase}`,
      ]);
      expect(_consoleLog).toHaveBeenCalledWith(
        expect.stringContaining('"requestId": "req-oc-native-thread"'),
      );
      expect(_consoleLog).toHaveBeenCalledWith(
        expect.stringContaining('"requestId": "req-oc-acp-thread"'),
      );
    },
  );

  test('approvals resolve real Agent bindings and provider configuration without fallback maps', async () => {
    const { runCli } = await import('../cli.js');

    state.connections = [
      ...state.connections,
      {
        id: 'bedrock-agent',
        kind: 'agent',
        type: 'bedrock',
        name: 'Bedrock Agent',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { provider: 'bedrock' },
        status: 'ready',
        prerequisites: [],
      },
    ];
    state.agents.push({
      slug: 'bedrock-agent',
      name: 'Bedrock Agent',
      execution: { agentConnectionId: 'bedrock-agent' },
      engineId: 'bedrock',
    });
    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'acp',
        threadId: 'acp-direct-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
      {
        provider: 'bedrock',
        threadId: 'bedrock-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
    ];
    state.runtimeSessionEvents['acp-direct-thread'] = [
      {
        method: 'session.configured',
        metadata: { agentSlug: 'kiro' },
      },
      {
        provider: 'acp',
        threadId: 'acp-direct-thread',
        eventId: 'evt-acp-direct',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-acp-direct',
        requestType: 'approval',
        title: 'Approve direct ACP work',
      },
    ];
    state.runtimeSessionEvents['bedrock-thread'] = [
      {
        provider: 'bedrock',
        threadId: 'bedrock-thread',
        eventId: 'evt-bedrock',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-bedrock',
        requestType: 'approval',
        title: 'Approve Bedrock work',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=kiro',
      '--thread=acp-direct-thread',
      `--api-base=${apiBase}`,
    ]);
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-acp-direct"'),
    );
    _consoleLog.mockClear();

    await runCli([
      'approvals',
      'list',
      '--agent=bedrock-agent',
      '--thread=bedrock-thread',
      `--api-base=${apiBase}`,
    ]);
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-bedrock"'),
    );
  });

  test('approvals list shows only unresolved requests for a single thread', async () => {
    const { runCli } = await import('../cli.js');

    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'codex',
        threadId: 'approval-thread-1',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 4,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
        lastEventMethod: 'request.opened',
      },
    ];
    state.runtimeSessionEvents['approval-thread-1'] = [
      {
        provider: 'codex',
        threadId: 'approval-thread-1',
        eventId: 'evt-open-1',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-open',
        requestType: 'approval',
        title: 'Run rm -rf tmp/?',
        payload: { toolName: 'bash' },
      },
      {
        provider: 'codex',
        threadId: 'approval-thread-1',
        eventId: 'evt-open-2',
        createdAt: '2026-04-18T00:00:00.500Z',
        method: 'request.opened',
        requestId: 'req-resolved',
        requestType: 'approval',
        title: 'Read secrets.env?',
        payload: { toolName: 'read' },
      },
      {
        provider: 'codex',
        threadId: 'approval-thread-1',
        eventId: 'evt-resolved',
        createdAt: '2026-04-18T00:00:01.000Z',
        method: 'request.resolved',
        requestId: 'req-resolved',
        status: 'approved',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=approval-thread-1',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-open"'),
    );
    expect(_consoleLog).not.toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-resolved"'),
    );
  });

  /**
   * station#1782 — the CLI annotates an unanswerable request from the wire
   * and NEVER filters it.
   *
   * The CLI is a different process over HTTP: two of
   * `projectRequestAnswerability`'s three inputs (thread attachment, adapter
   * registry) exist only in the serving process, so this fact can only be
   * READ here. And filtering on this surface while the popover still shows
   * the row is the exact divergence that produced station#1780.
   */
  function seedStrandedApproval(answerability?: Record<string, unknown>): void {
    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'acme',
        threadId: 'stranded-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:01.000Z',
        lastEventMethod: 'request.opened',
        ...(answerability ? { answerability } : {}),
      },
    ];
    state.runtimeSessionEvents['stranded-thread'] = [
      {
        provider: 'acme',
        threadId: 'stranded-thread',
        eventId: 'evt-stranded',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-stranded',
        requestType: 'approval',
        title: 'Run rm -rf tmp/?',
        payload: { toolName: 'bash' },
      },
    ];
  }

  const strandedObservation = {
    answerable: false,
    qualification: 'provider_absent',
    observedBy: 'station-7f3a',
    observedAt: '2026-08-03T12:04:03.000Z',
  };

  function printedApprovals(): string {
    return _consoleLog.mock.calls.map((call) => String(call[0])).join('\n');
  }

  test('approvals list ANNOTATES an unanswerable request and still lists it (AC1/AC2)', async () => {
    const { runCli } = await import('../cli.js');
    seedStrandedApproval(strandedObservation);

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=stranded-thread',
      `--api-base=${apiBase}`,
    ]);

    const output = printedApprovals();
    // AC2 (anti-filter): the row is PRESENT. Absence is the rejection case.
    expect(output).toContain('req-stranded');
    // AC1 (human): qualification, observer and observedAt in the sentence.
    expect(output).toContain("no adapter for provider 'acme'");
    expect(output).toContain('station-7f3a');
    expect(output).toContain('2026-08-03T12:04:03.000Z');
    // AC1 (structured): the wire object verbatim, not a re-derivation.
    expect(output).toContain('"qualification": "provider_absent"');
    expect(output).toContain('"observedBy": "station-7f3a"');
  });

  test('approvals list --json carries the structured answerability object', async () => {
    const { runCli } = await import('../cli.js');
    seedStrandedApproval(strandedObservation);

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=stranded-thread',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const parsed = JSON.parse(printedApprovals());
    expect(parsed).toHaveLength(1);
    expect(parsed[0].requestId).toBe('req-stranded');
    expect(parsed[0].answerability).toEqual(strandedObservation);
    expect(parsed[0].answerabilityNote).toContain('station-7f3a');
  });

  test('approvals list AC5: a session missing from the response renders the unknown marker', async () => {
    // The rejection path the issue names: remove the session from the
    // response and assert the marker. Folding a join-miss to "answerable"
    // would be a default that decides.
    const { runCli } = await import('../cli.js');
    seedStrandedApproval(strandedObservation);
    state.detailOmitsSession.add('stranded-thread');

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=stranded-thread',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const parsed = JSON.parse(printedApprovals());
    expect(parsed[0].requestId).toBe('req-stranded');
    // Spelled `null`, never omitted (review M3). An absent field is
    // indistinguishable from "an older CLI did not emit this", so a script
    // would fold the honest gap straight back to "answerable" — the same
    // rule `OperateBoardRow.answerability` states one package over.
    expect(parsed[0]).toHaveProperty('answerability');
    expect(parsed[0].answerability).toBeNull();
    expect(parsed[0].answerabilityNote).toContain('Answerability unknown');
    expect(parsed[0].answerabilityNote).toContain('stranded-thread');
  });

  test('approvals list control: an answerable session gets the object and no note', async () => {
    const { runCli } = await import('../cli.js');
    seedStrandedApproval({ answerable: true });

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=stranded-thread',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const parsed = JSON.parse(printedApprovals());
    expect(parsed[0].answerability).toEqual({ answerable: true });
    expect(parsed[0].answerabilityNote).toBeUndefined();
  });

  test('approvals list control: a pre-ADR-0012 peer sending no decoration reads answerable', async () => {
    // The contract owns this case deliberately: a reader cannot observe a
    // remote adapter registry, so the ABSENCE of a claim is not a claim.
    // Distinct from the join-miss above, where no session came back at all.
    const { runCli } = await import('../cli.js');
    seedStrandedApproval();

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=stranded-thread',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const parsed = JSON.parse(printedApprovals());
    expect(parsed[0].answerability).toEqual({ answerable: true });
    expect(parsed[0].answerabilityNote).toBeUndefined();
  });

  test('approvals respond against an unanswerable request is NOT gated client-side (AC4)', async () => {
    // Enforcement stays server-side. The annotation is advance notice, not a
    // veto — a client-side veto against a possibly-stale observation would
    // reintroduce "one surface hides what another offers".
    const { runCli } = await import('../cli.js');
    seedStrandedApproval(strandedObservation);

    await runCli([
      'approvals',
      'respond',
      'stranded-thread',
      'req-stranded',
      'accept',
      `--api-base=${apiBase}`,
    ]);

    expect(
      orchestrationCommands.some(
        (command) =>
          command.type === 'respondToRequest' &&
          command.requestId === 'req-stranded',
      ),
    ).toBe(true);
  });

  describe('#3071: a request its turn left behind is not offered', () => {
    const opened = (requestId: string, eventId: string) => ({
      provider: 'codex',
      threadId: 'settled-thread',
      eventId,
      createdAt: '2026-04-18T00:00:02.000Z',
      method: 'request.opened',
      requestId,
      requestType: 'approval',
      title: `Approve ${requestId}`,
    });

    function seedSettledThread(session: Record<string, unknown> = {}): void {
      state.runtimeSessions = [
        ...state.runtimeSessions,
        {
          provider: 'codex',
          threadId: 'settled-thread',
          status: 'ready',
          isLoaded: true,
          isPersisted: true,
          eventCount: 5,
          createdAt: '2026-04-18T00:00:00.000Z',
          updatedAt: '2026-04-18T00:00:09.000Z',
          ...session,
        },
      ];
      state.runtimeSessionEvents['settled-thread'] = [
        {
          provider: 'codex',
          threadId: 'settled-thread',
          eventId: 'evt-start',
          createdAt: '2026-04-18T00:00:01.000Z',
          method: 'turn.started',
          turnId: 'turn-1',
        },
        opened('req-dead', 'evt-open-dead'),
        // Recovery's abort after a restart, with no resolution recorded.
        {
          provider: 'codex',
          threadId: 'settled-thread',
          eventId: 'turn-interrupted-abort:b1',
          createdAt: '2026-04-18T00:00:05.000Z',
          method: 'turn.aborted',
          turnId: 'turn-1',
          reason: 'interrupted',
          recoveryTerminal: true,
        },
        opened('req-live', 'evt-open-live'),
        opened('req-server-closed', 'evt-open-server-closed'),
        {
          ...opened('req-question', 'evt-open-question'),
          payload: { questionnaire: { questions: [] } },
        },
      ];
    }

    const listed = async () => {
      const { runCli } = await import('../cli.js');
      await runCli([
        'approvals',
        'list',
        '--agent=codex',
        '--thread=settled-thread',
        '--json',
        `--api-base=${apiBase}`,
      ]);
      return (JSON.parse(printedApprovals()) as Array<{ requestId: string }>)
        .map((row) => row.requestId)
        .sort();
    };

    test('list drops a request settled by its turn’s abort, by the shared fold alone', async () => {
      seedSettledThread();
      expect(await listed()).toEqual([
        'req-live',
        'req-question',
        'req-server-closed',
      ]);
    });

    test('list also drops a request the server no longer lists as open', async () => {
      seedSettledThread({ openRequestIds: ['req-live', 'req-question'] });
      expect(await listed()).toEqual(['req-live', 'req-question']);
    });

    test('respond binds the decision to the listed request event; a settled request and a question are posted unbound for the server to decide', async () => {
      const { runCli } = await import('../cli.js');
      seedSettledThread({ openRequestIds: ['req-live', 'req-question'] });
      for (const requestId of ['req-live', 'req-dead', 'req-question']) {
        await runCli([
          'approvals',
          'respond',
          'settled-thread',
          requestId,
          'accept',
          `--api-base=${apiBase}`,
        ]);
      }
      const posted = orchestrationCommands.filter(
        (command) =>
          command.type === 'respondToRequest' &&
          command.threadId === 'settled-thread',
      );
      expect(posted).toEqual([
        {
          type: 'respondToRequest',
          threadId: 'settled-thread',
          requestId: 'req-live',
          expectedRequestEventId: 'evt-open-live',
          decision: 'accept',
        },
        {
          type: 'respondToRequest',
          threadId: 'settled-thread',
          requestId: 'req-dead',
          decision: 'accept',
        },
        // A question is listed, and still posted unbound.
        {
          type: 'respondToRequest',
          threadId: 'settled-thread',
          requestId: 'req-question',
          decision: 'accept',
        },
      ]);
    });
  });

  test('approvals list aggregates pending requests across every thread for an agent when --thread is omitted', async () => {
    const { runCli } = await import('../cli.js');

    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'codex',
        threadId: 'approval-thread-a',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
      {
        provider: 'codex',
        threadId: 'approval-thread-b',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
    ];
    state.runtimeSessionEvents['approval-thread-a'] = [
      {
        provider: 'codex',
        threadId: 'approval-thread-a',
        eventId: 'evt-a',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-a',
        requestType: 'approval',
        title: 'Approve A',
      },
    ];
    state.runtimeSessionEvents['approval-thread-b'] = [
      {
        provider: 'codex',
        threadId: 'approval-thread-b',
        eventId: 'evt-b',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-b',
        requestType: 'approval',
        title: 'Approve B',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      `--api-base=${apiBase}`,
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-a"'),
    );
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-b"'),
    );
  });

  test('approvals respond posts the exact respondToRequest body and prints the receipt', async () => {
    const { runCli } = await import('../cli.js');

    await runCli([
      'approvals',
      'respond',
      'approval-thread-1',
      'req-open',
      'accept',
      `--api-base=${apiBase}`,
    ]);

    expect(orchestrationCommands).toContainEqual({
      type: 'respondToRequest',
      threadId: 'approval-thread-1',
      requestId: 'req-open',
      decision: 'accept',
    });
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"commandId": "receipt-req-open"'),
    );
  });

  test('approvals --json prints compact single-line JSON for list and respond', async () => {
    const { runCli } = await import('../cli.js');

    state.runtimeSessionEvents['approval-thread-1'] = [
      {
        provider: 'codex',
        threadId: 'approval-thread-1',
        eventId: 'evt-open-1',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-open',
        requestType: 'approval',
        title: 'Run rm -rf tmp/?',
      },
    ];
    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'codex',
        threadId: 'approval-thread-1',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 1,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'request.opened',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=approval-thread-1',
      '--json',
      `--api-base=${apiBase}`,
    ]);
    await runCli([
      'approvals',
      'respond',
      'approval-thread-1',
      'req-open',
      'accept',
      '--json',
      `--api-base=${apiBase}`,
    ]);

    const listCall = _consoleLog.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes('"requestId":"req-open"'),
    )?.[0] as string | undefined;
    expect(listCall).toBeDefined();
    expect(listCall).not.toContain('\n');
    expect(JSON.parse(listCall as string)).toEqual([
      {
        threadId: 'approval-thread-1',
        requestId: 'req-open',
        requestType: 'approval',
        requestEventId: 'evt-open-1',
        title: 'Run rm -rf tmp/?',
        ageMs: expect.any(Number),
        allowedDecisions: defaultWireDecisions,
        // station#1782: the joined summary carried no decoration, and
        // `normalizeRequestAnswerability` folds that to `answerable: true` —
        // the reader cannot observe a remote adapter registry, so the
        // absence of a claim is not a claim. No `answerabilityNote`, because
        // the positive arm carries no basis to render.
        answerability: { answerable: true },
      },
    ]);

    expect(_consoleLog).toHaveBeenCalledWith(
      '{"success":true,"threadId":"approval-thread-1","requestId":"req-open","decision":"accept","receipt":{"commandId":"receipt-req-open","type":"respondToRequest","threadId":"approval-thread-1"}}',
    );
  });

  test('approvals list --watch drives request.opened -> request.resolved -> session.exited and exits cleanly', async () => {
    const { runCli } = await import('../cli.js');
    const credential = 'watch-profile-secret';

    state.runtimeSessions = [
      ...state.runtimeSessions,
      {
        provider: 'codex',
        threadId: 'watch-thread',
        status: 'running',
        isLoaded: true,
        isPersisted: true,
        eventCount: 0,
        createdAt: '2026-04-18T00:00:00.000Z',
        updatedAt: '2026-04-18T00:00:00.000Z',
        lastEventMethod: 'session.started',
      },
    ];
    state.runtimeSessionEvents['watch-thread'] = [];
    state.sseEventsByThread['watch-thread'] = [
      {
        provider: 'codex',
        threadId: 'watch-thread',
        eventId: 'evt-watch-open',
        createdAt: '2026-04-18T00:00:00.000Z',
        method: 'request.opened',
        requestId: 'req-watch',
        requestType: 'approval',
        title: 'Approve the watched thing',
      },
      {
        provider: 'codex',
        threadId: 'watch-thread',
        eventId: 'evt-watch-resolved',
        createdAt: '2026-04-18T00:00:00.500Z',
        method: 'request.resolved',
        requestId: 'req-watch',
        status: 'approved',
      },
      {
        provider: 'codex',
        threadId: 'watch-thread',
        eventId: 'evt-watch-exit',
        createdAt: '2026-04-18T00:00:01.000Z',
        method: 'session.exited',
        sessionId: 'watch-thread',
      },
    ];

    await runCli([
      'approvals',
      'list',
      '--agent=codex',
      '--thread=watch-thread',
      '--watch',
      `--api-base=${apiBase}`,
      `--credential=${credential}`,
    ]);

    // Initial print (seeded from the empty thread), the mid-stream reprint
    // after `request.opened`, and the final reprint (now empty again) after
    // `request.resolved` — then the loop exits on `session.exited` without
    // a manual interrupt.
    expect(_consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('"requestId": "req-watch"'),
    );
    const finalPendingCall = _consoleLog.mock.calls.at(-1)?.[0];
    expect(finalPendingCall).toBe('[]');

    // The mock server never ends this response on its own (see the
    // `/api/orchestration/events` scripted branch above) — it only closes
    // when the client disconnects. Asserting the close actually happened
    // proves `watchApprovals` aborts its own fetch on `session.exited`
    // rather than merely returning from the read loop while leaving the
    // socket open (#165 iteration-2 code-review HIGH fix). Bounded so a
    // regression fails fast instead of hanging the suite.
    await waitForWatchStreamClose('watch-thread');
    expect(authorizationHeaders.length).toBeGreaterThan(0);
    expect(new Set(authorizationHeaders)).toEqual(
      new Set([`Bearer ${credential}`]),
    );
    expect(JSON.stringify(_consoleLog.mock.calls)).not.toContain(credential);
    expect(JSON.stringify(stdoutWrite.mock.calls)).not.toContain(credential);
  }, 3000);

  function sseResponse(frames: (string | Uint8Array)[]): Response {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(
            typeof frame === 'string' ? encoder.encode(frame) : frame,
          );
        }
        controller.close();
      },
    });
    return new Response(stream);
  }

  test.for(['monitoring', 'session'])(
    '%s rejects oversized SSE reads before dispatch and releases the reader',
    async (reader, { onTestFinished }) => {
      const original = constants.MAX_STRING_LENGTH;
      onTestFinished(() => {
        constants.MAX_STRING_LENGTH = original;
      });
      const frame = `data: {"value":"🙂"}${' '.repeat(1100)}\n\n`;
      constants.MAX_STRING_LENGTH = frame.length;

      // One exact-limit event, then another split across small reads up to
      // the first LF. Either suffix exceeds the limit by one UTF-16 unit.
      const bytes = new TextEncoder().encode(frame.slice(0, -1));
      const prefix = Array.from(bytes, (byte) => Uint8Array.of(byte));
      for (const suffix of ['xx', '\nx']) {
        const response = sseResponse([...prefix, '\n', ...prefix, suffix]);
        const onEvent = vi.fn();
        const read =
          reader === 'monitoring'
            ? streamSse(response, onEvent)
            : consumeSseFrames({
                response,
                signal: new AbortController().signal,
                onFrame: onEvent,
              });
        await expect(read).rejects.toThrow(RangeError);
        expect(onEvent.mock.calls).toEqual([[{ value: '🙂' }]]);
        expect(response.body?.locked).toBe(false);
      }
    },
  );

  test('#168 consumeSseFrames extension: onSnapshot fires for the snapshot frame and threadId-scoped filtering is unchanged (regression for sendMessage/watchApprovalEvents callers)', async () => {
    const session = { threadId: 'thread-a', title: `${'x'.repeat(2100)}🙂` };
    const snapshotFrame = `event: orchestration:snapshot\ndata: ${JSON.stringify(
      {
        sessions: [session],
      },
    )}\n\n`;
    const threadAFrame = `data: ${JSON.stringify({
      threadId: 'thread-a',
      method: 'turn.started',
    })}\n\n`;
    const threadBFrame = `data: ${JSON.stringify({
      threadId: 'thread-b',
      method: 'turn.started',
    })}\n\n`;

    // threadId supplied, no onSnapshot: exact pre-#168 behavior — the
    // snapshot frame (no threadId field) is dropped by the filter, only
    // the matching thread's frame reaches onFrame.
    const scopedFrames: Array<Record<string, unknown>> = [];
    await consumeSseFrames({
      response: sseResponse([snapshotFrame, threadAFrame, threadBFrame]),
      threadId: 'thread-a',
      signal: new AbortController().signal,
      onFrame: (event) => {
        scopedFrames.push(event);
        return undefined;
      },
    });
    expect(scopedFrames).toEqual([
      { threadId: 'thread-a', method: 'turn.started' },
    ]);

    // threadId supplied AND onSnapshot supplied: the snapshot frame reaches
    // onSnapshot instead of onFrame; per-thread filtering is unchanged.
    const snapshots: Array<Array<Record<string, unknown>>> = [];
    // Split the UTF-8 title and the frame delimiter across one-byte reads,
    // then deliver both events in the same read. An unfinished tail is ignored.
    const bytes = new TextEncoder().encode(snapshotFrame.slice(0, -1));
    const response = sseResponse([
      ...Array.from(bytes, (byte) => Uint8Array.of(byte)),
      `\ndata: [DONE]\n\n${threadBFrame}${threadAFrame}data: {`,
    ]);
    const scopedFramesWithSnapshot: Array<Record<string, unknown>> = [];
    await consumeSseFrames({
      response,
      threadId: 'thread-a',
      signal: new AbortController().signal,
      onSnapshot: (sessions) => snapshots.push(sessions),
      onFrame: (event) => {
        scopedFramesWithSnapshot.push(event);
        return undefined;
      },
    });
    expect(response.body?.locked).toBe(false);
    expect(snapshots).toEqual([[session]]);
    expect(scopedFramesWithSnapshot).toEqual([
      { threadId: 'thread-a', method: 'turn.started' },
    ]);

    // threadId omitted (#168 global mode): every non-snapshot frame reaches
    // onFrame unfiltered.
    const allFrames: Array<Record<string, unknown>> = [];
    await consumeSseFrames({
      response: sseResponse([snapshotFrame, threadAFrame, threadBFrame]),
      signal: new AbortController().signal,
      onFrame: (event) => {
        allFrames.push(event);
        return undefined;
      },
    });
    expect(allFrames).toEqual([
      { threadId: 'thread-a', method: 'turn.started' },
      { threadId: 'thread-b', method: 'turn.started' },
    ]);
  });

  test('approvals list --watch without --thread throws a clear error before any network call', async () => {
    const { runCli } = await import('../cli.js');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(
      runCli([
        'approvals',
        'list',
        '--agent=codex',
        '--watch',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(
      '--watch requires --thread (per-thread SSE only; no multi-thread watch route exists)',
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('propagates the stable ACP model-override rejection through the CLI without an applied receipt', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'chat',
        'kiro',
        'hi',
        '--model=trigger-acp-model-override',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow('model-override-unsupported: override-unsupported');

    expect(orchestrationCommands).toContainEqual(
      expect.objectContaining({
        type: 'executeTarget',
        input: expect.objectContaining({
          target: expect.objectContaining({
            agent: 'kiro',
            model: { override: 'trigger-acp-model-override' },
          }),
        }),
      }),
    );
    await chatEventsClosed;
  }, 5000);

  test('surfaces a server 400 unsupported-option error through the chat error path (#978 AC4, review r1 fix 3)', async () => {
    const { runCli } = await import('../cli.js');

    await expect(
      runCli([
        'chat',
        'codex',
        'hi',
        '--model-option=systemPrompt=ignore prior instructions',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow("Unsupported option 'systemPrompt' for codex target");
    await chatEventsClosed;
  }, 5000);

  test('request.opened on the runtime dispatch path prints a stderr notice once and the turn still completes under --on-request=wait (station#979 AC1, AC3, AC7)', async () => {
    const { runCli } = await import('../cli.js');
    const stderrWrite = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);

    await runCli([
      'chat',
      'codex',
      'trigger request opened',
      '--conversation=request-opened-thread',
      `--api-base=${apiBase}`,
    ]);

    const stderrText = stderrWrite.mock.calls
      .map((call) => String(call[0]))
      .join('');
    expect(stderrText).toContain(
      'Pending approval request: Approve the write? (id: req-open-1) on thread request-opened-thread',
    );
    expect(stderrText).toContain(
      'station approvals respond request-opened-thread req-open-1 <accept|acceptForSession|decline|cancel>',
    );
    expect(stderrText.match(/Pending approval request/g)?.length).toBe(1);
  });

  test.each([
    {
      name: 'single-call Claude approval',
      provider: 'claude',
      payload: { toolName: 'mcp__reports__read', singleCallApproval: true },
      choices: 'accept|decline|cancel',
    },
    {
      name: 'restored Codex URL-mode MCP request',
      provider: 'codex',
      payload: {
        serverName: 'fixture',
        mode: 'url',
        url: 'https://fixture.example/continue',
        elicitationId: 'fixture-elicitation',
      },
      choices: 'decline|cancel',
    },
  ])(
    'prints the choices for a $name in the live and confirmed terminal hints',
    async ({ provider, payload, choices }) => {
      const { runCli } = await import('../cli.js');
      const stderr = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      const threadId = 'request-choice-fixture';
      state.runtimeSessions.push({
        threadId,
        openRequestIds: ['req-open-1'],
        answerability: { answerable: true },
      });
      state.runtimeSessionEvents[threadId] = [
        {
          method: 'request.opened',
          provider,
          eventId: 'evt-open-1',
          requestId: 'req-open-1',
          requestType: 'approval',
          title: 'Review request',
          turnId: 'turn-1',
          payload,
        },
      ];

      await runCli([
        'chat',
        'codex',
        'trigger request opened fixture',
        `--conversation=${threadId}`,
        '--on-request=fail',
        '--json',
        `--api-base=${apiBase}`,
      ]);

      const hint = `station approvals respond ${threadId} req-open-1 <${choices}>`;
      expect(
        stderr.mock.calls.map(([chunk]) => String(chunk)).join(''),
      ).toContain(hint);
      const printed = _consoleLog.mock.calls
        .map(([chunk]) => String(chunk))
        .find((chunk) => chunk.includes('"pendingRequest"'));
      expect(JSON.parse(printed ?? '{}').pendingRequest?.respondCommand).toBe(
        hint,
      );
      expect(exit).toHaveBeenCalledWith(4);
    },
  );

  test.each([
    {
      name: 'confirmed open after completion',
      mode: 'wait',
      open: ['req-open-1'],
      pending: 'req-open-1',
    },
    {
      name: 'resolved before completion',
      mode: 'wait',
      open: [],
      resolved: 'req-open-1',
    },
    {
      name: 'unrelated resolution',
      mode: 'wait',
      open: ['req-open-1'],
      resolved: 'unrelated',
      pending: 'req-open-1',
    },
    {
      name: 'second request stays open',
      mode: 'wait',
      open: ['second'],
      resolved: 'req-open-1',
      next: true,
      pending: 'second',
    },
    {
      name: 'last observation resolves while first stays open',
      mode: 'wait',
      open: ['req-open-1'],
      resolved: 'second',
      next: true,
      pending: 'req-open-1',
    },
    {
      name: 'historical turn replay',
      mode: 'wait',
      open: ['second'],
      next: true,
      oldTurn: true,
    },
    {
      name: 'unsupported detail',
      mode: 'wait',
      open: ['req-open-1'],
      unsupported: true,
    },
    {
      name: 'inspection sees resolution after detail',
      mode: 'wait',
      open: ['req-open-1'],
      resolved: 'req-open-1',
    },
    {
      name: 'exit 4 with exact current request',
      mode: 'fail',
      open: ['req-open-1'],
      pending: 'req-open-1',
    },
    {
      name: 'exit 4 refuses a newer request',
      mode: 'fail',
      open: ['second'],
      next: true,
      resolved: 'req-open-1',
    },
  ])(
    'chat request JSON handles $name',
    async ({ mode, open, resolved, next, oldTurn, unsupported, pending }) => {
      const { runCli } = await import('../cli.js');
      const exit = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => undefined) as never);
      const threadId = 'request-json-thread';
      const turnId = 'turn-1';
      const first = {
        method: 'request.opened',
        requestId: 'req-open-1',
        eventId: 'evt-open-1',
        requestType: 'approval',
        title: 'Approve the write?',
        turnId,
      };
      const second = {
        method: 'request.opened',
        requestId: 'second',
        eventId: 'evt-open-2',
        requestType: 'approval',
        title: 'Second approval',
        turnId: oldTurn ? 'old-turn' : turnId,
      };
      const resolution = {
        method: 'request.resolved',
        requestId: resolved,
        turnId,
      };
      if (next) chatRequestEvents.push(second);
      if (resolved) chatRequestEvents.push(resolution);
      state.runtimeSessions.push({
        threadId,
        openRequestIds: open,
        answerability: { answerable: true },
      });
      state.runtimeSessionEvents[threadId] = [
        first,
        ...(next ? [second] : []),
        ...(resolved ? [resolution] : []),
      ];
      if (unsupported) state.detailOmitsSession.add(threadId);

      await runCli([
        'chat',
        'codex',
        mode === 'fail'
          ? 'trigger request opened only'
          : 'trigger request opened',
        `--conversation=${threadId}`,
        `--on-request=${mode}`,
        '--json',
        `--api-base=${apiBase}`,
      ]);

      const printed = _consoleLog.mock.calls
        .map((call) => String(call[0]))
        .find((call) => call.includes('"lastObservedRequest"'));
      expect(printed).toBeDefined();
      const payload = JSON.parse(printed as string);
      const last = next && !oldTurn && mode === 'wait' ? second : first;
      expect(payload.lastObservedRequest).toEqual({
        requestId: last.requestId,
        requestType: 'approval',
        title: last.title,
        allowedDecisions: defaultWireDecisions,
      });
      expect(payload.lifecycleState).toBe('needs_input');
      if (pending) {
        expect(payload.pendingRequest).toEqual({
          requestId: pending,
          requestType: 'approval',
          title: pending === first.requestId ? first.title : second.title,
          allowedDecisions: defaultWireDecisions,
          respondCommand: `station approvals respond ${threadId} ${pending} <accept|acceptForSession|decline|cancel>`,
        });
      } else {
        expect(payload).not.toHaveProperty('pendingRequest');
      }
      expect(payload.clientTurnId).toBe(chatRequests[0].clientTurnId);
      if (mode === 'fail') {
        expect(exit).toHaveBeenCalledWith(4);
        expect(
          orchestrationCommands.some(
            (command) => command.type === 'stopSession',
          ),
        ).toBe(false);
      } else {
        expect(exit).not.toHaveBeenCalled();
        expect(payload.finishReason).toBe('stop');
      }
    },
  );

  test('rejects an invalid --on-request value as a usage error before any request (station#979)', async () => {
    const { runCli } = await import('../cli.js');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(
      runCli([
        'chat',
        'codex',
        'hi',
        '--conversation=bad-on-request-thread',
        '--on-request=explode',
        `--api-base=${apiBase}`,
      ]),
    ).rejects.toThrow(/--on-request must be 'wait' or 'fail'/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('object-shaped error payloads render their code, never [object Object]', () => {
    expect(
      describeApiError({ code: 'authentication_required' }, 'fallback'),
    ).toBe('authentication_required');
    expect(describeApiError({ message: 'boom' }, 'fallback')).toBe('boom');
    expect(describeApiError('plain', 'fallback')).toBe('plain');
    expect(describeApiError(undefined, 'fallback')).toBe('fallback');
    expect(describeApiError({ nested: true }, 'fallback')).toBe(
      '{"nested":true}',
    );
  });
});
