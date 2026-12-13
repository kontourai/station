import { existsSync } from 'node:fs';
import { relative } from 'node:path';
import type {
  KnowledgeDocumentMeta,
  KnowledgeNamespaceConfig,
  KnowledgeSearchFilter,
  KnowledgeTreeNode,
} from '@kontourai/station-contracts/knowledge';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { createLogger } from '../../utils/logger.js';
import type { ProjectWorkspacePathOptions } from '../projects/project-workspace-path.js';
import {
  KnowledgeDocumentExistsError,
  knowledgeBodyHash,
  knowledgeSourceHash,
} from './knowledge-documents.js';
import {
  readScanFile,
  type ScanFileIdentity,
  type ScanReadHooks,
} from './knowledge-scan-reader.js';
import {
  applyKnowledgeScanPatterns,
  collectKnowledgeFiles,
  DEFAULT_EXTENSIONS,
  matchesKnowledgeFilter,
  normalizeKnowledgeExtension,
  resolveKnowledgeScanPath,
} from './knowledge-scan-utils.js';
import {
  parseKnowledgeFrontmatter,
  readKnowledgeDocuments,
} from './knowledge-storage.js';

const logger = createLogger({ name: 'knowledge-filesystem' });

/** Longest document, in characters, a directory scan indexes. */
const MAX_SCANNED_DOCUMENT_CHARACTERS = 500_000;
/**
 * Largest file a directory scan reads at all. UTF-8 spends at most three
 * bytes on one UTF-16 code unit, so a file above this size always decodes to
 * more than `MAX_SCANNED_DOCUMENT_CHARACTERS` and is skipped without being
 * read. A file at or below it is read and measured exactly as before.
 */
const MAX_SCANNED_FILE_BYTES = MAX_SCANNED_DOCUMENT_CHARACTERS * 3;

export async function listKnowledgeDocuments({
  projectSlug,
  namespace,
  filter,
  dataDir,
  listNamespaces,
  resolveStorageDir,
}: {
  projectSlug: string;
  namespace?: string;
  filter?: KnowledgeSearchFilter;
  dataDir: string;
  listNamespaces(projectSlug: string): KnowledgeNamespaceConfig[];
  resolveStorageDir(projectSlug: string, namespace: string): string;
}): Promise<KnowledgeDocumentMeta[]> {
  let docs: KnowledgeDocumentMeta[];
  if (namespace) {
    const storageDir = resolveStorageDir(projectSlug, namespace);
    docs = await readKnowledgeDocuments(
      { storageDir, dataDir, projectSlug, namespace },
      (transaction) => transaction.metadata(),
    );
  } else {
    docs = [];
    for (const namespaceConfig of listNamespaces(projectSlug)) {
      const storageDir = resolveStorageDir(projectSlug, namespaceConfig.id);
      docs.push(
        ...(await readKnowledgeDocuments(
          {
            storageDir,
            dataDir,
            projectSlug,
            namespace: namespaceConfig.id,
          },
          (transaction) => transaction.metadata(),
        )),
      );
    }
  }

  if (!filter) return docs;
  return docs.filter((document) => matchesKnowledgeFilter(document, filter));
}

export async function buildKnowledgeDirectoryTree({
  projectSlug,
  namespace,
  dataDir,
  resolveStorageDir,
}: {
  projectSlug: string;
  namespace: string;
  dataDir: string;
  resolveStorageDir(projectSlug: string, namespace: string): string;
}): Promise<KnowledgeTreeNode> {
  const storageDir = resolveStorageDir(projectSlug, namespace);
  return readKnowledgeDocuments(
    { storageDir, dataDir, projectSlug, namespace },
    (transaction) => {
      const metadata = transaction.metadata();
      const metadataByPath = new Map(
        metadata.map((document) => [
          document.path || document.filename,
          document,
        ]),
      );

      const visit = (relativePath: string): KnowledgeTreeNode => {
        const children = transaction
          .listDocumentDirectory(relativePath)
          .map((entry) => {
            const childPath = relativePath
              ? `${relativePath}/${entry.name}`
              : entry.name;
            if (entry.kind === 'directory') return visit(childPath);
            const document = metadataByPath.get(childPath);
            return {
              name: entry.name,
              path: childPath,
              type: 'file' as const,
              ...(document && { doc: document }),
            };
          });
        const fileCount = children.reduce(
          (count, child) =>
            count + (child.type === 'file' ? 1 : (child.fileCount ?? 0)),
          0,
        );
        return {
          name: relativePath ? relativePath.split('/').at(-1)! : namespace,
          path: relativePath || '.',
          type: 'directory',
          fileCount,
          children,
        };
      };

      return visit('');
    },
  );
}

