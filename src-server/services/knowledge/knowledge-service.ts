import { join, resolve, sep } from 'node:path';
import {
  KnowledgeDocumentMeta,
  KnowledgeNamespaceConfig,
  KnowledgeSearchFilter,
  KnowledgeTreeNode,
} from '@kontourai/station-contracts/knowledge';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import type {
  IEmbeddingProvider,
  IVectorDbProvider,
} from '../../providers/llm/model-provider-types.js';
import {
  buildKnowledgeInjectContext,
  buildKnowledgeRagContextDetailed,
  findKnowledgeDocumentNamespace,
  type KnowledgeRagContextResult,
} from './knowledge-context.js';
import {
  deleteKnowledgeDocument,
  getKnowledgeDocumentContent,
  lostKnowledgeDocuments,
  restoreMissingText,
  updateKnowledgeDocument,
  uploadKnowledgeDocument,
} from './knowledge-documents.js';
import {
  buildKnowledgeDirectoryTree,
  type KnowledgeScanCounts,
  listKnowledgeDocuments,
  scanKnowledgeDirectories,
} from './knowledge-filesystem.js';
import {
  getKnowledgeNamespaceConfig,
  listKnowledgeNamespaces,
  registerKnowledgeNamespace,
  removeKnowledgeNamespace,
  resolveKnowledgeStorageDir,
  updateKnowledgeNamespace,
} from './knowledge-namespaces.js';
import {
  observeKnowledgeDerivedFailure,
  observeKnowledgeOperation,
} from './knowledge-observability.js';
import { searchKnowledgeDocuments } from './knowledge-search.js';
import {
  DEFAULT_KNOWLEDGE_NAMESPACE,
  knowledgeVectorNamespace,
} from './knowledge-storage.js';

const DEFAULT_NS = DEFAULT_KNOWLEDGE_NAMESPACE;
/** The built-in `rules` namespace (`project-rules.md`), superseded by the Project brief. */
const BUILTIN_RULES_NAMESPACE = 'rules';
/** Where "Index directory" puts the project's files when no namespace is named. */
const DEFAULT_SCAN_NAMESPACE: KnowledgeNamespaceConfig = {
  id: 'code',
  label: 'Code',
  behavior: 'rag',
};

// ── Service ────────────────────────────────────────────────────────

/** One search index of a Project, with its documents and their pieces. */
export interface ProjectIndex {
  name: string;
  documents: [id: string, pieces: number][];
}

export class KnowledgeService {
  constructor(
    private resolveVectorDb: () => IVectorDbProvider | null,
    private resolveEmbedding: () => IEmbeddingProvider | null,
    private dataDir: string,
    private storageAdapter?: IStorageAdapter,
  ) {}

  /**
   * #5062: whether the legacy rules source has been copied or dismissed.
   * Set by runtime composition; absent means rules inject as before.
   */
  private legacyRulesResolved?: (projectSlug: string) => boolean;

  setLegacyRulesResolved(predicate: (projectSlug: string) => boolean): void {
    this.legacyRulesResolved = predicate;
  }

  // ── Storage resolution ──

  private resolveStorageDir(projectSlug: string, namespace: string): string {
    return resolveKnowledgeStorageDir(
      projectSlug,
      namespace,
      this.dataDir,
      this.storageAdapter,
    );
  }

  private getNamespaceConfig(projectSlug: string, namespace: string) {
    return getKnowledgeNamespaceConfig(
      projectSlug,
      namespace,
      this.storageAdapter,
    );
  }

  // ── Namespace management ──

  listNamespaces(projectSlug: string): KnowledgeNamespaceConfig[] {
    return listKnowledgeNamespaces(projectSlug, this.storageAdapter);
  }

  async registerNamespace(
    projectSlug: string,
    ns: KnowledgeNamespaceConfig,
  ): Promise<void> {
    await registerKnowledgeNamespace(projectSlug, ns, this.storageAdapter);
  }

  async removeNamespace(
    projectSlug: string,
    namespaceId: string,
  ): Promise<void> {
    await removeKnowledgeNamespace(
      projectSlug,
      namespaceId,
      this.storageAdapter,
    );
  }

  async updateNamespace(
    projectSlug: string,
    namespaceId: string,
    updates: Partial<KnowledgeNamespaceConfig>,
  ): Promise<void> {
    await updateKnowledgeNamespace(
      projectSlug,
      namespaceId,
      updates,
      this.storageAdapter,
    );
  }

  // ── Document CRUD ──

