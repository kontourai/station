import crypto from 'node:crypto';
import { join } from 'node:path';
import {
  type KnowledgeDocumentMeta,
  type KnowledgeNamespaceConfig,
} from '@kontourai/station-contracts/knowledge';
import { ProjectNotFoundError } from '../../domain/project-file-transactions.js';
import type {
  IEmbeddingProvider,
  IVectorDbProvider,
} from '../../providers/llm/model-provider-types.js';
import { observeKnowledgeDerivedFailure } from './knowledge-observability.js';
import {
  chunkKnowledgeText,
  knowledgeVectorNamespace,
  mutateKnowledgeDocuments,
  parseKnowledgeFrontmatter,
  readKnowledgeDocuments,
  serializeKnowledgeFrontmatter,
} from './knowledge-storage.js';

type DocumentRoot = Parameters<typeof readKnowledgeDocuments>[0];

interface KnowledgeDocumentDeps {
  vectorDb: IVectorDbProvider | null;
  embeddingProvider: IEmbeddingProvider | null;
  dataDir: string;
  resolveStorageDir: (projectSlug: string, namespace: string) => string;
  getNamespaceConfig: (
    projectSlug: string,
    namespace: string,
  ) => KnowledgeNamespaceConfig | undefined;
  findDocNamespace: (
    projectSlug: string,
    docId: string,
  ) => Promise<string | null>;
}

/**
 * An upload named a path the namespace already holds a document for.
 *
 * This is a caller-visible conflict, not a damaged store: the metadata
 * validator refuses two documents at one path, and before this error existed
 * a second upload of a filename (or a directory re-scan) reached that
 * validator and was reported as store corruption, after its chunks had
 * already been embedded.
 */
export class KnowledgeDocumentExistsError extends Error {
  constructor(
    readonly path: string,
    readonly namespace: string,
  ) {
    super(
      `A knowledge document already exists at '${path}' in namespace '${namespace}'`,
    );
    this.name = 'KnowledgeDocumentExistsError';
  }
}

/**
 * The search store didn't take a document's text, and no file has it: with
 * **Write files** off that store holds the only copy. Nothing was changed.
 */
export class KnowledgeTextNotStoredError extends Error {
  constructor() {
    super('Couldn’t store this document’s text. Try again.');
    this.name = 'KnowledgeTextNotStoredError';
  }
}

function assertDocumentPathIsFree(
  existing: KnowledgeDocumentMeta[],
  path: string,
  namespace: string,
): void {
  if (existing.some((document) => document.path === path)) {
    throw new KnowledgeDocumentExistsError(path, namespace);
  }
}

function contentHash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * The hash a document's `contentHash` records for `content` as it would be
 * uploaded: of the body, with any front matter taken off. A directory scan
 * compares it with the stored one to tell a changed file from an unchanged one.
 */
export function knowledgeBodyHash(content: string): string {
  return contentHash(parseKnowledgeFrontmatter(content).body);
}

/**
 * The hash a document's `sourceHash` records: of a scanned file's raw bytes, so
 * a change anywhere in the file, front matter included, changes it.
 */
