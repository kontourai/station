import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  type KitRecord,
  type KnowledgeAdapterDescriptor,
  type KnowledgeStoreAdapter,
  MARKDOWN_FOLDER_ADAPTER_ID,
} from '@kontourai/station-contracts/knowledge-store';
import {
  isInsideScanRoot,
  readScanFile,
} from '../../services/knowledge/knowledge-scan-reader.js';
import { collectKnowledgeFiles } from '../../services/knowledge/knowledge-scan-utils.js';
import { mapWithConcurrency } from '../../utils/bounded-async.js';
import { ReadOnlyStoreError } from '../errors.js';

const extensions = new Set(['.md', '.markdown', '.txt']);
const fileLimit = 1000;
const byteLimit = 8 * 1024 * 1024;
const fileBytes = 64 * 1024;
const unavailable = 'Folder changed or unavailable. Check it and reconnect.';
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

async function directory(path: string) {
  if (!isAbsolute(path) || dirname(resolve(path)) === resolve(path))
    throw new Error(unavailable);
  const [stat, canonical] = await Promise.all([
    lstat(resolve(path), { bigint: true }),
    realpath(path),
  ]);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error(unavailable);
  return {
    canonical,
    identity: digest(
      JSON.stringify([
        canonical,
        String(stat.dev),
        String(stat.ino),
        String(stat.birthtimeNs),
      ]),
    ),
  };
}

export async function markdownFolderIdentity(path: string) {
  return (await directory(path)).identity;
}

async function checkedFolder(path: string, home: string) {
  const [folder, station, user] = await Promise.all([
    directory(path),
    realpath(home),
    realpath(homedir()),
  ]);
  if (
    isInsideScanRoot(station, folder.canonical) ||
    isInsideScanRoot(folder.canonical, station) ||
    isInsideScanRoot(folder.canonical, user)
  )
    throw new Error(unavailable);
  return folder;
}

function refuse(op: string) {
  return async () => {
    throw new ReadOnlyStoreError(op);
  };
}

export function createMarkdownFolderDescriptor(
  stationHome: string,
  enabled: () => boolean,
): KnowledgeAdapterDescriptor {
  function reader(storeRoot: string, folderIdentity: string | undefined) {
    async function current() {
      if (!enabled() || !folderIdentity) throw new Error(unavailable);
      const folder = await checkedFolder(storeRoot, stationHome);
      if (folder.identity !== folderIdentity || !enabled())
        throw new Error(unavailable);
      return folder.canonical;
    }

    // Rewalk for every read, including exact citations. An old ID cannot bypass
    // a new ignore rule, and no caller-supplied string is ever joined to a path.
    async function read(
      limit: number,
      signal?: AbortSignal,
      options: { wanted?: string; firstOnly?: boolean } = {},
    ) {
      signal?.throwIfAborted();
      const root = await current();
      const scan = await collectKnowledgeFiles(
        root,
        extensions,
        undefined,
        Math.min(limit, fileLimit),
        undefined,
        {},
        signal,
      );
      if (scan.root !== root) throw new Error(unavailable);
      let done = false;
      let incomplete = scan.unreadable > 0 || scan.incomplete;
      let bytes = 0;
      let examined = 0;
      let hasMore = scan.limited;
      // Reserve bytes in scan order before the first await. A batch keeps
      // at most eight handles open and returns records in that same order.
      // Validation reads exactly through the first decodable file.
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const entries = await mapWithConcurrency(
        scan.files,
        options.firstOnly ? 1 : 8,
        async (path): Promise<KitRecord | undefined> => {
          if (done) return;
          signal?.throwIfAborted();
          if (!enabled()) throw new Error(unavailable);
          const name = relative(root, path).split(sep).join('/');
          const id = `file-${digest(JSON.stringify([folderIdentity, name]))}`;
          if (options.wanted && id !== options.wanted) return;
          examined++;
          const identity = scan.identities.get(path);
          if (identity?.nlink !== 1n || identity.size > fileBytes) {
            incomplete = true;
            return;
          }
          bytes += Number(identity.size);
          if (bytes > byteLimit) {
            hasMore = true;
            done = true;
            return;
          }
          const result = await readScanFile(
            path,
            identity,
            root,
            Number(identity.size),
          );
          if (
            result.status !== 'read' ||
            result.bytes.length !== result.size ||
            result.bytes.includes(0)
          ) {
            incomplete = true;
            return;
          }
          let body: string;
          try {
            body = decoder.decode(result.bytes);
          } catch {
            incomplete = true;
            return;
          }
          if (options.firstOnly) done = true;
          return {
            id,
            type: 'raw',
            title: name,
            body,
            category: 'notes',
            provenance: { agent: MARKDOWN_FOLDER_ADAPTER_ID, note: name },
            created_at: identity.birthtime.toISOString(),
            updated_at: identity.mtime.toISOString(),
          };
        },
        signal,
        { settleInFlightOnAbort: true },
      );
      const records = entries.filter((record) => record !== undefined);
      await current();
      signal?.throwIfAborted();
      if (incomplete && records.length === 0) throw new Error(unavailable);
      return { records, examined, hasMore, incomplete };
    }
    return { read, current };
  }

  return {
    id: MARKDOWN_FOLDER_ADAPTER_ID,
    displayName: 'Markdown folder · read only',
    async validateRoot(path) {
      try {
        if (!enabled()) throw new Error(unavailable);
        const identity = await markdownFolderIdentity(path);
        const scan = await reader(path, identity).read(fileLimit, undefined, {
          firstOnly: true,
        });
        if (!scan.records.length)
          return {
            ok: false,
            reason: 'Choose a folder with Markdown or text files.',
          };
        return { ok: true, folderIdentity: identity };
      } catch {
        return {
          ok: false,
          reason: 'Choose a readable notes folder outside Station data.',
        };
      }
    },
    validateRegistration(root) {
      if (
        !enabled() ||
        !root.folderIdentity ||
        !root.registrationId ||
        root.readPolicy ||
        (root.scope.kind === 'project' && !root.projectId)
      )
        throw new Error(unavailable);
    },
    async create({ storeRoot, folderIdentity }) {
      const { read, current } = reader(storeRoot, folderIdentity);
      async function list() {
        const batch = await read(fileLimit);
        if (batch.hasMore || batch.incomplete)
          throw new Error(
            'Folder list is incomplete. Search for a note instead.',
          );
        return batch.records;
      }

      return {
        supportsIndexing: false,
        create: refuse('create'),
        update: refuse('update'),
        link: refuse('link'),
        propose: refuse('propose'),
        apply: refuse('apply'),
        reject: refuse('reject'),
        supersede: refuse('supersede'),
        retire: refuse('retire'),
        readRecordBatch: (limit, signal) => read(limit, signal),
        async get(id) {
          const result = await read(fileLimit, undefined, { wanted: id });
          return result.records[0] ?? null;
        },
        async getLinks() {
          await current();
          return { forward: [], reverse: [] };
        },
        async listByCategory(category, options) {
          return (
            options?.prefix
              ? 'notes'.startsWith(category)
              : category === 'notes'
          )
            ? list()
            : [];
        },
        async listByType(type) {
          return type === 'raw' ? list() : [];
        },
      } satisfies KnowledgeStoreAdapter;
    },
  };
}
