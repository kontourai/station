import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { publishThroughOwnedFile } from '../services/orchestration/owned-staging-file.js';
import { resolveHomeDir } from '../utils/paths.js';
import type {
  IVectorDbProvider,
  VectorDocument,
  VectorSearchResult,
} from './llm/model-provider-types.js';

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0,
    normA = 0,
    normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function vectorsFile(dataDir: string, namespace: string): string {
  return join(dataDir, namespace, 'vectors.json');
}

function loadDocs(dataDir: string, namespace: string): VectorDocument[] {
  const file = vectorsFile(dataDir, namespace);
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, 'utf-8')) as VectorDocument[];
}

function saveDocs(
  dataDir: string,
  namespace: string,
  docs: VectorDocument[],
): void {
  // Written beside it, then swapped: a full disk must not cut off what is
  // there, which would break every search in this namespace.
  const file = vectorsFile(dataDir, namespace);
  publishThroughOwnedFile(
    `${file}.${randomUUID()}.tmp`,
    JSON.stringify(docs),
    (next) => renameSync(next, file),
  );
}

/**
 * Pre-index pre-K3 file-based vector store (flat JSON per namespace under
 * `{dataDir}/vectordb/<namespace>/vectors.json`).
 *
 * Retained ONLY as the read path for data that has not yet been migrated to a
 * K2 knowledge-store root + sqlite-vec `KnowledgeIndexProvider` index
 * (ADR-0009 / K3, issue archive#201). It is deprecated as a recommended default —
 * new setups should use Knowledge stores + `station knowledge reindex`/
 * `migrate` instead.
 *
 * NEVER delete or rename the `id: 'lancedb-file'` string. Existing
 * `ProviderConnectionConfig` records of `type: 'lancedb'` depend on this
 * exact id to resolve their provider; changing it would silently break those
 * connections. Only the `displayName`/docs may be updated to reflect the
 * deprecation.
 */
export class LanceDBProvider implements IVectorDbProvider {
  readonly id = 'lancedb-file';
  readonly displayName =
    'Pre-index File Vector Store (pre-K3 — use Knowledge stores + reindex instead)';
  private dataDir: string;

  constructor({
    dataDir = join(resolveHomeDir(), 'vectordb'),
  }: { dataDir?: string } = {}) {
    this.dataDir = dataDir;
  }

  async createNamespace(namespace: string): Promise<void> {
    mkdirSync(join(this.dataDir, namespace), { recursive: true });
  }

  async deleteNamespace(namespace: string): Promise<void> {
    await rm(join(this.dataDir, namespace), { recursive: true, force: true });
  }

  async namespaceExists(namespace: string): Promise<boolean> {
    return existsSync(join(this.dataDir, namespace));
  }

  async addDocuments(namespace: string, docs: VectorDocument[]): Promise<void> {
    const existing = loadDocs(this.dataDir, namespace);
    const ids = new Set(docs.map((d) => d.id));
    const merged = [...existing.filter((d) => !ids.has(d.id)), ...docs];
    saveDocs(this.dataDir, namespace, merged);
  }

  async deleteDocuments(namespace: string, docIds: string[]): Promise<void> {
    const idSet = new Set(docIds);
    saveDocs(
      this.dataDir,
      namespace,
      loadDocs(this.dataDir, namespace).filter((d) => !idSet.has(d.id)),
    );
  }

  async documentIds(namespace: string): Promise<string[]> {
    try {
      const docs = loadDocs(this.dataDir, namespace);
      return [...new Set(docs.map((d) => String(d.metadata.docId)))];
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const file = vectorsFile(this.dataDir, namespace);
      renameSync(file, `${file}.damaged`);
      return [];
    }
  }

  async keepOnly(namespace: string, docIds: readonly string[]): Promise<void> {
    const docs = loadDocs(this.dataDir, namespace);
    const kept = docs.filter((d) => docIds.includes(String(d.metadata.docId)));
    if (kept.length < docs.length) saveDocs(this.dataDir, namespace, kept);
    // It may be the only copy of a document, until all of them are here again.
    const here = new Set(kept.map((d) => d.metadata.docId));
    if (docIds.every((id) => here.has(id)))
      rmSync(`${vectorsFile(this.dataDir, namespace)}.damaged`, {
        force: true,
      });
  }

  async search(
    namespace: string,
    query: number[],
    topK: number,
    threshold = 0,
  ): Promise<VectorSearchResult[]> {
    const docs = loadDocs(this.dataDir, namespace);
    return docs
      .map((d) => ({
        id: d.id,
        text: d.text,
        score: cosineSimilarity(query, d.vector),
        metadata: d.metadata,
      }))
      .filter((r) => r.score >= threshold)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  async count(namespace: string): Promise<number> {
    return loadDocs(this.dataDir, namespace).length;
  }

  async getByMetadata(
    namespace: string,
    key: string,
    value: string,
  ): Promise<VectorSearchResult[]> {
    return loadDocs(this.dataDir, namespace)
      .filter((d) => d.metadata[key] === value)
      .map((d) => ({ id: d.id, text: d.text, score: 1, metadata: d.metadata }));
  }
}
