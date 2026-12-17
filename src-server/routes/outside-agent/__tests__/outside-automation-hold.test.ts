/**
 * #5869: an outside Agent is not a held chat's own Agent. Through the
 * outside MCP server's real composition (the isolated real-client fixture),
 * a chat an automation rule started is absent from `search_conversations`,
 * `list_active_work` and `list_project_activity`, the same as a chat outside
 * the grant, while an ordinary chat in the same Project is present. The
 * rule's start record is written to a real event store and read by the real
 * hold reader.
 */
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  outsideMcpFixture,
  outsideMcpPayload,
} from '../../../__test-utils__/outside-agent-mcp-fixture.js';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { createStationControlCallerRecordResolver } from '../../../runtime/mcp/station-control-caller.js';
import { createStationControlDispatchScope } from '../../../runtime/mcp/station-control-dispatch-scope.js';
import { createAutomationChatHold } from '../../../services/automation/automation-chat-hold.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';

const HELD = 'alpha-held';
const PLAIN = 'alpha-plain';

test('an outside Agent finds no held automation chat in search, active work or project activity; an ordinary chat in the same Project is listed', async () => {
  const fixture = await outsideMcpFixture(
    async ({ home, projects, clock, cleanup }) => {
      const eventStore = new EventStore(join(home, 'events.sqlite'));
      const orchestrationService = new OrchestrationService({
        eventStore,
        adoptionLedger: eventStore.createAdoptionLedger(),
        eventBus: new EventBus(),
        adapterRegistry: {
          register() {},
          get: () => undefined,
          list: () => [],
        },
        logger: { debug() {}, warn() {} },
        isFullAccessGrantorCurrent: () => false,
      });
      cleanup(async () => {
        await orchestrationService.shutdown();
        await expect.poll(() => eventStore.close().kind).toBe('closed');
      });
      const createdAt = new Date(clock.now - 60_000).toISOString();
      for (const threadId of [HELD, PLAIN]) {
        eventStore.appendEvent({
          eventId: `${threadId}:start`,
          threadId,
          sessionId: threadId,
          provider: 'codex',
          method: 'session.started',
          createdAt,
          metadata: {
            userId: 'operator',
            projectSlug: 'alpha',
            localProjectId: 'id-alpha',
          },
        });
        eventStore.upsertSession({
          threadId,
          provider: 'codex',
          status: 'ready',
          createdAt,
          updatedAt: createdAt,
          cwd: `/private/${threadId}`,
        });
        eventStore.appendEvent({
          eventId: `${threadId}:prompt`,
          threadId,
          turnId: `${threadId}:turn`,
          provider: 'codex',
          method: 'turn.started',
          createdAt,
          prompt: `Plan the cobalt rollout for ${threadId}.`,
        });
      }
      // What the rule's runtime writes when it reserves the Session.
      eventStore.recordAutomationRuleSessionStart({
        sessionId: HELD,
        taskId: 'rule-task',
        ruleId: 'rule-1',
        intentId: 'intent-1',
      });
      const projectIdForSlug = (slug: string) =>
        projects.find((p) => p.slug === slug)?.id;
      const conversationId = (id: string) =>
        eventStore.conversationForSession(id)?.conversationId;
      const conversationSessionIds = (id: string) =>
        eventStore.conversationSessions(id).map((session) => session.sessionId);
      const dispatchScope = createStationControlDispatchScope({
        resolveRecord: createStationControlCallerRecordResolver({
          actingPrincipal: (id) =>
            orchestrationService.resolveSessionActingPrincipal(id),
          startedMetadata: (id) =>
            orchestrationService.firstStartedMetadataOfThread(id),
          localProjectId: projectIdForSlug,
          conversationId,
        }),
        sessionOwnerId: (id) => orchestrationService.sessionRecordedOwnerId(id),
        sessionExists: (id) => orchestrationService.hasSessionStartRecord(id),
        sessionRunsHost: (id) => orchestrationService.sessionRunsHost(id),
        conversationThreads: (id) =>
          conversationSessionIds(conversationId(id) ?? id),
        conversationSessionIds,
        defaultSessionDirectory: () => undefined,
        projectIdForSlug,
        projectDirectories: () => projects,
        sessionCwd: (id) => eventStore.readSessionByThread(id)?.cwd,
        ownerMay: (owner, id) =>
          owner === 'operator' && projects.some((p) => p.id === id),
      });
      orchestrationService.initialize();
      await awaitSessionAttachmentSettled(orchestrationService);
      const transcripts = orchestrationService.createIsolatedTranscriptSearch();
      await transcripts.whenReady();
      return {
        eventStore,
        orchestrationService,
        dispatchScope,
        transcripts,
        automationChatHold: createAutomationChatHold({
          conversationForSession: (id) => eventStore.conversationForSession(id),
          conversationSessions: (id) => eventStore.conversationSessions(id),
          ruleStartFor: (id) => eventStore.readAutomationRuleSessionStart(id),
        }),
      };
    },
  );

  const { accessToken } = fixture.grant(false);
  const { response, session } = await fixture.initialize(accessToken);
  await response.text();
  const call = async (name: string, args: Record<string, unknown>) => {
    const payload = await outsideMcpPayload(
      await fixture.rpc(
        accessToken,
        'tools/call',
        { name, arguments: args },
        session,
      ),
    );
    expect(payload.error, name).toBeUndefined();
    return JSON.parse(payload.result.content[0].text).data;
  };

  const found = await call('search_conversations', { query: 'cobalt' });
  expect(
    found.results.map((row: { conversationId: string }) => row.conversationId),
  ).toEqual([PLAIN]);
  expect(JSON.stringify(found)).not.toContain(HELD);

  for (const tool of ['list_active_work', 'list_project_activity']) {
    const listed = await call(tool, {});
    expect(
      listed.sessions.map((row: { sessionId: string }) => row.sessionId),
      tool,
    ).toEqual([PLAIN]);
    expect(JSON.stringify(listed), tool).not.toContain(HELD);
  }
});
