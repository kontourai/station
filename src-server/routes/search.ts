import type { SessionReadAuthority } from '@kontourai/station-contracts/tenancy';
import type { UnifiedSearchOpenResolution } from '@kontourai/station-contracts/unified-search';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod/v3';
import type { AutomationChatHoldReader } from '../services/automation/automation-chat-hold.js';
import {
  localProjectIdFor,
  projectSlugFor,
} from '../services/projects/project-local-id.js';
import type { LinkedPullRequestSearchSource } from '../services/search/linked-pull-request-search.js';
import type { RuntimeSearch } from '../services/search/runtime-search.js';
import { MAX_TASK_PROJECT_REFS } from '../services/search/task-search-protocol.js';
import { unifiedSearchReads } from '../telemetry/metrics.js';
import {
  automationChatHeldFromRequest,
  automationChatHeldReadRefusal,
} from './automation-chat-held-refusal.js';
import { getBody, validate } from './schemas/schemas.js';

const id = z.string().min(1).max(256);
const requestSchema = z
  .object({
    version: z.literal(UNIFIED_SEARCH_V1),
    query: z.string().min(2).max(256),
    filters: z
      .object({
        kinds: z
          .array(
            z.enum([
              'project',
              'task',
              'session',
              'message',
              'file',
              'output',
              'run',
              'evidence',
              'receipt',
              'contribution',
            ]),
          )
          .max(10)
          .optional(),
        projectId: id.optional(),
        taskId: id.optional(),
      })
      .strict()
      .optional(),
    continuations: z
      .array(
        z
          .object({ providerId: id, token: z.string().min(1).max(4096) })
          .strict(),
      )
      .max(2)
      .optional(),
  })
  .strict();
const openSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), projectId: id, taskId: id }).strict(),
  z.object({ kind: z.literal('session'), sessionId: id }).strict(),
  z
    .object({
      kind: z.literal('session-message'),
      sessionId: id,
      matchedEventId: id,
    })
    .strict(),
]);

type ReadableProject = { id: string; slug: string };

function findProject(
  projects: readonly ReadableProject[],
  identity: string,
): ReadableProject | undefined {
  const lookup = { listProjects: () => projects };
  const id = localProjectIdFor(lookup, identity);
  const slug = projectSlugFor(lookup, identity);
  return id && slug ? { id, slug } : undefined;
}

function findReadableProject(
  catalogue: readonly ReadableProject[],
  readable: readonly ReadableProject[],
  identity: string,
) {
  const project = findProject(catalogue, identity);
  return project &&
    readable.some(({ id, slug }) => id === project.id && slug === project.slug)
    ? project
    : undefined;
}

function readableTaskRefs(
  catalogue: readonly ReadableProject[],
  projects: readonly ReadableProject[],
) {
  const ids = new Set(catalogue.map(({ id }) => id));
  return [
    ...new Set(
      projects.flatMap(({ id, slug }) => (ids.has(slug) ? [id] : [id, slug])),
    ),
  ];
}

function unknownProject(c: Context) {
  return c.json(
    { success: false, error: 'Unknown project', code: 'project_not_found' },
    400,
  );
}

function searchUnavailable(c: Context) {
  return c.json({ success: false, error: 'Search unavailable' }, 503);
}