/** What one directory scan did, in counts Station can say in its own words. */
export interface KnowledgeScanCounts {
  /** Files new to the namespace. */
  indexed: number;
  /** Files already in the namespace whose content changed, read again. */
  updated: number;
  /** Files already in the namespace and unchanged, left as they were. */
  alreadyIndexed: number;
  /** Files read and refused: empty, too large or unreadable. */
  skipped: number;
  /**
   * Files and folders the walk left out: names starting with a dot, build and
   * dependency folders, and what a `.gitignore` in the scanned folder covers.
   */
  ignored: number;
  /**
   * Folders left out because their `.gitignore` could not be trusted: a link,
   * too large, unreadable, or written in syntax Station does not interpret.
   */
  unreadableFolders: number;
  /** Folders left unread because they sit below the walk's depth cap. */
  tooDeepFolders: number;
  /** The walk stopped at a cap before it had looked at everything. */
  limited: boolean;
}

export async function scanKnowledgeDirectories({
  projectSlug,
  namespace = 'code',
  extensions,
  includePatterns,
  excludePatterns,
  storageAdapter,
  getNamespaceConfig,
  uploadDocument,
  listDocuments,
  updateDocument,
  prepareNamespace,
  workspacePathOptions,
  readHooks,
}: {
  projectSlug: string;
  namespace?: string;
  extensions?: string[];
  includePatterns?: string[];
  excludePatterns?: string[];
  storageAdapter?: IStorageAdapter;
  /**
   * How the project's own directory is resolved when the namespace declares
   * no `storageDir` (archive#1501). Omitted, the resolver reads the
   * ambient Station home.
   */
  workspacePathOptions?: ProjectWorkspacePathOptions;
  getNamespaceConfig(
    projectSlug: string,
    namespace: string,
  ): KnowledgeNamespaceConfig | undefined;
  uploadDocument(
    projectSlug: string,
    filename: string,
    content: string,
    source: 'directory-scan',
    namespace: string,
    sourceHash: string,
  ): Promise<unknown>;
  /** The documents the namespace already holds, to tell edited files from unchanged ones. */
  listDocuments(
    projectSlug: string,
    namespace: string,
  ): Promise<KnowledgeDocumentMeta[]>;
  /** Re-reads one document the namespace holds with new content. */
  updateDocument(
    projectSlug: string,
    docId: string,
    updates: { content: string; sourceHash: string },
    namespace: string,
  ): Promise<unknown>;
  /** Runs once, before the first write, and only when there is a file to write. */
  prepareNamespace?(): Promise<void>;
  /** Lets a test change the tree between the walk and a read. Production passes none. */
  readHooks?: ScanReadHooks;
}): Promise<KnowledgeScanCounts> {
  const counts: KnowledgeScanCounts = {
    indexed: 0,
    updated: 0,
    alreadyIndexed: 0,
    skipped: 0,
    ignored: 0,
    unreadableFolders: 0,
    tooDeepFolders: 0,
    limited: false,
  };
  const scanPath = await resolveKnowledgeScanPath(
    projectSlug,
    namespace,
    storageAdapter,
    getNamespaceConfig,
    workspacePathOptions,
  );
  if (!scanPath || !existsSync(scanPath)) return counts;

  const allowedExtensions = extensions
    ? new Set(
        extensions.map((extension) => normalizeKnowledgeExtension(extension)),
      )
    : DEFAULT_EXTENSIONS;
  // The patterns are applied inside the walk, so the walk's file cap counts
  // files this scan will index rather than files the patterns then discard.
  const walk = await collectKnowledgeFiles(
    scanPath,
    allowedExtensions,
    (filePath) =>
      applyKnowledgeScanPatterns(
        [filePath],
        scanPath,
        includePatterns,
        excludePatterns,
      ).length > 0,
    undefined,
    undefined,
    readHooks,
  );
  counts.ignored = walk.ignored;
  counts.unreadableFolders = walk.unreadable;
  counts.tooDeepFolders = walk.tooDeep;
  counts.limited = walk.limited;
  const files = walk.files;

  if (files.length > 0) await prepareNamespace?.();

  const held = new Map(
    files.length > 0
      ? (await listDocuments(projectSlug, namespace)).map((document) => [
          document.path || document.filename,
          document,
        ])
      : [],
  );
  for (const filePath of files) {
    const path = relative(scanPath, filePath);
    const identity = walk.identities.get(filePath);
    if (!identity) {
      counts.skipped += 1;
      continue;
    }
    const outcome = await indexScannedFile(
      filePath,
      identity,
      walk.root,
      held.get(path),
      {
        upload: (content, sourceHash) =>
          uploadDocument(
            projectSlug,
            path,
            content,
            'directory-scan',
            namespace,
            sourceHash,
          ),
        update: (docId, content, sourceHash) =>
          updateDocument(
            projectSlug,
            docId,
            { content, sourceHash },
            namespace,
          ),
      },
      readHooks,
    );
    counts[outcome] += 1;
  }
  return counts;
}

