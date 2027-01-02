import type { ProjectMetadata } from '@kontourai/station-contracts/project';
import { Hono } from 'hono';
import { ProjectNotFoundError } from '../../domain/project-file-transactions.js';
import {
  runsOnThisComputer,
  searchDestination,
  searchDestinationLabel,
} from '../../knowledge-index/search-destination.js';
import { isOperatorActingInPerson } from '../../security/narrowed-operator-device.js';
import { findUsableCapabilityConnection } from '../../services/connections/capability-connection.js';
import type { ProviderService } from '../../services/connections/provider-service.js';
import type { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import {
  errorMessage,
  getBody,
  knowledgeSearchSchema,
  validate,
} from '../schemas/schemas.js';

/** A Project deleted since the list was read must not stop all the others. */
function unlessGone<T>(read: Promise<T[]>): Promise<T[]> {
  return read.catch((error: unknown) => {
    if (error instanceof ProjectNotFoundError) return [];
    throw error;
  });
}

export { runsOnThisComputer } from '../../knowledge-index/search-destination.js';

type ReadableProject = Pick<ProjectMetadata, 'id' | 'slug' | 'name'>;

export function createCrossProjectKnowledgeRoutes(
  knowledgeService: KnowledgeService,
  projectsForCaller: {
    listProjects(
      request: Request,
    ): ReadableProject[] | Promise<ReadableProject[]>;
  },
  providerService: ProviderService,
  automaticStatus?: () => {
    notice?: string;
    added?: number;
    paused?: boolean;
    enabled: boolean;
  },
) {
  const app = new Hono();
  const snapshot = async (request: Request) =>
    (await projectsForCaller.listProjects(request)).map(
      ({ id, slug, name }) => ({ id, slug, name }),
    );
  // Both the aggregate and a single result can disclose a Project. Keep
  // the ID and slug together across document reads and response delivery.
  const guard = (
    request: Request,
    expected: ReadableProject[],
    response: Response,
  ) =>
    guardProjectResponse(response, async () => {
      const current = await projectsForCaller.listProjects(request);
      const ids = new Map(current.map(({ slug, id }) => [slug, id]));
      return expected.every(
        ({ slug, id }) => ids.has(slug) && ids.get(slug) === id,
      );
    });

  app.get('/status', async (c) => {
    try {
      const connections = providerService.listProviderConnections();
      // The same lookup the runtime builds its providers from, so the page
      // never names a connection the index would skip.
      const vectorDbConn =
        findUsableCapabilityConnection(connections, 'vectordb') ?? null;
      const embeddingConn =
        findUsableCapabilityConnection(connections, 'embedding') ?? null;

      // Bind the description and the agreement to the same snapshot, before
      // document reads yield to a possible provider change.
      const automaticSearch = automaticStatus && {
        ...automaticStatus(),
        destination: searchDestination(embeddingConn ?? undefined),
        canChange: isOperatorActingInPerson(c.req.raw),
      };
      const projects = await snapshot(c.req.raw);
      let totalDocuments = 0;
      let totalChunks = 0;
      // Projects that hold at least one indexed file, and the most recent
      // change to any file, so the page can say "From 3 projects" and "Last
      // updated … Acme Web" without counting projects that index nothing.
      let indexedProjectCount = 0;
      let lastIndexed: { at: number; at_iso: string; name: string } | null =
        null;
      for (const project of projects) {
        const docs = await unlessGone(
          knowledgeService.listDocuments(project.slug),
        );
        totalDocuments += docs.length;
        totalChunks += docs.reduce((sum, doc) => sum + doc.chunkCount, 0);
        if (docs.length > 0) indexedProjectCount += 1;
        for (const doc of docs) {
          const stamp = doc.updatedAt ?? doc.createdAt;
          const at = Date.parse(stamp);
          if (Number.isFinite(at) && (!lastIndexed || at > lastIndexed.at)) {
            lastIndexed = { at, at_iso: stamp, name: project.name };
          }
        }
      }

      return guard(
        c.req.raw,
        projects,
        c.json({
          success: true,
          data: {
            ...(automaticSearch && { automaticSearch }),
            vectorDb: vectorDbConn
              ? {
                  id: vectorDbConn.id,
                  name: vectorDbConn.name,
                  type: vectorDbConn.type,
                  enabled: vectorDbConn.enabled,
                }
              : null,
            embedding: embeddingConn
              ? {
                  id: embeddingConn.id,
                  name: embeddingConn.name,
                  type: embeddingConn.type,
                  enabled: embeddingConn.enabled,
                  runsHere: runsOnThisComputer(embeddingConn),
                  destinationLabel: searchDestinationLabel(embeddingConn),
                }
              : null,
            stats: {
              totalDocuments,
              totalChunks,
              projectCount: projects.length,
              indexedProjectCount,
              lastIndexedAt: lastIndexed?.at_iso ?? null,
              lastIndexedProjectName: lastIndexed?.name ?? null,
            },
          },
        }),
      );
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/search', validate(knowledgeSearchSchema), async (c) => {
    try {
      const { query, topK = 5, namespace } = getBody(c);
      const projects = await snapshot(c.req.raw);
      const allResults: Array<{ projectSlug: string; results: any[] }> = [];

      for (const project of projects) {
        const results = await unlessGone(
          knowledgeService.searchDocuments(
            project.slug,
            query,
            topK,
            namespace,
          ),
        );
        if (results.length > 0) {
          allResults.push({ projectSlug: project.slug, results });
        }
      }

      return guard(
        c.req.raw,
        projects,
        c.json({ success: true, data: allResults }),
      );
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
