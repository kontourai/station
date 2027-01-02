import { useMutation, useQueryClient } from '@tanstack/react-query';
import { envelopeError, StationHttpError } from '../client/api-error-message';
import { type JsonEnvelope, readJsonBody } from '../client/http';
import {
  type QueryConfig,
  resolveApiBase,
  useApiQuery,
  useApiQueryRefetchingInvalidatedOnMount,
} from '../query-core';
import {
  readCodingWriteResponse,
  refreshWrittenFolder,
} from './coding-write-response';

/**
 * Where a coding request acts (#2412): the Project it belongs to and the
 * folder inside it. The server refuses a folder outside the named Project's
 * working directory (or a registered worktree of its repository), so every coding
 * call carries both.
 */
export interface CodingLocation {
  projectSlug: string;
  workingDir: string;
}

function codingQuery(location: CodingLocation): string {
  return `projectSlug=${encodeURIComponent(location.projectSlug)}&path=${encodeURIComponent(location.workingDir)}`;
}

function isCodingLocation(
  location: CodingLocation | undefined,
): location is CodingLocation {
  return !!location?.projectSlug && !!location.workingDir;
}

export interface CodingFileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  modified?: string;
  children?: CodingFileEntry[];
  /**
   * Why a folder's `children` say nothing about what is in it: the answer did
   * not go that far (read it with `useCodingFolderQuery`), or Station may not
   * read the folder. Absent from an older Station.
   */
  contents?: 'not-loaded' | 'unreadable';
}

async function postCodingFiles<T>(
  op: 'create' | 'rename' | 'delete',
  body: Record<string, unknown>,
  apiBase?: string,
): Promise<T> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/coding/files/${op}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  const data = await readCodingWriteResponse<T>(
    response,
    `Failed to ${op} file`,
  );
  if (op !== 'delete' && data === undefined)
    throw new Error('File response is missing data');
  return data as T;
}

/** Create an empty file or a directory at `target` (relative to `workingDir`). */
export function createCodingFile(
  location: CodingLocation,
  target: string,
  type: 'file' | 'directory',
  apiBase?: string,
): Promise<CodingFileEntry> {
  return postCodingFiles<CodingFileEntry>(
    'create',
    {
      projectSlug: location.projectSlug,
      path: location.workingDir,
      target,
      type,
    },
    apiBase,
  );
}

/** Rename or move `from` to `to` (both relative to `workingDir`). */
export function renameCodingFile(
  location: CodingLocation,
  from: string,
  to: string,
  apiBase?: string,
): Promise<CodingFileEntry> {
  return postCodingFiles<CodingFileEntry>(
    'rename',
    {
      projectSlug: location.projectSlug,
      path: location.workingDir,
      from,
      to,
    },
    apiBase,
  );
}

/** Delete a file or directory at `target` (relative to `workingDir`). */
export function deleteCodingFile(
  location: CodingLocation,
  target: string,
  apiBase?: string,
): Promise<void> {
  return postCodingFiles<void>(
    'delete',
    { projectSlug: location.projectSlug, path: location.workingDir, target },
    apiBase,
  );
}