export function knowledgeSourceHash(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Text that stayed in the search store when its document was deleted goes at
 * the next successful write there. Nobody finds it meanwhile: a search checks
 * every hit against the documents. Under the lock that a new document takes.
 *
 * That a document isn't on the list proves little: its folder can be missing,
 * be on another branch or belong to an earlier setting, and the text here can
 * be the only copy. So only a category in Station's own folder is cleaned, only
 * with a list, and the store keeps text that no file has (`inFile`).
 */
async function forgetDeletedText(
  deps: Pick<KnowledgeDocumentDeps, 'getNamespaceConfig'>,
  vectorDb: IVectorDbProvider,
  documents: DocumentRoot,
): Promise<void> {
  const { projectSlug, namespace } = documents;
  if (vectorDb.shared) return;
  const own = !deps.getNamespaceConfig(projectSlug, namespace)?.storageDir;
  await readKnowledgeDocuments(documents, async (transaction) => {
    const known = transaction.knownMetadata();
    if (!known || (!own && !known.length)) return;
    const vectorNamespace = knowledgeVectorNamespace(projectSlug, namespace);
    const pieces = new Map(
      known
        .filter(({ chunkCount }) => chunkCount > 0)
        .map(({ id, chunkCount }) => [id, chunkCount]),
    );
    if (own) await vectorDb.keepOnly?.(vectorNamespace, pieces);
    await vectorDb.settle?.(vectorNamespace, pieces);
  });
}

interface DocumentText {
  namespace: string;
  docId: string;
  filename: string;
  contentHash: string;
  oldChunkCount: number;
  chunks: string[];
  vectors: number[][];
  /** The text is in a file of the category as well. */
  inFile: boolean;
}

function addPieces(
  vectorDb: IVectorDbProvider,
  input: DocumentText,
): Promise<void> {
  return vectorDb.addDocuments(
    input.namespace,
    input.chunks.map((text, index) => ({
      id: `${input.docId}:${index}`,
      vector: input.vectors[index],
      text,
      metadata: {
        docId: input.docId,
        filename: input.filename,
        contentHash: input.contentHash,
        chunkIndex: index,
        ...(input.inFile ? { inFile: true } : {}),
      },
    })),
  );
}

/**
 * Puts a changed text in place of the only copy of the old one, which goes
 * piece by piece as the new one arrives, and never before.
 */
async function replaceOnlyCopy(
  vectorDb: IVectorDbProvider,
  input: DocumentText,
): Promise<void> {
  const { namespace, docId, chunks, oldChunkCount } = input;
  try {
    if (!(await vectorDb.namespaceExists(namespace)))
      await vectorDb.createNamespace(namespace);
    if (chunks.length > 0) await addPieces(vectorDb, input);
    if (oldChunkCount > chunks.length)
      await vectorDb.deleteDocuments(
        namespace,
        Array.from(
          { length: oldChunkCount - chunks.length },
          (_, index) => `${docId}:${chunks.length + index}`,
        ),
      );
  } catch (error) {
    observeKnowledgeDerivedFailure('store-document-text', error);
    throw new KnowledgeTextNotStoredError();
  }
}

async function replaceDerivedVectors(
  deps: Pick<KnowledgeDocumentDeps, 'getNamespaceConfig'>,
  vectorDb: IVectorDbProvider,
  documents: DocumentRoot,
  input: DocumentText,
): Promise<void> {
  try {
    if (!(await vectorDb.namespaceExists(input.namespace))) {
      await vectorDb.createNamespace(input.namespace);
    }
    if (input.oldChunkCount > 0) {
      await vectorDb.deleteDocuments(
        input.namespace,
        Array.from(
          { length: input.oldChunkCount },
          (_, index) => `${input.docId}:${index}`,
        ),
      );
    }
    if (input.chunks.length > 0) await addPieces(vectorDb, input);
    // Deleted while this was being prepared: its search text is gone already,
    // so nobody else would remove what was just added.
    await readKnowledgeDocuments(documents, () => {});
    await forgetDeletedText(deps, vectorDb, documents);
  } catch (error) {
    if (error instanceof ProjectNotFoundError) {
      await forgetPieces(vectorDb, input);
      throw error;
    }
    observeKnowledgeDerivedFailure('replace-document-vectors', error);
  }
}

async function forgetPieces(
  vectorDb: IVectorDbProvider,
  document: { namespace: string; docId: string; chunks: readonly string[] },
): Promise<void> {
  const { namespace, docId, chunks } = document;
  try {
    await vectorDb.deleteDocuments(
      namespace,
      chunks.map((_, index) => `${docId}:${index}`),
    );
    if (!vectorDb.shared && (await vectorDb.count(namespace)) === 0)
      await vectorDb.deleteNamespace(namespace);
  } catch (error) {
    observeKnowledgeDerivedFailure('remove-document-vectors', error);
  }
}

export async function uploadKnowledgeDocument(
  deps: KnowledgeDocumentDeps,
  projectSlug: string,
  filename: string,
  content: string,
  source: 'upload' | 'directory-scan' | 'sync' = 'upload',
  namespace = 'default',
  extraMeta?: Record<string, any>,
  sourceHash?: string,
): Promise<KnowledgeDocumentMeta> {
  const { vectorDb, embeddingProvider } = deps;
  if (!vectorDb) {
    throw new Error('No vector DB provider configured');
  }

  const nsCfg = deps.getNamespaceConfig(projectSlug, namespace);
  const storageDir = deps.resolveStorageDir(projectSlug, namespace);
  const shouldWriteFiles = nsCfg?.writeFiles !== false;
  const { metadata: fmMeta, body } = parseKnowledgeFrontmatter(content);
  const filePath = filename;
  const documentRoot: DocumentRoot = {
    storageDir,
    dataDir: deps.dataDir,
    projectSlug,
    namespace,
  };

  // Decided before the embedding call: a path that is already taken costs a
  // metadata read, not a provider request per chunk. The mutation below
  // checks again under the lock, for an upload that lands in between.
  await readKnowledgeDocuments(documentRoot, (transaction) => {
    documentRoot.projectId = transaction.projectId;
    assertDocumentPathIsFree(transaction.metadata(), filePath, namespace);
  });

  const chunks = chunkKnowledgeText(body);
  const bodyHash = contentHash(body);
  const docId = crypto.randomUUID();
  const vectors =
    embeddingProvider && chunks.length > 0
      ? await embeddingProvider.embed(chunks)
      : chunks.map(() => []);

  const mergedMeta = { ...fmMeta, ...extraMeta };
  const meta: KnowledgeDocumentMeta = {
    id: docId,
    filename,
    namespace,
    path: filePath,
    source,
    chunkCount: chunks.length,
    contentHash: bodyHash,
    ...(sourceHash !== undefined && { sourceHash }),
    createdAt: new Date().toISOString(),
    ...(shouldWriteFiles && {
      storagePath: join(storageDir, 'files', filePath),
    }),
    ...(Object.keys(mergedMeta).length > 0 && { metadata: mergedMeta }),
  };
  const committed = await mutateKnowledgeDocuments(
    { ...documentRoot, operation: 'upload-document' },
    (transaction) => {
      const existing = transaction.metadata();
      assertDocumentPathIsFree(existing, filePath, namespace);
      if (shouldWriteFiles) transaction.writeDocument(filePath, content);
      transaction.replaceMetadata([...existing, meta]);
      return meta;
    },
  );
  await replaceDerivedVectors(deps, vectorDb, documentRoot, {
    namespace: knowledgeVectorNamespace(projectSlug, namespace),
    docId,
    filename,
    contentHash: bodyHash,
    oldChunkCount: 0,
    chunks,
    vectors,
    inFile: shouldWriteFiles,
  });
  return committed;
}

/** The documents whose text isn't all in the search store, with their file. */
async function documentsMissingText(
  vectorDb: IVectorDbProvider,
  documents: DocumentRoot,
) {
  const { projectSlug, namespace } = documents;
  return readKnowledgeDocuments(documents, async (transaction) => {
    const here = await vectorDb.documentPieces!(
      knowledgeVectorNamespace(projectSlug, namespace),
    );
    return transaction
      .metadata()
      .filter(({ id, chunkCount }) => (here.get(id) ?? 0) < chunkCount)
      .map((doc) => ({
        doc,
        pieces: here.get(doc.id) ?? 0,
        content: transaction.readDocument(doc.path || doc.filename),
      }));
  });
}

/** The documents of a category whose text is in no file any more, by ID. */
export async function lostKnowledgeDocuments(
  deps: Pick<
    KnowledgeDocumentDeps,
    'vectorDb' | 'dataDir' | 'resolveStorageDir'
  >,
  projectSlug: string,
  namespace: string,
): Promise<Set<string>> {
  if (!deps.vectorDb?.documentPieces) return new Set();
  const missing = await documentsMissingText(deps.vectorDb, {
    storageDir: deps.resolveStorageDir(projectSlug, namespace),
    dataDir: deps.dataDir,
    projectSlug,
    namespace,
  });
  return new Set(
    missing.flatMap(({ doc, content }) => (content === null ? [doc.id] : [])),
  );
}

/**
 * Makes documents searchable again whose text is missing in the search store:
 * its file was damaged, or their text could not be saved there. Only those
 * that Station keeps as files can come back.
 */
export async function restoreMissingText(
  deps: KnowledgeDocumentDeps,
  projectSlug: string,
  namespace: string,
): Promise<void> {
  const { vectorDb, embeddingProvider } = deps;
  if (!vectorDb?.documentPieces || !embeddingProvider) return;
  const vectorNamespace = knowledgeVectorNamespace(projectSlug, namespace);
  const documentRoot: DocumentRoot = {
    storageDir: deps.resolveStorageDir(projectSlug, namespace),
    dataDir: deps.dataDir,
    projectSlug,
    namespace,
  };
  // Under the lock, so that nothing is saved there meanwhile.
  await readKnowledgeDocuments(documentRoot, (transaction) => {
    documentRoot.projectId = transaction.projectId;
    return vectorDb.recover?.(vectorNamespace);
  });
  const missing = await documentsMissingText(vectorDb, documentRoot);
  for (const { doc, pieces, content } of missing) {
    if (content === null) continue;
    const { body } = parseKnowledgeFrontmatter(content);
    // Changed outside Station since: a scan takes that in.
    if (contentHash(body) !== doc.contentHash) continue;
    const chunks = chunkKnowledgeText(body);
    // Cut into fewer pieces than when it was added: all of them are there.
    if (pieces >= chunks.length) continue;
    await replaceDerivedVectors(deps, vectorDb, documentRoot, {
      namespace: vectorNamespace,
      docId: doc.id,
      filename: doc.filename,
      contentHash: doc.contentHash,
      oldChunkCount: 0,
      chunks,
      vectors: await embeddingProvider.embed(chunks),
      inFile: true,
    });
  }
  // Nothing was missing: a damaged file that was set aside goes as well.
  await forgetDeletedText(deps, vectorDb, documentRoot);
}

export async function deleteKnowledgeDocument(
  deps: KnowledgeDocumentDeps,
  projectSlug: string,
  docId: string,
  namespace?: string,
): Promise<void> {
  const { vectorDb } = deps;
  if (!vectorDb) {
    throw new Error('No vector DB provider configured');
  }

  const targetNs =
    namespace ?? (await deps.findDocNamespace(projectSlug, docId));
  if (!targetNs) {
    throw new Error(`Document '${docId}' not found`);
  }

  const ns = knowledgeVectorNamespace(projectSlug, targetNs);
  const documentRoot = {
    storageDir: deps.resolveStorageDir(projectSlug, targetNs),
    dataDir: deps.dataDir,
    projectSlug,
    namespace: targetNs,
  };
  const deleted = await mutateKnowledgeDocuments(
    { ...documentRoot, operation: 'delete-document' },
    (transaction) => {
      const meta = transaction.metadata();
      const doc = meta.find((candidate) => candidate.id === docId);
      if (!doc) {
        throw new Error(
          `Document '${docId}' not found in namespace '${targetNs}'`,
        );
      }
      transaction.removeDocument(doc.path || doc.filename);
      transaction.replaceMetadata(
        meta.filter((candidate) => candidate.id !== docId),
      );
      return doc;
    },
  );
  try {
    await vectorDb.deleteDocuments(
      ns,
      Array.from(
        { length: deleted.chunkCount },
        (_, index) => `${docId}:${index}`,
      ),
    );
    await forgetDeletedText(deps, vectorDb, documentRoot);
  } catch (error) {
    observeKnowledgeDerivedFailure('delete-document-vectors', error);
  }
}

export async function getKnowledgeDocumentContent(
  deps: KnowledgeDocumentDeps,
  projectSlug: string,
  docId: string,
  namespace?: string,
): Promise<string> {
  const targetNs =
    namespace ?? (await deps.findDocNamespace(projectSlug, docId));
  if (!targetNs) {
    throw new Error(`Document '${docId}' not found`);
  }

  const storageDir = deps.resolveStorageDir(projectSlug, targetNs);
  const local = await readKnowledgeDocuments(
    {
      storageDir,
      dataDir: deps.dataDir,
      projectSlug,
      namespace: targetNs,
    },
    (transaction) => {
      const doc = transaction
        .metadata()
        .find((candidate) => candidate.id === docId);
      if (!doc) throw new Error(`Document '${docId}' not found`);
      return {
        doc,
        content: transaction.readDocument(doc.path || doc.filename),
      };
    },
  );
  const { doc, content: fileContent } = local;
  if (fileContent !== null) {
    return fileContent;
  }

  if (doc.contentHash === undefined) {
    throw new Error(
      'Authoritative document content is unavailable until its derived index is rebuilt',
    );
  }

  const { vectorDb } = deps;
  if (!vectorDb) {
    throw new Error('No vector DB provider configured');
  }

  const ns = knowledgeVectorNamespace(projectSlug, targetNs);
  if (!(await vectorDb.namespaceExists(ns))) {
    throw new Error('Vector namespace not found');
  }

  const results = await vectorDb.getByMetadata(ns, 'docId', docId);
  const chunks = new Map<number, string>();
  for (const result of results) {
    if (result.metadata.contentHash !== doc.contentHash) {
      continue;
    }
    chunks.set(result.metadata.chunkIndex as number, result.text);
  }
  return Array.from(chunks.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, text]) => text)
    .join('\n\n');
}

