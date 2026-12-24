import { Hono } from 'hono';
import { ProjectNotFoundError } from '../../domain/project-file-transactions.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { findUsableCapabilityConnection } from '../../services/connections/capability-connection.js';
import type { ProviderService } from '../../services/connections/provider-service.js';
import type { KnowledgeService } from '../../services/knowledge/knowledge-service.js';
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

export function createCrossProjectKnowledgeRoutes(
  knowledgeService: KnowledgeService,
  storageAdapter: IStorageAdapter,
  providerService: ProviderService,
) {
  const app = new Hono();

  app.get('/status', async (c) => {
    try {
      const connections = providerService.listProviderConnections();
      // The same lookup the runtime builds its providers from, so the page
      // never names a connection the index would skip.
      const vectorDbConn =
        findUsableCapabilityConnection(connections, 'vectordb') ?? null;
      const embeddingConn =
        findUsableCapabilityConnection(connections, 'embedding') ?? null;

      const projects = storageAdapter.listProjects();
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

      return c.json({
        success: true,
        data: {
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
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/search', validate(knowledgeSearchSchema), async (c) => {
    try {
      const { query, topK = 5, namespace } = getBody(c);
      const projects = storageAdapter.listProjects();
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

      return c.json({ success: true, data: allResults });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