  async uploadDocument(
    projectSlug: string,
    filename: string,
    content: string,
    source: 'upload' | 'directory-scan' | 'sync' = 'upload',
    namespace: string = DEFAULT_NS,
    extraMeta?: Record<string, any>,
    sourceHash?: string,
  ): Promise<KnowledgeDocumentMeta> {
    const meta = await uploadKnowledgeDocument(
      {
        vectorDb: this.resolveVectorDb(),
        embeddingProvider: this.resolveEmbedding(),
        dataDir: this.dataDir,
        resolveStorageDir: (slug, targetNamespace) =>
          this.resolveStorageDir(slug, targetNamespace),
        getNamespaceConfig: (slug, targetNamespace) =>
          this.getNamespaceConfig(slug, targetNamespace),
        findDocNamespace: (slug, docId) => this.findDocNamespace(slug, docId),
      },
      projectSlug,
      filename,
      content,
      source,
      namespace,
      extraMeta,
      sourceHash,
    );
    observeKnowledgeOperation('index');
    return meta;
  }

  async searchDocuments(
    projectSlug: string,
    query: string,
    topK = 5,
    namespace?: string,
  ) {
    await Promise.all(
      (namespace
        ? [namespace]
        : this.listNamespaces(projectSlug)
            .filter(({ behavior }) => behavior === 'rag')
            .map(({ id }) => id)
      ).map((id) => this.restoreMissingTextOnce(projectSlug, id)),
    );
    const allResults = await searchKnowledgeDocuments({
      projectSlug,
      query,
      topK,
      namespace,
      vectorDb: this.resolveVectorDb(),
      embeddingProvider: this.resolveEmbedding(),
      listNamespaces: (slug) => this.listNamespaces(slug),
      listAuthoritativeDocuments: async (slug, targetNamespace) =>
        new Map(
          (await this.listDocuments(slug, targetNamespace)).map((document) => [
            document.id,
            document.contentHash ?? null,
          ]),
        ),
    });
    observeKnowledgeOperation('query');
    return allResults;
  }

  private readonly restored = new Map<string, Promise<void>>();

  /**
   * Before the first search in each run of Station. One that failed is tried
   * again, but not at every search: each would wait for it.
   */
  private restoreMissingTextOnce(slug: string, id: string): Promise<void> {
    const key = JSON.stringify([slug, id]);
    let restoring = this.restored.get(key);
    if (!restoring) {
      restoring = restoreMissingText(
        {
          vectorDb: this.resolveVectorDb(),
          embeddingProvider: this.resolveEmbedding(),
          dataDir: this.dataDir,
          resolveStorageDir: (project, namespace) =>
            this.resolveStorageDir(project, namespace),
          getNamespaceConfig: (project, namespace) =>
            this.getNamespaceConfig(project, namespace),
          findDocNamespace: (project, docId) =>
            this.findDocNamespace(project, docId),
        },
        slug,
        id,
      ).catch((error) => {
        setTimeout(() => this.restored.delete(key), 60_000).unref();
        observeKnowledgeDerivedFailure('restore-document-vectors', error);
      });
      this.restored.set(key, restoring);
    }
    return restoring;
  }

  async listDocuments(
    projectSlug: string,
    namespace?: string,
    filter?: KnowledgeSearchFilter,
  ): Promise<KnowledgeDocumentMeta[]> {
    return listKnowledgeDocuments({
      projectSlug,
      namespace,
      filter,
      dataDir: this.dataDir,
      listNamespaces: (slug) => this.listNamespaces(slug),
      resolveStorageDir: (slug, targetNamespace) =>
        this.resolveStorageDir(slug, targetNamespace),
    });
  }

  /** As `listDocuments`, and says which of them no search can find any more. */
  async listDocumentsForPeople(
    projectSlug: string,
    namespace?: string,
    filter?: KnowledgeSearchFilter,
  ): Promise<KnowledgeDocumentMeta[]> {
    const docs = await this.listDocuments(projectSlug, namespace, filter);
    // The others are kept as files, and come back by themselves.
    const categories = new Set(
      docs.flatMap((doc) => ('storagePath' in doc ? [] : [doc.namespace])),
    );
    const lost = new Set<string>();
    for (const id of categories)
      for (const docId of await lostKnowledgeDocuments(
        {
          vectorDb: this.resolveVectorDb(),
          dataDir: this.dataDir,
          resolveStorageDir: (slug, target) =>
            this.resolveStorageDir(slug, target),
        },
        projectSlug,
        id,
      ))
        lost.add(docId);
    return docs.map((doc) =>
      lost.has(doc.id) ? { ...doc, textLost: true } : doc,
    );
  }