export async function fetchCodingFiles(
  location: CodingLocation,
  apiBase?: string,
): Promise<CodingFileEntry[]> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/coding/files?${codingQuery(location)}`,
  );
  const entries = await readEnvelopeData<CodingFileEntry[]>(
    response,
    'Failed to load files',
  );
  if (!Array.isArray(entries)) throw new Error('Invalid file list');
  return entries;
}

/** One folder's own entries, with paths relative to `workingDir`. */
export interface CodingFolder {
  entries: CodingFileEntry[];
  /** The folder holds, or may hold, more entries than these. */
  truncated: boolean;
  /**
   * How many entries the folder holds. Absent from an older Station, which
   * cannot say, and from a search.
   */
  total?: number;
}

/** Entries of one folder that a read asks for unless told otherwise. */
const CODING_FOLDER_LIMIT = 5_000;
/** The most entries of one folder that a read can ask for. */
export const CODING_FOLDER_MAX = 50_000;
/** Where an older Station stopped a listing, folders inside included. */
const OLDER_LISTING_LIMIT = 500;

const countEntries = (entries: CodingFileEntry[]): number =>
  entries.reduce(
    (sum, { children }) => sum + 1 + countEntries(children ?? []),
    0,
  );

/** An older Station lists a folder it did not open as an empty one. */
const askInsideEmpty = (entry: CodingFileEntry): CodingFileEntry =>
  entry.type !== 'directory'
    ? entry
    : entry.children?.length
      ? { ...entry, children: entry.children.map(askInsideEmpty) }
      : { ...entry, children: [], contents: 'not-loaded' };

/**
 * Read `folder` (relative to `workingDir`, `''` for the workspace itself).
 * The workspace answers with the folders in it as far as one answer goes; any
 * other folder answers with its own entries only. `limit` asks for more of a
 * folder that holds more than 5,000 entries.
 *
 * A Station from before folders were listed whole stops a workspace listing
 * at 500 entries without saying so. Such an answer is asked for again as the
 * workspace's own entries alone, and `truncated` then says it may be cut.
 */
export async function fetchCodingFolder(
  location: CodingLocation,
  folder: string,
  apiBase?: string,
  limit?: number,
): Promise<CodingFolder> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const target = folder
    ? {
        ...location,
        workingDir: `${location.workingDir.replace(/[\\/]+$/, '')}/${folder}`,
      }
    : location;
  const read = async (bounds: string) => {
    const response = await authenticatedFetch(
      `${resolvedApiBase}/api/coding/files?${codingQuery(target)}${bounds}`,
    );
    const body = (await readJsonBody(response)) as
      | (JsonEnvelope<CodingFileEntry[]> & {
          truncated?: boolean;
          total?: number;
        })
      | undefined;
    if (!response.ok || !body?.success)
      throw envelopeError(response, body, 'Failed to load files');
    if (!Array.isArray(body.data)) throw new Error('Invalid file list');
    return { ...body, data: body.data };
  };
  const ownEntries = `&depth=0&maxEntries=${limit ?? CODING_FOLDER_LIMIT}`;
  let body = await read(
    folder ? ownEntries : limit ? `&maxEntries=${limit}` : '',
  );
  const older = typeof body.total !== 'number';
  if (older && !folder && countEntries(body.data) >= OLDER_LISTING_LIMIT)
    body = await read(ownEntries);
  const inWorkspace = (entry: CodingFileEntry): CodingFileEntry => ({
    ...entry,
    path: folder ? `${folder}/${entry.path}` : entry.path,
  });
  return {
    entries: (older ? body.data.map(askInsideEmpty) : body.data).map(
      inWorkspace,
    ),
    truncated: older
      ? body.data.length >= CODING_FOLDER_LIMIT
      : body.truncated === true,
    ...(!older && { total: body.total }),
  };
}

/**
 * Files and folders of the whole workspace whose name holds `query`, or whose
 * path does when it has a `/`. Files that Git ignores are left out.
 */
export async function searchCodingFiles(
  location: CodingLocation,
  query: string,
  apiBase?: string,
): Promise<CodingFolder> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/coding/files/search?${codingQuery(location)}&query=${encodeURIComponent(query)}&maxResults=${FILE_SEARCH_LIMIT}&match=name`,
  );
  const body = (await readJsonBody(response)) as
    | (JsonEnvelope<CodingFileEntry[]> & { scanTruncated?: boolean })
    | undefined;
  if (!response.ok || !body?.success)
    throw envelopeError(response, body, 'Failed to search files');
  return {
    // An older Station also answers with looser matches.
    entries: (body.data ?? []).filter((entry) => holdsQuery(entry, query)),
    truncated: body.scanTruncated === true,
  };
}

const FILE_SEARCH_LIMIT = 200;

function holdsQuery({ name, path }: CodingFileEntry, query: string): boolean {
  const wanted = query.toLowerCase();
  return (wanted.includes('/') ? path : name).toLowerCase().includes(wanted);
}

export interface CodingFileMentionCandidates {
  entries: CodingFileEntry[];
  partial: boolean;
}

const FILE_MENTION_LOOKUP_LIMIT = 200;

/** Bounded, host-ranked metadata lookup for composer file mentions. */
export async function fetchCodingFileMentionCandidates(
  location: CodingLocation,
  query: string,
  requestScope: ApiRequestScope & { isCurrent: () => boolean },
  signal?: AbortSignal,
): Promise<CodingFileMentionCandidates> {
  const resolvedApiBase = await resolveApiBase(requestScope.apiBase);
  const response = await getJson(
    `${resolvedApiBase}/api/coding/files/search?${codingQuery(location)}&query=${encodeURIComponent(query)}&maxResults=${FILE_MENTION_LOOKUP_LIMIT + 1}`,
    { signal, requestScope },
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: CodingFileEntry[];
    scanTruncated?: boolean;
    error?: string;
  };
  if (!result.success)
    throw new Error(apiErrorMessage(result, 'Failed to load file mentions'));
  const source = result.data ?? [];
  return {
    entries: source.slice(0, FILE_MENTION_LOOKUP_LIMIT),
    partial:
      result.scanTruncated === true ||
      source.length > FILE_MENTION_LOOKUP_LIMIT,
  };
}

