import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  UNIFIED_SEARCH_V1,
  type UnifiedSearchCandidate,
  type UnifiedSearchMatchedField,
  type UnifiedSearchOwner,
  type UnifiedSearchProvider,
  type UnifiedSearchProviderPage,
  type UnifiedSearchProviderRequest,
} from '@kontourai/station-contracts/unified-search';
import { taskBelongsToProject } from '../projects/project-local-id.js';
import type { TaskSearchProvider } from './task-search-protocol.js';
import { UNIFIED_SEARCH_LIMITS } from './unified-search-service.js';

const TASK_SCAN_LIMIT = 1_000;

export function truncateUtf8(value: string, maxBytes: number): string {
  // Display excerpts are single-line projections, not source text. Normalize
  // ordinary multiline documents before applying the public string budget.
  value = value.replace(/\s+/gu, ' ').trim();
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
  let result = '';
  let used = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');
    if (used + size > maxBytes) break;
    result += character;
    used += size;
  }
  return result.trimEnd();
}

interface AuthorizedMessageSearchMatch {
  conversationId: string;
  messageId: string;
  matchedEventId?: string;
  role: 'user' | 'assistant';
  excerpt: string;
  title?: string;
  projectSlug?: string;
  agentSlug?: string;
}

interface StationMessageSearchSource {
  /** Request-bound owner read. Runtime composition must select the isolated async reader;
   * the synchronous arm preserves compatibility for existing inert/test adapters only. */
  searchAuthorizedMessages(
    request: {
      query: string;
      limit: number;
      projectId?: string;
    },
    signal?: AbortSignal,
  ):
    | readonly AuthorizedMessageSearchMatch[]
    | Promise<readonly AuthorizedMessageSearchMatch[]>;
  /** Older answers are still being added: one can be missing. */
  olderRepliesPending?(): boolean;
}

type StationMessageSearchAuthority =
  | { mode: 'personal'; stationId: string }
  | { mode: 'hosted'; stationId: string; tenantId: string };

interface PersonalTaskSearchSource {
  /** Personal-mode TaskGraph list; hosted composition must not use this Adapter. */
  listAuthorizedTasks(): readonly TaskRecord[];
}

function stationOwner(stationId: string): UnifiedSearchOwner {
  return { kind: 'station', stationId };
}

function messageOwner(
  authority: StationMessageSearchAuthority,
): UnifiedSearchOwner {
  if (
    authority.mode === 'hosted' &&
    (typeof authority.tenantId !== 'string' || authority.tenantId.length === 0)
  ) {
    throw new TypeError('Hosted message search requires tenant authority');
  }
  return {
    kind: 'station',
    stationId: authority.stationId,
    ...(authority.mode === 'hosted' ? { tenantId: authority.tenantId } : {}),
  };
}

function queryMatchesFilter(
  request: UnifiedSearchProviderRequest,
  kind: 'task' | 'message',
): boolean {
  return !request.filters?.kinds || request.filters.kinds.includes(kind);
}

function current(now: () => string) {
  return { state: 'current' as const, observedAt: now() };
}

function taskSnippet(description: string, query: string): string {
  const text = description.replace(/\s+/gu, ' ').trim();
  const foldedIndex = text.toLowerCase().indexOf(query.toLowerCase());
  let index = 0;
  let foldedOffset = 0;
  if (foldedIndex >= 0) {
    for (const character of text) {
      const width = character.toLowerCase().length;
      if (foldedOffset + width > foldedIndex) break;
      foldedOffset += width;
      index += character.length;
    }
  }
  const before = Array.from(text.slice(0, index));
  const prefix = before.slice(-40).join('');
  const excerpt = `${before.length > 40 ? '…' : ''}${prefix}${text.slice(index)}`;
  if (Buffer.byteLength(excerpt, 'utf8') <= UNIFIED_SEARCH_LIMITS.snippetBytes)
    return excerpt;
  return `${truncateUtf8(excerpt, UNIFIED_SEARCH_LIMITS.snippetBytes - 3)}…`;
}

interface TaskMatch {
  task: TaskRecord;
  fields: UnifiedSearchMatchedField[];
  relevance: number;
  currentness: UnifiedSearchCandidate['currentness'];
}

function matchTask(
  task: TaskRecord,
  query: string,
  now: () => string,
): TaskMatch | null {
  const normalized = query.toLowerCase();
  const fields: UnifiedSearchMatchedField[] = [];
  if (task.id.toLowerCase().includes(normalized)) fields.push('id');
  if (task.title.toLowerCase().includes(normalized)) fields.push('title');
  if (task.description.toLowerCase().includes(normalized)) {
    fields.push('description');
  }
  if (fields.length === 0) return null;
  const relevance =
    task.id.toLowerCase() === normalized
      ? 1
      : fields.includes('title')
        ? task.title.toLowerCase().startsWith(normalized)
          ? 0.95
          : 0.9
        : fields.includes('description')
          ? 0.7
          : 0.6;
  return { task, fields, relevance, currentness: current(now) };
}

function taskCandidate(
  { task, fields, relevance, currentness }: TaskMatch,
  query: string,
): UnifiedSearchCandidate {
  const snippet = taskSnippet(task.description, query);
  return {
    id: task.id,
    kind: 'task',
    scope: { projectId: task.projectId, taskId: task.id },
    title: truncateUtf8(task.title, UNIFIED_SEARCH_LIMITS.titleBytes),
    ...(snippet ? { snippet } : {}),
    matchedFields: fields,
    currentness,
    relevance,
    openIntent: {
      kind: 'task',
      projectId: task.projectId,
      taskId: task.id,
    },
  };
}