  /**
   * The documents that go when their Project does. A category kept in a
   * repository or another folder stays there, except for the documents that
   * have no file: their only text is in the search index, which goes.
   */
  async countDocumentsInProject(projectSlug: string): Promise<number> {
    const project = join(resolve(this.dataDir), 'projects', projectSlug, sep);
    let count = 0;
    for (const { id } of this.listNamespaces(projectSlug)) {
      const docs = await this.listDocuments(projectSlug, id);
      const goes = resolve(this.resolveStorageDir(projectSlug, id)).startsWith(
        project,
      );
      count += goes
        ? docs.length
        : docs.filter((doc) => !('storagePath' in doc)).length;
    }
    return count;
  }

  /**
   * What the search index holds of a Project. Read before Delete: afterwards
   * its categories and documents are unknown.
   */
  async indexesOf(projectSlug: string): Promise<ProjectIndex[]> {
    if (!this.resolveVectorDb()) return [];
    const indexes: ProjectIndex[] = [];
    for (const { id } of this.listNamespaces(projectSlug))
      indexes.push({
        name: knowledgeVectorNamespace(projectSlug, id),
        // A folder that can't be read now: the index goes as a whole or, where
        // others use it too, keeps what can't be told apart.
        documents: await this.listDocuments(projectSlug, id).then(
          (docs) => docs.map((doc) => [doc.id, doc.chunkCount]),
          () => [],
        ),
      });
    return indexes;
  }

  /**
   * Clears a deleted Project's index, which holds its documents' words.
   * `nameInUse`: a new Project has the same name, and so the same indexes.
   */
  async removeIndexes(
    indexes: readonly ProjectIndex[],
    nameInUse: boolean,
  ): Promise<void> {
    if (!indexes.length) return;
    const vectorDb = this.resolveVectorDb();
    if (!vectorDb) throw new Error('No search index is set up now');
    for (const { name, documents } of indexes) {
      if (!(await vectorDb.namespaceExists(name))) continue;
      if (!nameInUse && !vectorDb.shared) {
        await vectorDb.deleteNamespace(name);
        continue;
      }
      await vectorDb.recover?.(name);
      await vectorDb.deleteDocuments(
        name,
        documents.flatMap(([id, pieces]) =>
          Array.from({ length: pieces }, (_, index) => `${id}:${index}`),
        ),
      );
    }
  }

  async deleteDocument(
    projectSlug: string,
    docId: string,
    namespace?: string,
  ): Promise<void> {
    await deleteKnowledgeDocument(
      {
        vectorDb: this.resolveVectorDb(),
        embeddingProvider: this.resolveEmbedding(),
        dataDir: this.dataDir,
        resolveStorageDir: (slug, targetNamespace) =>
          this.resolveStorageDir(slug, targetNamespace),
        getNamespaceConfig: (slug, targetNamespace) =>
          this.getNamespaceConfig(slug, targetNamespace),
        findDocNamespace: (slug, targetDocId) =>
          this.findDocNamespace(slug, targetDocId),
      },
      projectSlug,
      docId,
      namespace,
    );
    observeKnowledgeOperation('delete');
  }

  // ── Document content retrieval ──

  async getDocumentContent(
    projectSlug: string,
    docId: string,
    namespace?: string,
  ): Promise<string> {
    return getKnowledgeDocumentContent(
      {
        vectorDb: this.resolveVectorDb(),
        embeddingProvider: this.resolveEmbedding(),
        dataDir: this.dataDir,
        resolveStorageDir: (slug, targetNamespace) =>
          this.resolveStorageDir(slug, targetNamespace),
        getNamespaceConfig: (slug, targetNamespace) =>
          this.getNamespaceConfig(slug, targetNamespace),
        findDocNamespace: (slug, targetDocId) =>
          this.findDocNamespace(slug, targetDocId),
      },
      projectSlug,
      docId,
      namespace,
    );
  }

  // ── Update document in-place ──

  async updateDocument(
    projectSlug: string,
    docId: string,
    updates: {
      content?: string;
      metadata?: Record<string, any>;
      sourceHash?: string;
    },
    namespace?: string,
  ): Promise<KnowledgeDocumentMeta> {
    const updatedMeta = await updateKnowledgeDocument(
      {
        vectorDb: this.resolveVectorDb(),
        embeddingProvider: this.resolveEmbedding(),
        dataDir: this.dataDir,
        resolveStorageDir: (slug, targetNamespace) =>
          this.resolveStorageDir(slug, targetNamespace),
        getNamespaceConfig: (slug, targetNamespace) =>
          this.getNamespaceConfig(slug, targetNamespace),
        findDocNamespace: (slug, targetDocId) =>
          this.findDocNamespace(slug, targetDocId),
      },
      projectSlug,
      docId,
      updates,
      namespace,
    );
    observeKnowledgeOperation('update');
    return updatedMeta;
  }

  // ── Directory tree ──

