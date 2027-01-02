import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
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

/**
 * The folder of a namespace. `project-<slug>:<category>` can't be one on
 * Windows, which allows no colon in a name. Nothing could be stored under it
 * there, so only Windows gets another name, and no older folder is left behind.
 */
export function vectorsFolder(
  dataDir: string,
  namespace: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return join(
    dataDir,
    platform === 'win32' ? namespace.replaceAll(':', '%3A') : namespace,
  );
}

export function vectorsFile(dataDir: string, namespace: string): string {
  return join(vectorsFolder(dataDir, namespace), 'vectors.json');
}

function loadDocs(dataDir: string, namespace: string): VectorDocument[] {
  const file = vectorsFile(dataDir, namespace);
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, 'utf-8')) as VectorDocument[];
}

/**
 * As `loadDocs`. Of a file that was cut off, everything before the cut: a
 * quotation mark inside a text is escaped, so this start of an entry is one.
 */
function wholeDocs(dataDir: string, namespace: string): VectorDocument[] {
  try {
    return loadDocs(dataDir, namespace);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const raw = readFileSync(vectorsFile(dataDir, namespace), 'utf-8');
    const end = raw.lastIndexOf('},{"id":');
    if (end < 0) return [];
    try {
      return JSON.parse(`${raw.slice(0, end + 1)}]`) as VectorDocument[];
    } catch {
      // Damaged in the middle as well.
      return [];
    }
  }
}

function piecesByDocument(docs: VectorDocument[]): Map<string, number> {
  const pieces = new Map<string, number>();
  for (const { metadata } of docs) {
    const id = String(metadata.docId);
    pieces.set(id, (pieces.get(id) ?? 0) + 1);
  }
  return pieces;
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
  readonly shared: boolean;
  private dataDir: string;

  constructor({
    dataDir = join(resolveHomeDir(), 'vectordb'),
  }: { dataDir?: string } = {}) {
    this.dataDir = dataDir;
    const inside = relative(resolve(resolveHomeDir()), resolve(dataDir));
    this.shared = inside.startsWith('..') || isAbsolute(inside);
  }

  async createNamespace(namespace: string): Promise<void> {
    mkdirSync(vectorsFolder(this.dataDir, namespace), { recursive: true });
  }

  async deleteNamespace(namespace: string): Promise<void> {
    await rm(vectorsFolder(this.dataDir, namespace), {
      recursive: true,
      force: true,
    });
  }

  async namespaceExists(namespace: string): Promise<boolean> {
    return existsSync(vectorsFolder(this.dataDir, namespace));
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

  async documentPieces(namespace: string): Promise<Map<string, number>> {
    return piecesByDocument(wholeDocs(this.dataDir, namespace));
  }

  async recover(namespace: string): Promise<void> {
    try {
      loadDocs(this.dataDir, namespace);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      const whole = wholeDocs(this.dataDir, namespace);
      const file = vectorsFile(this.dataDir, namespace);
      copyFileSync(file, `${file}.damaged`);
      saveDocs(this.dataDir, namespace, whole);
    }
  }

  async keepOnly(
    namespace: string,
    documents: ReadonlyMap<string, number>,
  ): Promise<void> {
    const docs = loadDocs(this.dataDir, namespace);
    const kept = docs.filter(
      ({ metadata }) =>
        documents.has(String(metadata.docId)) || metadata.inFile !== true,
    );
    if (kept.length < docs.length) saveDocs(this.dataDir, namespace, kept);
  }

  async settle(
    namespace: string,
    documents: ReadonlyMap<string, number>,
  ): Promise<void> {
    const here = piecesByDocument(loadDocs(this.dataDir, namespace));
    if ([...documents].every(([id, count]) => (here.get(id) ?? 0) >= count))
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