/** One file a commit would record, compared with the last commit. */
export interface CodingChangedFile {
  path: string;
  change: 'new' | 'changed' | 'deleted';
  /** Some or all of the change is already in git's staging area. */
  staged: boolean;
  /** Why this new file deserves a look before it is committed. */
  concern?: string;
}

/**
 * What a commit would record now: the patch, its files, and the revision
 * `useGitCommitMutation` sends back so only what was shown is committed.
 * `revision` is null where there is no repository, and from an older Station,
 * which cannot commit chosen files.
 */
export interface CodingChanges {
  diff: string;
  files: CodingChangedFile[];
  /** Repositories of their own inside this one, which a commit leaves out. */
  nested?: string[];
  revision: string | null;
  /** What the patch leaves out: a credential, a link, whatever is too large. */
  undrawn?: string[];
  /** Why, by path. Absent on an older host. */
  undrawnReasons?: Record<string, string>;
  /** How many changed files have a name that is no text, so nobody can choose them. */
  unnamed?: number;
  /** Files kept changing during the read: the patch may be a moment old. */
  changing?: boolean;
  /** Why there is no patch, when the files are known but it cannot be drawn. */
  patchError?: string;
}

export function fetchCodingChanges(
  location: CodingLocation,
  apiBase?: string,
): Promise<CodingChanges> {
  return readCodingChanges(location, apiBase, '&undrawn=named');
}

async function readCodingChanges(
  location: CodingLocation,
  apiBase: string | undefined,
  partial: '' | '&undrawn=named',
): Promise<CodingChanges> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/coding/git/diff?${codingQuery(location)}${partial}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: Partial<CodingChanges> | string;
    error?: string;
    code?: string;
  } & Partial<Pick<CodingChanges, 'files' | 'nested' | 'revision'>>;
  if (!result.success && result.code === 'patch-unavailable') {
    return {
      diff: '',
      files: result.files ?? [],
      nested: result.nested ?? [],
      revision: result.revision ?? null,
      patchError: apiErrorMessage(result, 'Failed to load diff'),
    };
  }
  if (!result.success) {
    if (response.status === 409 && result.code === 'uses-jj')
      throw envelopeError(response, result, 'Failed to load diff');
    throw new Error(apiErrorMessage(result, 'Failed to load diff'));
  }
  if (typeof result.data === 'string') {
    return { diff: result.data, files: [], revision: null };
  }
  return {
    diff: result.data?.diff ?? '',
    files: result.data?.files ?? [],
    nested: result.data?.nested ?? [],
    undrawn: result.data?.undrawn ?? [],
    undrawnReasons: result.data?.undrawnReasons ?? {},
    unnamed: result.data?.unnamed ?? 0,
    changing: result.data?.changing === true,
    revision: result.data?.revision ?? null,
  };
}

/** The patch, or the reason there is none: never an empty patch for both. */
function patchOf(changes: CodingChanges): string {
  if (changes.patchError !== undefined)
    throw new StationHttpError(400, changes.patchError, {
      code: 'patch-unavailable',
    });
  return changes.diff;
}

/** The whole patch or an error: a bare string cannot say what it leaves out. */
export async function fetchCodingDiff(
  location: CodingLocation,
  apiBase?: string,
): Promise<string> {
  return patchOf(await readCodingChanges(location, apiBase, ''));
}

export async function fetchCodingFileContent(
  location: CodingLocation,
  filePath: string,
  apiBase?: string,
): Promise<string> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  // `path` is the workspace root and `file` is relative to it — the file tree
  // emits workspace-relative paths, so the server resolves against the project
  // directory rather than its own cwd.
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/coding/files/content?${codingQuery(location)}&file=${encodeURIComponent(filePath)}`,
  );
  const result = (await response.json()) as {
    success: boolean;
    data?: { content?: string } | string;
    error?: string;
  };
  if (!result.success) {
    throw new Error(apiErrorMessage(result, 'Failed to load file content'));
  }
  if (typeof result.data === 'string') {
    return result.data;
  }
  return result.data?.content ?? '';
}

/**
 * The Voice WebSocket server binds a
 * dedicated port (`serverPort + 2`) that is independent of `apiBase`'s own
 * port (the client's resolved API base may be the UI's same-origin port,
 * not the server's — see #198), so it must be queried from the backend
 * rather than derived by arithmetic on `apiBase`.
 */
export async function fetchVoicePort(apiBase?: string): Promise<number> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/system/voice-port`,
  );
  const result = (await response.json()) as {
    port?: number;
    voice?: boolean;
    unavailable?: { port: number; portInUse: boolean };
    data?: { port?: number };
  };
  // The Station runs without voice and keeps trying to open its port.
  if (result.unavailable)
    throw Object.assign(
      new Error(
        result.unavailable.portInUse
          ? `Voice isn’t available: another program on the Station’s computer uses port ${result.unavailable.port}. Close it, then try again.`
          : `Voice isn’t available: the Station couldn’t open port ${result.unavailable.port}. It keeps trying.`,
      ),
      { code: 'voice_port_unavailable' },
    );
  // A Station answers a page on an address it only added to its list that the
  // voice socket is closed to it, so the page can say so and offer the way on.
  if (result.voice === false)
    throw Object.assign(
      new Error(
        'Voice isn’t available from this address. Use the Station app or the Station’s own address.',
      ),
      { code: 'voice_unavailable_from_address' },
    );
  const port = result.port ?? result.data?.port;
  if (!port) {
    throw new Error('Voice port unavailable');
  }
  return port;
}

