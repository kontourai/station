import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  ConversationHistoryLink,
  ConversationHistoryLinkDecision,
  LinkedConversationPage,
  LinkedConversationText,
} from '@kontourai/station-contracts/environment-security';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import {
  mutateJsonFile,
  readJsonFile,
} from '@kontourai/station-shared/json-file-storage';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { z } from 'zod';
import type {
  ConversationHistoryCursor,
  EventStore,
} from '../orchestration/event-store.js';

const record = z
  .object({
    environmentId: z.string().min(1),
    deviceId: z.string().min(1),
    account: z.string().min(1),
    revision: z.string().uuid(),
    approvedAt: z.string().datetime(),
    removedAt: z.string().datetime().optional(),
  })
  .strict();
const schema = z
  .object({
    version: z.literal(1),
    records: z.array(record),
  })
  .strict();
const empty: z.infer<typeof schema> = { version: 1, records: [] };
const limits = {
  maxBytes: 2 * 1024 * 1024,
  label: 'Conversation history links',
};

export class HistoryLinkConflict extends Error {}

interface Evidence {
  environmentId: string;
  deviceId: string;
  deviceName: string;
  stationName: string;
  subject?: string;
  requester?: string;
}

function describe(evidence: Evidence, raw: unknown): ConversationHistoryLink {
  const {
    environmentId,
    deviceId,
    subject,
    stationName,
    deviceName,
    requester,
  } = evidence;
  const records = schema
    .parse(raw)
    .records.filter(
      (entry) =>
        entry.deviceId === deviceId && entry.environmentId === environmentId,
    );
  const latest = records.at(-1);
  const linked = latest && !latest.removedAt ? latest : undefined;
  const account = linked?.account ?? subject;
  if (
    records.some((entry) => entry !== latest && !entry.removedAt) ||
    (subject && subject !== account) ||
    (requester && account && requester !== account)
  )
    return { state: 'conflict' };
  if (!account) return { state: 'direct' };
  return {
    state: linked ? 'linked' : 'available',
    stationName,
    deviceName,
    via: subject ? 'tailscale' : 'direct',
    decision: {
      environmentId,
      deviceId,
      account,
      revision: latest?.revision ?? null,
      action: linked ? 'unlink' : 'link',
    },
  };
}

/** The grant belongs only to this device. Never add it to home-wide sharing. */
export class ConversationHistoryLinks {
  private readonly path: string;
  // The underlying page can end on an excluded Project row. A reversible
  // encoding would reveal its thread id and activity time to this device.
  private readonly positions = new Map<
    string,
    { owner: string; revision: string; cursor: ConversationHistoryCursor }
  >();

  remember(owner: string, revision: string, cursor: ConversationHistoryCursor) {
    const token = randomUUID();
    this.positions.set(token, { owner, revision, cursor });
    const oldest = this.positions.keys().next().value;
    if (this.positions.size > 1024 && oldest) this.positions.delete(oldest);
    return token;
  }

  position(owner: string, revision: string, token: string) {
    const saved = this.positions.get(token);
    if (!saved || saved.owner !== owner || saved.revision !== revision)
      throw new HistoryLinkConflict();
    return saved.cursor;
  }

  constructor(home: string) {
    this.path = join(home, 'security', 'linked-conversation-history.json');
  }

  current(evidence: Evidence) {
    return describe(evidence, readJsonFile(this.path, empty, limits));
  }

  async change(
    evidence: Evidence,
    decision: ConversationHistoryLinkDecision,
    assertCurrent: () => void,
  ) {
    const result = await mutateJsonFile(
      this.path,
      empty,
      (raw) => {
        const current = describe(evidence, raw);
        if (
          !('decision' in current) ||
          !isDeepStrictEqual(current.decision, decision)
        ) {
          throw new HistoryLinkConflict();
        }
        const records = schema.parse(raw).records;
        const revision = randomUUID();
        const now = new Date().toISOString();
        if (decision.action === 'link') {
          // Leave enough space to revoke every active link, even at capacity.
          if (records.length >= 1024) {
            const superseded = records.findIndex(
              (entry, index) =>
                entry.removedAt &&
                records.some(
                  (other, later) =>
                    later > index &&
                    entry.environmentId === other.environmentId &&
                    entry.deviceId === other.deviceId,
                ),
            );
            if (superseded === -1) throw new HistoryLinkConflict();
            records.splice(superseded, 1);
          }
          records.push({
            environmentId: evidence.environmentId,
            deviceId: evidence.deviceId,
            account: decision.account,
            revision,
            approvedAt: now,
          });
        } else {
          const entry = records.find(
            (row) =>
              row.revision === decision.revision &&
              row.environmentId === evidence.environmentId &&
              row.deviceId === evidence.deviceId,
          );
          if (!entry) throw new HistoryLinkConflict();
          entry.removedAt = now;
          entry.revision = revision;
        }
        return { version: 1 as const, records };
      },
      { ...limits, assertCurrent },
    );
    return describe(evidence, result);
  }
}