/** Whether two front matter metadata objects say the same thing. */
function sameMetadata(
  left: Record<string, unknown> | undefined,
  right: Record<string, unknown> | undefined,
): boolean {
  const normalise = (metadata: Record<string, unknown> | undefined) =>
    JSON.stringify(
      Object.entries(metadata ?? {}).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
    );
  return normalise(left) === normalise(right);
}

/**
 * One file of a directory scan.
 *
 * A path the namespace does not hold is added. A path a PREVIOUS SCAN added is
 * read again only when the file changed since: its stored `sourceHash`, the
 * hash of the file's raw bytes, is compared with the file's now, so an edit to
 * the front matter alone is a change too (the body hash would miss it) and an
 * unchanged file costs a read and no embedding. A document from before that
 * field existed is compared by body and front matter instead.
 *
 * A path held by something other than a scan (an upload, a sync) is somebody's
 * own document: the scan never overwrites it, and counts it as already there.
 *
 * The file is read through a handle, held to the identity the walk saw and to
 * the scanned folder, and cut off at the size bound (`readScanFile`).
 */
async function indexScannedFile(
  filePath: string,
  identity: ScanFileIdentity,
  root: string,
  held: KnowledgeDocumentMeta | undefined,
  writes: {
    upload: (content: string, sourceHash: string) => Promise<unknown>;
    update: (
      docId: string,
      content: string,
      sourceHash: string,
    ) => Promise<unknown>;
  },
  hooks: ScanReadHooks | undefined,
): Promise<'indexed' | 'updated' | 'alreadyIndexed' | 'skipped'> {
  try {
    if (held && held.source !== 'directory-scan') return 'alreadyIndexed';
    const read = await readScanFile(
      filePath,
      identity,
      root,
      MAX_SCANNED_FILE_BYTES,
      hooks,
    );
    if (read.status !== 'read' || read.bytes.length === 0) return 'skipped';
    const content = read.bytes.toString('utf-8');
    if (
      content.length === 0 ||
      content.length > MAX_SCANNED_DOCUMENT_CHARACTERS
    )
      return 'skipped';
    const sourceHash = knowledgeSourceHash(read.bytes);
    if (held) {
      const unchanged =
        held.sourceHash !== undefined
          ? held.sourceHash === sourceHash
          : held.contentHash === knowledgeBodyHash(content) &&
            sameMetadata(
              held.metadata,
              parseKnowledgeFrontmatter(content).metadata,
            );
      if (unchanged) return 'alreadyIndexed';
      await writes.update(held.id, content, sourceHash);
      return 'updated';
    }
    await writes.upload(content, sourceHash);
    return 'indexed';
  } catch (error) {
    // Added by another request since the namespace was read: nothing to do.
    if (error instanceof KnowledgeDocumentExistsError) return 'alreadyIndexed';
    logger.debug('Failed to index file during directory scan', { error });
    return 'skipped';
  }
}