export async function updateKnowledgeDocument(
  deps: KnowledgeDocumentDeps,
  projectSlug: string,
  docId: string,
  updates: {
    content?: string;
    metadata?: Record<string, any>;
    /**
     * Set by a directory scan refreshing a file it indexed before: the hash of
     * the file's raw bytes. It is stored, and it says the content came from
     * that scan, so a body that has not changed keeps the vectors it has.
     */
    sourceHash?: string;
  },
  namespace?: string,
): Promise<KnowledgeDocumentMeta> {
  const { vectorDb, embeddingProvider } = deps;
  if (!vectorDb) {
    throw new Error('No vector DB provider configured');
  }

  const targetNs =
    namespace ?? (await deps.findDocNamespace(projectSlug, docId));
  if (!targetNs) {
    throw new Error(`Document '${docId}' not found`);
  }

  const documentRoot: DocumentRoot = {
    storageDir: deps.resolveStorageDir(projectSlug, targetNs),
    dataDir: deps.dataDir,
    projectSlug,
    namespace: targetNs,
  };
  const updated = await mutateKnowledgeDocuments(
    { ...documentRoot, operation: 'update-document' },
    async (transaction) => {
      documentRoot.projectId = transaction.projectId;
      const allMeta = transaction.metadata();
      const docIdx = allMeta.findIndex((candidate) => candidate.id === docId);
      if (docIdx < 0) throw new Error(`Document '${docId}' not found`);

      const doc = allMeta[docIdx];
      const filePath = doc.path || doc.filename;
      let content = updates.content;
      let newMetadata = { ...doc.metadata, ...updates.metadata };
      if (content === undefined) {
        const existing = transaction.readDocument(filePath);
        if (existing === null) {
          // Its text is in no file here. Only what is said about it changes.
          const updatedMeta: KnowledgeDocumentMeta = {
            ...doc,
            updatedAt: new Date().toISOString(),
            ...(Object.keys(newMetadata).length > 0 && {
              metadata: newMetadata,
            }),
          };
          allMeta[docIdx] = updatedMeta;
          transaction.replaceMetadata(allMeta);
          return { updatedMeta };
        } else {
          const { metadata: fmMeta, body } =
            parseKnowledgeFrontmatter(existing);
          newMetadata = { ...fmMeta, ...doc.metadata, ...updates.metadata };
          content = body;
        }
      } else {
        const { metadata: fmMeta, body } = parseKnowledgeFrontmatter(content);
        newMetadata = { ...fmMeta, ...updates.metadata };
        content = body;
      }

      const inFile =
        deps.getNamespaceConfig(projectSlug, targetNs)?.writeFiles !== false;
      if (inFile) {
        transaction.writeDocument(
          filePath,
          serializeKnowledgeFrontmatter(newMetadata, content),
        );
      }

      const chunks = chunkKnowledgeText(content);
      const bodyHash = contentHash(content);
      // A scan refresh whose body is the one already indexed changed only the
      // front matter: the stored vectors are still right, and embedding the
      // same text again would bill the provider for nothing.
      const keepsVectors =
        updates.sourceHash !== undefined &&
        updates.content !== undefined &&
        doc.contentHash === bodyHash &&
        doc.chunkCount === chunks.length;
      const vectors = keepsVectors
        ? []
        : embeddingProvider && chunks.length > 0
          ? await embeddingProvider.embed(chunks)
          : chunks.map(() => []);
      const text: DocumentText = {
        namespace: knowledgeVectorNamespace(projectSlug, targetNs),
        docId,
        filename: doc.filename,
        contentHash: bodyHash,
        oldChunkCount: doc.chunkCount,
        chunks,
        vectors,
        inFile,
      };
      // Before the list says so; if it fails, the old text is still in place.
      if (!inFile && !keepsVectors) await replaceOnlyCopy(vectorDb, text);
      const { metadata: _previousMetadata, ...previous } = doc;
      const updatedMeta: KnowledgeDocumentMeta = {
        ...previous,
        chunkCount: chunks.length,
        contentHash: bodyHash,
        ...(updates.sourceHash !== undefined && {
          sourceHash: updates.sourceHash,
        }),
        updatedAt: new Date().toISOString(),
        ...(Object.keys(newMetadata).length > 0 && { metadata: newMetadata }),
      };
      allMeta[docIdx] = updatedMeta;
      transaction.replaceMetadata(allMeta);
      return { updatedMeta, derived: inFile && !keepsVectors && text };
    },
  );
  if (updated.derived)
    await replaceDerivedVectors(deps, vectorDb, documentRoot, updated.derived);
  return updated.updatedMeta;
}