function oppositeOwner(
  link: Extract<ConversationHistoryLink, { decision: unknown }>,
  ownerDevice: boolean,
) {
  const { deviceId, account } = link.decision;
  // A personal owner device acts as the operator on either route. Its older
  // Tailscale chats are the only missing side of that view.
  return !ownerDevice && link.via === 'tailscale'
    ? humanPrincipal('device', deviceId, deviceId).id
    : humanPrincipal('tailscale-serve', account, account).id;
}

/** Separate from the command, usage, attachment and stream authorization paths. */
export class LinkedHistoryReader {
  private readonly owner: string;
  private readonly environmentId: string;
  private readonly revision: string;

  constructor(
    private readonly store: EventStore,
    link: Extract<ConversationHistoryLink, { decision: unknown }>,
    ownerDevice: boolean,
  ) {
    if (link.state !== 'linked' || !link.decision.revision)
      throw new HistoryLinkConflict();
    this.revision = link.decision.revision;
    this.owner = oppositeOwner(link, ownerDevice);
    this.environmentId = link.decision.environmentId;
  }

  private local(id: unknown) {
    return id === undefined || id === 'local' || id === this.environmentId;
  }

  private sessions(id: string) {
    const sessions = this.store.conversationSessions(id);
    if (!sessions.length || sessions.length > 512) return;
    for (const { sessionId } of sessions) {
      if (
        this.store.findSessionOwnerUserId(sessionId) !== this.owner ||
        this.store.readConversationProjectScope(sessionId)?.projectSlug !==
          null ||
        this.store.readProjectTaskRoomExecutionBinding(sessionId)
      )
        return;
      const session = this.store.readSessionByThread(sessionId);
      if (
        !session ||
        session.ephemeral ||
        session.tenantExecutionContext ||
        session.attachedSource ||
        session.controlMode === 'read-only-attached'
      )
        return;
      const events = this.store.listEventPayloads(
        sessionId,
        ['session.started', 'session.configured'],
        false,
        true,
      );
      if (
        !events.length ||
        events.some((event) => {
          if (
            event.method !== 'session.started' &&
            event.method !== 'session.configured'
          )
            return true;
          const meta = event.metadata;
          return (
            !this.local(meta?.environmentId) ||
            [
              meta?.taskId,
              meta?.projectSlug,
              meta?.localProjectId,
              meta?.projectId,
              meta?.tenantId,
              meta?.delegation,
              meta?.delegationTitle,
            ].some((value) => value != null && value !== '')
          );
        })
      )
        return;
    }
    return sessions;
  }

  list(
    links: ConversationHistoryLinks,
    token?: string,
  ): LinkedConversationPage {
    const cursor = token
      ? links.position(this.owner, this.revision, token)
      : undefined;
    const { records, nextCursor } = this.store.listConversationHistoryPage({
      ownerUserId: this.owner,
      limit: 20,
      cursor,
    });
    return {
      conversations: records.flatMap((row) =>
        row.ownerUserId === this.owner &&
        !row.tenantId &&
        this.local(row.environmentId) &&
        this.sessions(row.conversationId)
          ? [
              {
                id: row.conversationId,
                title: row.title,
                updatedAt: row.updatedAt,
              },
            ]
          : [],
      ),
      ...(nextCursor
        ? {
            next: links.remember(this.owner, this.revision, nextCursor),
          }
        : {}),
    };
  }

  text(id: string, index?: number): LinkedConversationText | undefined {
    const sessions = this.sessions(id);
    if (!sessions) return;
    const position = index ?? sessions.length - 1;
    const session = sessions[position];
    if (!session) return;
    const result: LinkedConversationText = {
      messages: [],
      truncated: false,
      ...(position > 0 ? { previous: position - 1 } : {}),
      ...(position + 1 < sessions.length ? { next: position + 1 } : {}),
    };
    let remaining = 96_000;
    for (const { role, parts } of projectRuntimeEventsToMessages(
      this.store.listEventPayloads(session.sessionId),
    )) {
      if (role !== 'user' && role !== 'assistant') continue;
      if (parts.some((part) => part.spilledText)) result.truncated = true;
      const text = parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n')
        .trim();
      if (!text) continue;
      if (remaining === 0 || result.messages.length === 500) {
        result.truncated = true;
        break;
      }
      result.messages.push({ role, text: text.slice(0, remaining) });
      if (text.length > remaining) result.truncated = true;
      remaining -= Math.min(text.length, remaining);
    }
    return result;
  }

  stillVisible(ids: string[]) {
    return ids.every((id) => this.sessions(id) !== undefined);
  }
}
