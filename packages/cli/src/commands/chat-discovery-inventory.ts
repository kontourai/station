import type { ConversationListItem } from '@kontourai/station-contracts/orchestration';
import { SESSION_LIFECYCLE_STATES } from '@kontourai/station-contracts/session-lifecycle';
import { listConversationInventory } from '@kontourai/station-sdk/client';
import { ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { chatRelations } from './chat-inspection-lineage.js';
import { chatSummary, lookupChat } from './chat-inspection-summary.js';
import {
  type ChatRequestOptions,
  cursor,
  id,
  limit,
} from './chat-mcp-tools.js';

export const filters = {
  projectSlug: id.optional(),
  agentSlug: id.optional(),
  engine: id.optional(),
  model: id.optional(),
  statuses: z.array(z.enum(SESSION_LIFECYCLE_STATES)).min(1).max(20).optional(),
  titleContains: id.optional(),
  branch: id.optional(),
  hasPullRequest: z.boolean().optional(),
  updatedAfter: z.iso.datetime({ offset: true }).optional(),
  includeArchived: z.boolean().optional(),
  includeForks: z.boolean().optional(),
  includeSubagents: z.boolean().optional(),
  parentChatId: id.optional(),
  rootChatId: id.optional(),
  cursor,
  limit,
};
type Filters = z.output<z.ZodObject<typeof filters>>;

/** The runtime index ranks one row per chat. Store pages omit files continued in runtime. */
export async function chatInventory(
  base: string,
  query: Pick<Filters, 'limit' | 'cursor'>,
  opts: ChatRequestOptions,
) {
  const raw = query.cursor;
  if (raw && !/^(store|runtime):.{0,4096}$/.test(raw))
    throw new ProtocolError(-32602, 'Invalid chat cursor.');
  const source = raw?.startsWith('store:') ? 'store' : 'runtime';
  const page = await listConversationInventory(base, {
    ...opts,
    source,
    excludeRuntime: source === 'store',
    cursor: raw?.slice(source.length + 1) || undefined,
    limit: query.limit ?? 25,
  });
  const nextCursor = page.nextCursor
    ? `${source}:${page.nextCursor}`
    : !page.hasMore && source === 'runtime' && page.fileHistoryAvailable
      ? 'store:'
      : null;
  const partial =
    (page.hasMore && !page.nextCursor) ||
    (source === 'runtime' && page.fileHistoryAvailable === undefined);
  return { items: page.items, nextCursor, partial };
}

function matches(row: ConversationListItem, q: Filters) {
  return (
    (!q.projectSlug || row.projectSlug === q.projectSlug) &&
    (!q.agentSlug || row.agentSlug === q.agentSlug) &&
    (!q.engine || row.provider === q.engine) &&
    (!q.model || (row.model ?? row.acceptedModel) === q.model) &&
    (!q.statuses ||
      (row.lifecycleState && q.statuses.includes(row.lifecycleState))) &&
    (!q.titleContains ||
      row.title?.toLowerCase().includes(q.titleContains.toLowerCase())) &&
    (!q.branch || row.observedWorkspace?.branch === q.branch) &&
    (q.hasPullRequest === undefined ||
      Boolean(row.pullRequests?.length) === q.hasPullRequest) &&
    (!q.updatedAfter ||
      Date.parse(row.updatedAt) > Date.parse(q.updatedAfter)) &&
    (q.includeArchived !== false || !row.archived) &&
    (q.includeSubagents !== false || !row.delegated) &&
    (q.includeForks !== false || !row.forkProvenance?.forkedFrom)
  );
}

export async function listChats(
  base: string,
  q: Filters,
  opts: ChatRequestOptions,
) {
  const page = await chatInventory(base, q, opts);
  const rows = page.items.filter((row) => matches(row, q));
  const relations =
    q.parentChatId || q.rootChatId
      ? await chatRelations(base, opts)
      : undefined;
  let partial = page.partial || !!relations?.truncated;
  const visible = new Map<string, ConversationListItem | null>(
    page.items.map((row) => [row.id, row]),
  );
  const parentOf = (row: ConversationListItem) =>
    row.forkProvenance?.forkedFrom?.sourceConversationId ??
    relations?.parentByChat.get(row.id);
  const chats = [];
  let budget = 100;
  for (const row of rows) {
    if (q.parentChatId && parentOf(row) !== q.parentChatId) continue;
    if (relations) {
      let node: ConversationListItem | null = row;
      const path = new Set([row.id]);
      while (node) {
        const parent = parentOf(node);
        if (!parent) break;
        if (
          path.has(parent) ||
          path.size > 20 ||
          (!visible.has(parent) && budget <= 0)
        ) {
          partial = true;
          node = null;
          break;
        }
        path.add(parent);
        if (!visible.has(parent)) {
          budget--;
          const found = await lookupChat(base, parent, opts);
          visible.set(parent, found);
        }
        node = visible.get(parent) ?? null;
        if (!q.rootChatId) break;
      }
      if (
        !node ||
        (q.rootChatId &&
          (node.id !== q.rootChatId ||
            (relations.truncated &&
              node.source === 'runtime' &&
              node.delegated !== false)))
      )
        continue;
    }
    chats.push(chatSummary(row));
  }
  return {
    chats,
    nextCursor: page.nextCursor,
    coverage: partial ? 'partial' : 'complete',
  };
}