/** Adapter over the existing personal TaskGraph read authority. */
export function createPersonalTaskSearchProvider(input: {
  stationId: string;
  source: PersonalTaskSearchSource;
  now?: () => string;
}): TaskSearchProvider {
  const owner = stationOwner(input.stationId);
  const now = input.now ?? (() => new Date().toISOString());
  return {
    descriptor: {
      id: 'station.tasks',
      version: '1.0.0',
      owner,
      kinds: ['task'],
    },
    async search(request): Promise<UnifiedSearchProviderPage> {
      if (request.continuation) {
        return {
          version: UNIFIED_SEARCH_V1,
          state: 'unavailable',
          reason: 'continuation-invalid',
        };
      }
      const {
        projectId,
        projectRefs = projectId ? [projectId] : undefined,
        taskRefs,
        taskId,
      } = request.filters ?? {};
      if (
        !queryMatchesFilter(request, 'task') ||
        projectRefs?.length === 0 ||
        taskRefs?.length === 0
      ) {
        return { version: UNIFIED_SEARCH_V1, state: 'available', results: [] };
      }
      const only = taskRefs && new Set(taskRefs);
      const scoped = input.source
        .listAuthorizedTasks()
        .filter(
          (task) =>
            (!projectRefs || taskBelongsToProject(task, projectRefs)) &&
            (!only || only.has(task.id)) &&
            (!taskId || task.id === taskId),
        );
      // The owner already bounds the canonical file. Select by cheap identity
      // metadata before applying the bounded content-search window.
      const exact = scoped.find(
        (task) => task.id.toLowerCase() === request.query.toLowerCase(),
      );
      const scanned = exact
        ? [
            exact,
            ...scoped
              .filter((task) => task !== exact)
              .slice(0, TASK_SCAN_LIMIT - 1),
          ]
        : scoped.slice(0, TASK_SCAN_LIMIT);
      const matches = scanned
        .map((task) => matchTask(task, request.query, now))
        .filter((match) => match !== null)
        .sort((left, right) => right.relevance - left.relevance);
      const partial =
        scoped.length > TASK_SCAN_LIMIT || matches.length > request.limit;
      return {
        version: UNIFIED_SEARCH_V1,
        state: partial ? 'partial' : 'available',
        results: matches
          .slice(0, request.limit)
          .map((match) => taskCandidate(match, request.query)),
        ...(partial ? { reason: 'result-window' } : {}),
      };
    },
  };
}

/** Adapter over the existing authority-filtered message-search index. */
export function createStationMessageSearchProvider(input: {
  authority: StationMessageSearchAuthority;
  source: StationMessageSearchSource;
  now?: () => string;
}): UnifiedSearchProvider {
  const owner = messageOwner(input.authority);
  const now = input.now ?? (() => new Date().toISOString());
  return {
    descriptor: {
      id: 'station.messages',
      version: '1.0.0',
      owner,
      kinds: ['message'],
    },
    async search(request, signal): Promise<UnifiedSearchProviderPage> {
      if (request.continuation) {
        return {
          version: UNIFIED_SEARCH_V1,
          state: 'unavailable',
          reason: 'continuation-invalid',
        };
      }
      if (!queryMatchesFilter(request, 'message')) {
        return { version: UNIFIED_SEARCH_V1, state: 'available', results: [] };
      }
      if (request.filters?.taskId) {
        return { version: UNIFIED_SEARCH_V1, state: 'available', results: [] };
      }
      const matches = await input.source.searchAuthorizedMessages(
        {
          query: request.query,
          limit: request.limit + 1,
          ...(request.filters?.projectId
            ? { projectId: request.filters.projectId }
            : {}),
        },
        signal,
      );
      if (
        request.filters?.projectId &&
        matches.some(
          (match) => match.projectSlug !== request.filters!.projectId,
        )
      ) {
        return {
          version: UNIFIED_SEARCH_V1,
          state: 'unavailable',
          reason: 'source-unavailable',
        };
      }
      const filling = input.source.olderRepliesPending?.() === true;
      const partial = filling || matches.length > request.limit;
      const results = matches.slice(0, request.limit).map((match) => ({
        id: JSON.stringify([
          match.conversationId,
          match.matchedEventId ?? match.messageId,
        ]),
        kind: 'message' as const,
        scope: {
          ...(match.projectSlug ? { projectId: match.projectSlug } : {}),
          sessionId: match.conversationId,
        },
        title: truncateUtf8(
          match.title?.trim() ||
            (match.role === 'user' ? 'Your message' : 'Agent response'),
          UNIFIED_SEARCH_LIMITS.titleBytes,
        ),
        snippet: truncateUtf8(
          match.excerpt,
          UNIFIED_SEARCH_LIMITS.snippetBytes,
        ),
        matchedFields: ['snippet' as const],
        currentness: current(now),
        relevance: 0.8,
        openIntent: {
          kind: 'session-message' as const,
          sessionId: match.conversationId,
          messageId: match.messageId,
          ...(match.matchedEventId
            ? { matchedEventId: match.matchedEventId }
            : {}),
        },
      }));
      return {
        version: UNIFIED_SEARCH_V1,
        state: partial ? 'partial' : 'available',
        results,
        // Nobody can guess that answers are missing; more results they can.
        ...(partial
          ? { reason: filling ? 'source-partial' : 'result-window' }
          : {}),
      };
    },
  };
}