/**
 * Runs a command in `location` as the Station's operator (#2412). A paired
 * device needs the operator's `coding:exec` grant; without it the server
 * answers 403 with code `coding-exec-not-granted`, and this rejects with its
 * message.
 */
export async function executeCodingCommand(
  command: string,
  location: CodingLocation,
  apiBase?: string,
): Promise<{ stdout?: string; stderr?: string }> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/coding/exec`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectSlug: location.projectSlug,
        command,
        cwd: location.workingDir,
      }),
    },
  );
  const result = (await response.json()) as {
    success?: boolean;
    data?: { stdout?: string; stderr?: string };
    error?: string;
  };
  if (!response.ok) {
    throw new Error(apiErrorMessage(result, `HTTP ${response.status}`));
  }
  return result.data ?? {};
}

// Folder prefixes let edits and checkpoint restores refresh every view of
// that folder. Reads also depend on the Project and explicit Station base.
function codingReadKey(
  read: 'coding-files' | 'coding-diff' | 'coding-file-content',
  location: CodingLocation | undefined,
  apiBase: string | undefined,
) {
  return [
    read,
    location?.workingDir ?? '',
    location?.projectSlug ?? '',
    apiBase ?? '',
  ];
}

/**
 * One folder's entries (`''` for the workspace), read when it is opened.
 * Creating, renaming or deleting a file refreshes every folder read, a closed
 * one when it is opened next. `config.limit` asks for more of a huge folder.
 */
export function useCodingFolderQuery(
  location: CodingLocation | undefined,
  folder: string,
  apiBase?: string,
  config?: QueryConfig<CodingFolder> & { limit?: number },
) {
  const limit = config?.limit;
  return useApiQueryRefetchingInvalidatedOnMount(
    [
      ...codingReadKey('coding-files', location, apiBase),
      'folder',
      folder,
      ...(limit ? [limit] : []),
    ],
    () => fetchCodingFolder(location!, folder, apiBase, limit),
    {
      // Asking for more of the same folder keeps what is already shown.
      keepPreviousData: limit !== undefined,
      refetchIntervalForError: config?.refetchIntervalForError,
      enabled: isCodingLocation(location) && (config?.enabled ?? true),
      retry: config?.retry,
      staleTime: config?.staleTime,
      gcTime: config?.gcTime,
    },
  );
}

/** Search every file of the workspace; idle while `query` is empty. */
export function useCodingFileSearchQuery(
  location: CodingLocation | undefined,
  query: string,
  apiBase?: string,
  config?: QueryConfig<CodingFolder>,
) {
  return useApiQuery(
    [...codingReadKey('coding-files', location, apiBase), 'search', query],
    () => searchCodingFiles(location!, query, apiBase),
    {
      enabled:
        isCodingLocation(location) && query !== '' && (config?.enabled ?? true),
      retry: config?.retry,
      staleTime: config?.staleTime,
      gcTime: config?.gcTime,
    },
  );
}

export function useCodingFilesQuery(
  location: CodingLocation | undefined,
  apiBase?: string,
  config?: QueryConfig<CodingFileEntry[]>,
) {
  return useApiQuery(
    codingReadKey('coding-files', location, apiBase),
    () => fetchCodingFiles(location!, apiBase),
    {
      enabled: isCodingLocation(location) && (config?.enabled ?? true),
      retry: config?.retry,
      staleTime: config?.staleTime,
      gcTime: config?.gcTime,
    },
  );
}

export function useCodingFileMentionCandidatesQuery(
  location: CodingLocation | undefined,
  query: string,
  requestScope?: ApiRequestScope & { isCurrent: () => boolean },
) {
  return useApiQuery(
    [
      'coding-file-mentions',
      requestScope?.apiBase ?? '',
      requestScope?.authorityKey ?? '',
      location?.projectSlug ?? '',
      location?.workingDir ?? '',
      query,
    ],
    (signal) =>
      fetchCodingFileMentionCandidates(location!, query, requestScope!, signal),
    {
      enabled: isCodingLocation(location) && !!requestScope,
      // The host keeps a short-lived index (#6603); repeating a query within
      // this window (backspace, retyping) reuses the answer.
      staleTime: 15_000,
      gcTime: 60_000,
      // Consumers render the held answer marked as updating while the next
      // query's lookup runs (`isPlaceholderData`).
      keepPreviousData: true,
    },
  );
}

/** The one read behind both hooks below, so list and patch are one moment. */
function useCodingChanges<T>(
  location: CodingLocation | undefined,
  apiBase: string | undefined,
  config:
    | { enabled?: boolean; staleTime?: number; gcTime?: number }
    | undefined,
  select: (changes: CodingChanges) => T,
) {
  return useApiQueryRefetchingInvalidatedOnMount(
    codingReadKey('coding-diff', location, apiBase),
    () => fetchCodingChanges(location!, apiBase),
    {
      enabled: isCodingLocation(location) && (config?.enabled ?? true),
      staleTime: config?.staleTime,
      gcTime: config?.gcTime,
      select,
    },
  );
}

const everythingOf = (changes: CodingChanges) => changes;

/** The patch of everything a commit would record. */
export function useCodingDiffQuery(
  location: CodingLocation | undefined,
  apiBase?: string,
  config?: QueryConfig<string>,
) {
  return useCodingChanges(location, apiBase, config, patchOf);
}

/** The files a commit would record, with the revision to commit them by. */
export function useCodingChangesQuery(
  location: CodingLocation | undefined,
  apiBase?: string,
  config?: QueryConfig<CodingChanges>,
) {
  return useCodingChanges(location, apiBase, config, everythingOf);
}

export function useCodingFileContentQuery(
  location: CodingLocation | undefined,
  filePath: string | undefined,
  apiBase?: string,
  config?: QueryConfig<string>,
) {
  return useApiQuery(
    [
      ...codingReadKey('coding-file-content', location, apiBase),
      filePath ?? '',
    ],
    () => fetchCodingFileContent(location!, filePath!, apiBase),
    {
      enabled:
        isCodingLocation(location) && !!filePath && (config?.enabled ?? true),
      staleTime: config?.staleTime,
      gcTime: config?.gcTime,
    },
  );
}

function requireCodingLocation(
  location: CodingLocation | undefined,
): CodingLocation {
  if (!isCodingLocation(location))
    throw new Error('No Project folder to change files in');
  return location;
}

/** A made, renamed or deleted file is also a change to commit. */
function useInvalidateCodingFiles(workingDir: string | undefined) {
  const queryClient = useQueryClient();
  return () =>
    workingDir ? refreshWrittenFolder(queryClient, workingDir) : undefined;
}

export function useCreateCodingFileMutation(
  location: CodingLocation | undefined,
  apiBase?: string,
) {
  const invalidate = useInvalidateCodingFiles(location?.workingDir);
  return useMutation({
    mutationFn: (vars: { target: string; type: 'file' | 'directory' }) =>
      createCodingFile(
        requireCodingLocation(location),
        vars.target,
        vars.type,
        apiBase,
      ),
    onSuccess: invalidate,
  });
}

export function useRenameCodingFileMutation(
  location: CodingLocation | undefined,
  apiBase?: string,
) {
  const invalidate = useInvalidateCodingFiles(location?.workingDir);
  return useMutation({
    mutationFn: (vars: { from: string; to: string }) =>
      renameCodingFile(
        requireCodingLocation(location),
        vars.from,
        vars.to,
        apiBase,
      ),
    onSuccess: invalidate,
  });
}

export function useDeleteCodingFileMutation(
  location: CodingLocation | undefined,
  apiBase?: string,
) {
  const invalidate = useInvalidateCodingFiles(location?.workingDir);
  return useMutation({
    mutationFn: (vars: { target: string }) =>
      deleteCodingFile(requireCodingLocation(location), vars.target, apiBase),
    onSuccess: invalidate,
  });
}

import { apiErrorMessage } from '../api-core';
import {
  type ApiRequestScope,
  authenticatedFetch,
  getJson,
  readEnvelopeData,
} from '../client/http';