  getDirectoryTree(
    projectSlug: string,
    namespace: string,
  ): Promise<KnowledgeTreeNode> {
    return buildKnowledgeDirectoryTree({
      projectSlug,
      namespace,
      dataDir: this.dataDir,
      resolveStorageDir: (slug, targetNamespace) =>
        this.resolveStorageDir(slug, targetNamespace),
    });
  }

  // ── Context injection ──

  /**
   * RAG context — searches rag-behavior namespaces for relevant content, and
   * returns the chunk/source facts that describe the returned string
   * alongside it (archive#2649). ONE derivation for the injected text and its
   * receipt (see `buildKnowledgeRagContextDetailed`), so the per-turn context
   * record cannot name a chunk the model never saw.
   */
  async getRAGContextDetailed(
    projectSlug: string,
    userMessage: string,
    topK = 4,
    threshold = 0.25,
  ): Promise<KnowledgeRagContextResult | null> {
    const results = await this.searchDocuments(projectSlug, userMessage, topK);
    return buildKnowledgeRagContextDetailed(results, threshold);
  }

  /**
   * Inject context — concatenates ALL content from inject-behavior namespaces.
   * Returns formatted string for system prompt prepending, or null if empty.
   */
  async getInjectContext(projectSlug: string): Promise<string | null> {
    // #5062: after the Project resolves its legacy rules, the old source stops injecting.
    let rulesResolved = false;
    try {
      rulesResolved = this.legacyRulesResolved?.(projectSlug) === true;
    } catch {
      rulesResolved = false;
    }
    const namespaces = this.listNamespaces(projectSlug).filter(
      (n) =>
        n.behavior === 'inject' &&
        !(rulesResolved && n.id === BUILTIN_RULES_NAMESPACE),
    );
    if (namespaces.length === 0) return null;

    const vectorDb = this.resolveVectorDb();
    if (!vectorDb) return null;
    const embeddingProvider = this.resolveEmbedding();
    if (!embeddingProvider) return null;

    return buildKnowledgeInjectContext({
      projectSlug,
      namespaces,
      dataDir: this.dataDir,
      resolveStorageDir: (slug, namespace) =>
        this.resolveStorageDir(slug, namespace),
      vectorDb,
      embeddingProvider,
    });
  }

  // ── Directory scanning ──

  /**
   * Index the project's directory. With no namespace named, the files go to
   * the `code` namespace, which is registered on the project before the first
   * file is written (not when there is nothing to write): the
   * project-wide document list, status counts and search read registered
   * namespaces only, so an unregistered `code` held every scanned file out of
   * sight while the scan reported them indexed.
   */
  async scanDirectories(
    projectSlug: string,
    extensions?: string[],
    includePatterns?: string[],
    excludePatterns?: string[],
    explicitNamespace?: string,
  ): Promise<KnowledgeScanCounts> {
    const namespace = explicitNamespace ?? DEFAULT_SCAN_NAMESPACE.id;
    const registerDefault =
      !explicitNamespace &&
      this.storageAdapter &&
      !this.getNamespaceConfig(projectSlug, namespace);
    return scanKnowledgeDirectories({
      projectSlug,
      namespace,
      extensions,
      includePatterns,
      excludePatterns,
      storageAdapter: this.storageAdapter,
      // archive#1501: `dataDir` IS the Station home this service's
      // `storageAdapter` was constructed over (`runtime-service-bootstrap.ts`
      // passes `context.projectHomeDir` to both), so the resource resolver
      // reads the same projects/manifests/bindings rather than whatever
      // `STATION_HOME` happens to say at call time.
      workspacePathOptions: { resolverOptions: { homeDir: this.dataDir } },
      getNamespaceConfig: (slug, targetNamespace) =>
        this.getNamespaceConfig(slug, targetNamespace),
      uploadDocument: async (
        slug,
        filename,
        content,
        source,
        targetNamespace,
        sourceHash,
      ) =>
        this.uploadDocument(
          slug,
          filename,
          content,
          source,
          targetNamespace,
          undefined,
          sourceHash,
        ),
      listDocuments: (slug, targetNamespace) =>
        this.listDocuments(slug, targetNamespace),
      updateDocument: (slug, docId, updates, targetNamespace) =>
        this.updateDocument(slug, docId, updates, targetNamespace),
      ...(registerDefault
        ? {
            prepareNamespace: () =>
              this.registerNamespace(projectSlug, DEFAULT_SCAN_NAMESPACE),
          }
        : {}),
    });
  }

  // ── Private helpers ──

  private findDocNamespace(
    projectSlug: string,
    docId: string,
  ): Promise<string | null> {
    return findKnowledgeDocumentNamespace({
      projectSlug,
      docId,
      namespaces: this.listNamespaces(projectSlug),
      dataDir: this.dataDir,
      resolveStorageDir: (slug, namespace) =>
        this.resolveStorageDir(slug, namespace),
    });
  }
}
