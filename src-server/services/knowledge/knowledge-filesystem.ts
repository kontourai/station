import { existsSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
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
} from './knowledge-documents.js';
import {
  applyKnowledgeScanPatterns,
  collectKnowledgeFiles,
  DEFAULT_EXTENSIONS,
  matchesKnowledgeFilter,
  normalizeKnowledgeExtension,
  resolveKnowledgeScanPath,
} from './knowledge-scan-utils.js';
import { readKnowledgeDocuments } from './knowledge-storage.js';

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
  /** Folders left out because their `.gitignore` could not be trusted. */
  unreadableFolders: number;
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
    updates: { content: string },
    namespace: string,
  ): Promise<unknown>;
  /** Runs once, before the first write, and only when there is a file to write. */
  prepareNamespace?(): Promise<void>;
}): Promise<KnowledgeScanCounts> {
  const counts: KnowledgeScanCounts = {
    indexed: 0,
    updated: 0,
    alreadyIndexed: 0,
    skipped: 0,
    ignored: 0,
    unreadableFolders: 0,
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
  );
  counts.ignored = walk.ignored;
  counts.unreadableFolders = walk.unreadable;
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
    const outcome = await indexScannedFile(filePath, held.get(path), {
      upload: (content) =>
        uploadDocument(projectSlug, path, content, 'directory-scan', namespace),
      update: (docId, content) =>
        updateDocument(projectSlug, docId, { content }, namespace),
    });
    counts[outcome] += 1;
  }
  return counts;
}

/**
 * One file of a directory scan. A path the namespace does not hold is added.
 * One it holds is read again only when its content changed since it was
 * indexed: its stored hash is compared with the file's, so an unchanged file
 * costs a read and no embedding.
 */
async function indexScannedFile(
  filePath: string,
  held: KnowledgeDocumentMeta | undefined,
  writes: {
    upload: (content: string) => Promise<unknown>;
    update: (docId: string, content: string) => Promise<unknown>;
  },
): Promise<'indexed' | 'updated' | 'alreadyIndexed' | 'skipped'> {
  try {
    // Size first: an empty or oversized file is skipped without its bytes
    // ever being read into memory. `lstat`, so a file swapped for a link
    // since the walk is not read through either.
    const info = await lstat(filePath);
    if (!info.isFile() || info.size === 0 || info.size > MAX_SCANNED_FILE_BYTES)
      return 'skipped';
    const content = await readFile(filePath, 'utf-8');
    if (
      content.length === 0 ||
      content.length > MAX_SCANNED_DOCUMENT_CHARACTERS
    )
      return 'skipped';
    if (held) {
      if (held.contentHash === knowledgeBodyHash(content))
        return 'alreadyIndexed';
      await writes.update(held.id, content);
      return 'updated';
    }
    await writes.upload(content);
    return 'indexed';
  } catch (error) {
    // Added by another request since the namespace was read: nothing to do.
    if (error instanceof KnowledgeDocumentExistsError) return 'alreadyIndexed';
    logger.debug('Failed to index file during directory scan', { error });
    return 'skipped';
  }
}