/** Read-only transport. Neither owner identity nor authority is accepted from JSON. */
export function createSearchRoutes(
  search: RuntimeSearch | undefined,
  options: {
    readAuthorityForRequest: (request: Request) => SessionReadAuthority;
    isRequestPrincipalCurrent: (request: Request) => boolean;
    listProjects: () => readonly ReadableProject[];
    readableProjects: (request: Request) => Promise<readonly ReadableProject[]>;
    usesOperatorProjectRules: (request: Request) => Promise<boolean>;
    /**
     * The Tasks shared in the Projects this person may read. Being in a
     * Project shows nobody a Task that wasn't shared, here as on its page.
     */
    sharedTaskIds: (request: Request) => Promise<readonly string[]>;
    linkedPullRequests?: () => LinkedPullRequestSearchSource | undefined;
    /**
     * #5869: another chat's Agent gets no hit from a chat an automation rule
     * started that is held: the row is left out, since its snippet, title
     * and message anchor all come from that chat. A person sees it as before.
     */
    automationChatHold?: Pick<
      AutomationChatHoldReader,
      'heldFrom' | 'forConversation' | 'peerStationRequest'
    >;
  },
) {
  const heldFrom = (request: Request, sessionId: string | undefined) =>
    sessionId !== undefined &&
    automationChatHeldFromRequest(
      options.automationChatHold,
      request,
      sessionId,
    );
  const hitSession = (hit: {
    scope?: { sessionId?: string };
    openIntent: { kind: string; sessionId?: string };
  }) =>
    hit.scope?.sessionId ??
    ('sessionId' in hit.openIntent ? hit.openIntent.sessionId : undefined);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  const context = (request: Request) => ({
    authority: options.readAuthorityForRequest(request),
    current: () => options.isRequestPrincipalCurrent(request),
    signal: request.signal,
  });
  app.post(
    '/read-message',
    validate(
      z
        .object({
          sessionId: id,
          matchedEventId: id,
          continuation: z.string().min(1).max(256).optional(),
        })
        .strict(),
      { maxBodyBytes: 12 * 1024 },
    ),
    async (c) => {
      if (!search || !options.isRequestPrincipalCurrent(c.req.raw))
        return c.json({ success: false, error: 'Search unavailable' }, 503);
      const body = getBody(c);
      const result = await search.readMessagePage(body, context(c.req.raw));
      // Decided after the owner-scoped read, so it says nothing more.
      if (result.state === 'available' && heldFrom(c.req.raw, body.sessionId))
        return automationChatHeldReadRefusal(c);
      unifiedSearchReads.add(1, {
        operation: 'read-message',
        outcome: result.state,
      });
      if (!options.isRequestPrincipalCurrent(c.req.raw))
        return c.json({ success: false, error: 'Search unavailable' }, 503);
      return c.json({ success: true, data: result });
    },
  );
  app.post(
    '/',
    validate(requestSchema, { maxBodyBytes: 12 * 1024 }),
    async (c) => {
      if (!search || !options.isRequestPrincipalCurrent(c.req.raw))
        return c.json({ success: false, error: 'Search unavailable' }, 503);
      const request = getBody(c);
      const raw = c.req.raw;
      const projectIdentity = request.filters?.projectId;
      try {
        const operator = await options.usesOperatorProjectRules(raw);
        const projects =
          projectIdentity === undefined && operator
            ? []
            : await options.readableProjects(raw);
        const catalogue =
          projectIdentity === undefined && operator
            ? []
            : options.listProjects();
        const project =
          projectIdentity === undefined
            ? undefined
            : findReadableProject(catalogue, projects, projectIdentity);
        if (projectIdentity !== undefined && !project) return unknownProject(c);

        const projectRefs =
          project || !operator
            ? readableTaskRefs(catalogue, project ? [project] : projects)
            : undefined;
        const taskRefs = operator
          ? undefined
          : await options.sharedTaskIds(raw);
        if (projectRefs && projectRefs.length > MAX_TASK_PROJECT_REFS)
          return searchUnavailable(c);

        const result = await search.search(
          project
            ? {
                ...request,
                filters: { ...request.filters, projectId: project.slug },
              }
            : request,
          { ...context(raw), linkedPullRequests: options.linkedPullRequests },
          projectRefs,
          taskRefs,
        );
        unifiedSearchReads.add(1, {
          operation: 'search',
          outcome: result.state,
        });

        if (project && projectIdentity !== undefined) {
          const current = await options.readableProjects(raw);
          const currentCatalogue = options.listProjects();
          const match = findReadableProject(
            currentCatalogue,
            current,
            projectIdentity,
          );
          if (!match || match.id !== project.id || match.slug !== project.slug)
            return unknownProject(c);
          const currentRefs = readableTaskRefs(currentCatalogue, [match]);
          if (projectRefs?.some((ref) => !currentRefs.includes(ref)))
            return unknownProject(c);
        } else if (operator) {
          if (!(await options.usesOperatorProjectRules(raw)))
            return searchUnavailable(c);
        } else if (projectRefs?.length) {
          const current = await options.readableProjects(raw);
          const currentRefs = new Set(
            readableTaskRefs(options.listProjects(), current),
          );
          if (projectRefs.some((ref) => !currentRefs.has(ref)))
            return searchUnavailable(c);
        }
        if (!options.isRequestPrincipalCurrent(raw))
          return searchUnavailable(c);
        if (result.state === 'invalid')
          return c.json(
            { success: false, error: 'Invalid search request' },
            400,
          );
        // A Task that stopped being shared meanwhile is left out, like a hit
        // from a held chat; the rest of the answer stands.
        const stillShared =
          taskRefs && new Set(await options.sharedTaskIds(raw));
        if (!options.isRequestPrincipalCurrent(raw))
          return searchUnavailable(c);
        return c.json({
          success: true,
          data: {
            ...result,
            results: result.results.filter(
              (hit) =>
                !heldFrom(raw, hitSession(hit)) &&
                (hit.kind !== 'task' ||
                  !stillShared ||
                  stillShared.has(hit.scope?.taskId ?? '')),
            ),
          },
        });
      } catch {
        return searchUnavailable(c);
      }
    },
  );
  app.post(
    '/resolve-open',
    validate(openSchema, { maxBodyBytes: 12 * 1024 }),
    async (c) => {
      if (!search || !options.isRequestPrincipalCurrent(c.req.raw))
        return c.json({ success: false, error: 'Search unavailable' }, 503);
      const locator = getBody(c);
      const raw = c.req.raw;
      const missing: UnifiedSearchOpenResolution = { state: 'not-found' };
      try {
        const project =
          locator.kind === 'task'
            ? findReadableProject(
                options.listProjects(),
                await options.readableProjects(raw),
                locator.projectId,
              )
            : undefined;
        const mayOpenTask = async (taskId: string) =>
          (await options.usesOperatorProjectRules(raw)) ||
          (await options.sharedTaskIds(raw)).includes(taskId);
        if (
          locator.kind === 'task' &&
          (!project || !(await mayOpenTask(locator.taskId)))
        )
          return c.json({ success: true, data: missing });
        let result = await search.open(locator, context(raw));
        if (project && locator.kind === 'task') {
          const current = await options.readableProjects(raw);
          const match = findReadableProject(
            options.listProjects(),
            current,
            locator.projectId,
          );
          if (
            !match ||
            match.id !== project.id ||
            match.slug !== project.slug ||
            !(await mayOpenTask(locator.taskId))
          )
            result = missing;
        }
        unifiedSearchReads.add(1, {
          operation: 'resolve-open',
          outcome: result.state,
        });
        if (!options.isRequestPrincipalCurrent(raw))
          return searchUnavailable(c);
        return c.json({ success: true, data: result });
      } catch {
        return searchUnavailable(c);
      }
    },
  );
  return app;
}
