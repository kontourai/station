import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  ConversationListItem,
  ConversationOpenResolution,
} from '@kontourai/station-contracts/orchestration';
import type { ProviderDurabilityProfile } from '@kontourai/station-contracts/provider';
import type { Page } from '@playwright/test';
import {
  createLongSessionEventWindowHandler,
  type LongSessionEvent,
} from '../fixtures/long-session';
import { rejectUnexpectedFixtureRequest } from './fixture-audit';

/** A backend fixture distinct from sessionStorage seeds; callers declare writable authority. */
export async function mockRuntimeConversation(
  page: Page,
  input: {
    id: string;
    agentSlug: string;
    title: string;
    provider: string;
    model: string;
    projectSlug?: string;
    canContinue: boolean;
    callerAccess?: ConversationOpenResolution['callerAccess'];
    durability?: ProviderDurabilityProfile;
    turns: () => LongSessionEvent[][];
    /** Override the paired prompt/reply count for a still-open turn. */
    messageCount?: number;
    onWindow?: (url: string) => void;
    /** Multi-screen captures share a page and must release just their own routes. */
    cleanups?: (() => Promise<void>)[];
  },
): Promise<void> {
  const register = async (...args: Parameters<Page['route']>) => {
    const registration = await page.route(...args);
    input.cleanups?.push(() => registration.dispose());
  };
  const id = encodeURIComponent(input.id);
  // The dock can look up a chat's side-chat relation before /open resolves.
  // Both reads describe the same runtime conversation, even as turns arrive.
  const conversation = (): ConversationListItem => ({
    id: input.id,
    source: 'runtime',
    agentSlug: agentId(input.agentSlug),
    title: input.title,
    projectSlug: input.projectSlug,
    provider: input.provider,
    model: input.model,
    createdAt: '2026-07-19T10:00:00Z',
    updatedAt: '2026-07-19T10:05:00Z',
    messageCount: input.messageCount ?? input.turns().length * 2,
    mutable: false,
    answerability: { answerable: true },
  });
  await register(`**/api/conversations/${id}`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { success: true, data: conversation() } })
      : rejectUnexpectedFixtureRequest(route),
  );
  await register(`**/api/conversations/${id}/open`, async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    const item = conversation();
    const data: ConversationOpenResolution = {
      status: 'resolved',
      currentSessionId: input.id,
      execution: {
        ...(input.durability ? { durability: input.durability } : {}),
        sessionId: input.id,
        agentId: agentId(input.agentSlug),
        provider: input.provider,
        ...(input.provider === 'station-agent'
          ? {}
          : { engineConnectionId: input.provider }),
        model: input.model,
      },
      conversation: item,
      transcript: {
        available: true,
        owner: 'runtime',
        messageCount: item.messageCount,
      },
      canContinue: input.canContinue,
      callerAccess: input.callerAccess,
      answerability: { answerable: true },
      recoveryActions: [],
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data }),
    });
  });
  // This transcript fixture has no queued turns or producer assessment.
  await register(
    `**/api/orchestration/conversations/${id}/inbox`,
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { entries: [] } }),
      });
    },
  );
  await register(
    `**/api/orchestration/sessions/${id}/turns/*/basis`,
    async (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'Answer Basis unavailable',
        }),
      });
    },
  );
  await register(
    `**/api/orchestration/conversations/${id}/event-window**`,
    createLongSessionEventWindowHandler({
      threadId: input.id,
      conversationId: input.id,
      provider: input.provider,
      availableTurns: input.turns,
      onRequest: input.onWindow,
    }),
  );
  // This execution's latest-turn activity read (`useOrchestrationSession
  // ActivityQuery`): since #4864 and #4873 a Session row on Home reads its
  // plan progress from it, so any page listing this
  // session makes it. Only that exact read is modelled here; any other
  // session-keyed window falls back to a route the spec itself declared, or
  // to the fixture audit.
  const latestTurn = createLongSessionEventWindowHandler({
    threadId: input.id,
    provider: input.provider,
    availableTurns: input.turns,
  });
  await register(
    `**/api/orchestration/sessions/${id}/event-window**`,
    (route) => {
      const query = new URL(route.request().url()).searchParams;
      return route.request().method() === 'GET' &&
        query.get('direction') === 'newest' &&
        query.get('turnLimit') === '1' &&
        !query.has('cursor')
        ? latestTurn(route)
        : route.fallback();
    },
  );
  await register(
    new RegExp(`/api/orchestration/sessions/${id}/checkpoints(?:\\?.*)?$`),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
  );
}
