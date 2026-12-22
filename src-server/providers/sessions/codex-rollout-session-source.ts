import { existsSync, lstatSync, opendirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { ProviderSessionSourceAffinity } from '@kontourai/station-contracts/provider';
import type {
  ProviderRuntimeEvent as CanonicalRuntimeEvent,
  ProviderRuntimeErrorEvent,
} from '@kontourai/station-contracts/runtime-events';
import { isRecord } from '../../utils/is-record.js';
import { PARAGRAPH_BREAK } from '../adapters/paragraph-boundary.js';
import { providerFailure } from '../provider-failure.js';
import {
  boundedPrompt,
  projectBoundedToolOutput,
  truncateJsonString,
  utf8Chunks,
} from '../tool-output-projection.js';
import type {
  AttachedSessionCursor,
  AttachedSessionDescriptor,
  AttachedSessionDiscoveryPage,
  AttachedSessionDiscoveryResult,
  AttachedSessionReadResult,
  AttachedSessionSource,
  AttachedSessionSourceOutcome,
} from './attached-session-source.js';
import {
  isCodexRolloutName,
  isCompressedCodexRollout,
  plainCodexRolloutName,
} from './codex-rollout-file.js';
import { isSessionSourceAffinity } from './session-source-affinity.js';
import {
  asRecord,
  boundedInteger,
  digest,
  isPlainRecord,
  text,
} from './session-source-values.js';
import {
  deriveConfigHomeAffinity,
  readCompressedWindow,
  readLeadingLine,
  readStoredLeadingLine,
  readWindow,
  resolveConfigHomeAffinity,
  transcriptRevision,
} from './transcript-file-io.js';

const DEFAULT_MAX_HOMES = 16;
const MAX_HOMES_CEILING = 32;
const DEFAULT_MAX_CANDIDATES = 128;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_LINE_BYTES = 128 * 1024;
/**
 * The first record alone may be longer: Codex writes a session's instructions
 * and every tool's schema into it, which passes 128 KiB with a few servers.
 */
export const MAX_ROLLOUT_HEADER_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_EVENTS = 512;
const DEFAULT_MAX_TRAVERSAL_ENTRIES = 1024;
const DEFAULT_MAX_DEPTH = 8;
const DEFAULT_READ_YIELD_EVERY_LINES = 256;
const MAX_CANDIDATES_CEILING = 512;
/** Total rollouts one discovery reads across every Codex home. */
const MAX_TOTAL_CANDIDATES = 512;
const MAX_BYTES_CEILING = 2 * 1024 * 1024;
const MAX_LINE_BYTES_CEILING = 128 * 1024;
const MAX_EVENTS_CEILING = 512;
const MAX_TRAVERSAL_ENTRIES_CEILING = 4096;
const MAX_DEPTH_CEILING = 16;
// Worst-case JSON escaping still fits the common 128 KiB source-state ceiling.
const MAX_OPEN_TOOLS = 24;
const MAX_CURSOR_TEXT_BYTES = 192;
const MAX_OPEN_TOOL_STATE_BYTES = 16 * 1024;
const MAX_PROMPT_BYTES = 32 * 1024;
const MAX_TEXT_CHUNK_BYTES = 16 * 1024;
const MAX_DIAGNOSTIC_TEXT_BYTES = 4096;
const EPOCH = '1970-01-01T00:00:00.000Z';
const SOURCE_HOME_NAMESPACE = 'codex-config-home';

interface CodexCursorState extends Record<string, unknown> {
  version: 1;
  activityObserved?: true;
  /**
   * This turn already imported assistant text: the next assistant MESSAGE
   * opens a new paragraph (see `paragraph-boundary.ts`). Persisted with the
   * cursor because consecutive messages arrive as separate rollout lines.
   */
  assistantTextObserved?: true;
  pendingTurn?: { turnId: string; createdAt: string; lineOffset: number };
  openTools?: Array<{ callId: string; toolName: string; turnId: string }>;
  skipOversizedLine?: true;
}

interface ParserState {
  turnId?: string;
  codex: CodexCursorState;
}

interface SourceRegistration {
  path: string;
  relativePath: string;
  fileIdentity: string;
  descriptor: AttachedSessionDescriptor;
}

interface MappedRecord {
  events: CanonicalRuntimeEvent[];
  state: ParserState;
}

interface CodexRolloutSessionSourceOptions {
  /** Codex config directory, not its sessions child. */
  homeDir?: string;
  /**
   * The other Codex homes Station itself points sessions at (a connection's
   * `configHome`, the legacy app home, credential-profile homes), read once
   * per discovery, after `homeDir`. Each home's rollouts keep that home's
   * affinity and thread ids.
   */
  listConfiguredHomes?: () => Promise<readonly string[]>;
  maxHomes?: number;
  maxCandidates?: number;
  /** Total rollouts one discovery reads across every home (at most 512). */
  maxTotalCandidates?: number;
  maxBytes?: number;
  maxLineBytes?: number;
  maxEvents?: number;
  maxTraversalEntries?: number;
  maxDepth?: number;
  readYieldEveryLines?: number;
  /** Test seam for the bounded event-loop yield. */
  yieldFn?: () => Promise<void>;
}

/**
 * Read-only, bounded importer for CODEX_HOME/sessions JSONL rollouts, plain
 * or zstd-compressed (`codex-rollout-file.ts`).
 * Each rollout is discovered independently in this first slice: sidechain
 * lineage and control of the original Codex process are deliberately absent.
 */
export class CodexRolloutSessionSource implements AttachedSessionSource {
  readonly provider = 'codex';
  readonly kind = 'codex-rollout';
  readonly continuationBoundary = 'completed-turn';
  private readonly homeDir: string;
  private readonly listConfiguredHomes?: () => Promise<readonly string[]>;
  private readonly maxHomes: number;
  /**
   * The configured home paths the last discovery scanned, default first.
   * `resolveSourceHome` answers only for these, so an affinity resolves to a
   * home Station currently configures. Before the first discovery it is just
   * the default home.
   */
  private knownHomes: readonly string[];
  private homeRefresh?: Promise<void>;
  private readonly maxCandidates: number;
  private readonly maxTotalCandidates: number;
  private readonly maxBytes: number;
  private readonly maxLineBytes: number;
  private readonly maxEvents: number;
  private readonly maxTraversalEntries: number;
  private readonly maxDepth: number;
  private readonly readYieldEveryLines: number;
  private readonly yieldFn: () => Promise<void>;
  private readonly handles = new Map<string, SourceRegistration>();

  constructor(options: CodexRolloutSessionSourceOptions = {}) {
    this.homeDir =
      options.homeDir ??
      process.env.STATION_EXTERNAL_CODEX_SOURCE_ROOT ??
      process.env.CODEX_HOME ??
      join(homedir(), '.codex');
    // An explicit history root is the only folder read: it isolates
    // observation (tests, benchmarks) from every home Station configures.
    this.listConfiguredHomes =
      options.homeDir === undefined &&
      process.env.STATION_EXTERNAL_CODEX_SOURCE_ROOT !== undefined
        ? undefined
        : options.listConfiguredHomes;
    this.knownHomes = [this.homeDir];
    this.maxHomes = boundedInteger(
      'maxHomes',
      options.maxHomes ?? DEFAULT_MAX_HOMES,
      MAX_HOMES_CEILING,
    );
    this.maxCandidates = boundedInteger(
      'maxCandidates',
      options.maxCandidates ?? DEFAULT_MAX_CANDIDATES,
      MAX_CANDIDATES_CEILING,
    );
    this.maxTotalCandidates = boundedInteger(
      'maxTotalCandidates',
      options.maxTotalCandidates ?? MAX_TOTAL_CANDIDATES,
      MAX_TOTAL_CANDIDATES,
    );
    this.maxBytes = boundedInteger(
      'maxBytes',
      options.maxBytes ?? DEFAULT_MAX_BYTES,
      MAX_BYTES_CEILING,
    );
    if (this.maxBytes < 2) {
      throw new RangeError('maxBytes must leave room for a JSONL newline.');
    }
    this.maxLineBytes = boundedInteger(
      'maxLineBytes',
      options.maxLineBytes ??
        Math.min(DEFAULT_MAX_LINE_BYTES, this.maxBytes - 1),
      Math.min(MAX_LINE_BYTES_CEILING, this.maxBytes - 1),
    );
    this.maxEvents = boundedInteger(
      'maxEvents',
      options.maxEvents ?? DEFAULT_MAX_EVENTS,
      MAX_EVENTS_CEILING,
    );
    this.maxTraversalEntries = boundedInteger(
      'maxTraversalEntries',
      options.maxTraversalEntries ?? DEFAULT_MAX_TRAVERSAL_ENTRIES,
      MAX_TRAVERSAL_ENTRIES_CEILING,
    );
    this.maxDepth = boundedInteger(
      'maxDepth',
      options.maxDepth ?? DEFAULT_MAX_DEPTH,
      MAX_DEPTH_CEILING,
    );
    this.readYieldEveryLines = boundedInteger(
      'readYieldEveryLines',
      options.readYieldEveryLines ?? DEFAULT_READ_YIELD_EVERY_LINES,
      DEFAULT_READ_YIELD_EVERY_LINES,
    );
    this.yieldFn =
      options.yieldFn ??
      (() => new Promise<void>((resolve) => setImmediate(resolve)));
  }

  async discover(
    page?: AttachedSessionDiscoveryPage,
  ): Promise<AttachedSessionDiscoveryResult> {
    const { homes, homeLimitSeen } = await this.resolveHomes();
    if (homes.length === 0) return { outcome: 'missing_root', sessions: [] };

    // Each home keeps its own newest `maxCandidates`, so a busy profile home
    // cannot evict the default home's sessions. Homes are taken in order
    // (default first) up to one total ceiling that bounds a poll's reads.
    const candidates: Array<{
      path: string;
      modifiedAt: number;
      home: number;
    }> = [];
    let candidateLimitSeen = homeLimitSeen;
    let rejected = false;
    const offset = page?.offset ?? 0;
    const archiveEnd = offset + (page?.limit ?? 0);
    const perHomeLimit = page ? archiveEnd + 1 : this.maxCandidates;
    for (const [index, home] of homes.entries()) {
      // Full: the remaining homes are not walked, and may hold more.
      if (!page && candidates.length >= this.maxTotalCandidates) {
        candidateLimitSeen = true;
        break;
      }
      const scan = await this.scanHome(home.root, perHomeLimit);
      candidateLimitSeen ||= scan.limitSeen;
      rejected ||= scan.rejected;
      for (const candidate of scan.candidates.sort(compareCandidates)) {
        if (!page && candidates.length >= this.maxTotalCandidates) {
          candidateLimitSeen = true;
          break;
        }
        candidates.push({ ...candidate, home: index });
      }
    }

    let outcome: AttachedSessionSourceOutcome = candidateLimitSeen
      ? 'candidate_limit'
      : rejected
        ? 'rejected_candidate'
        : 'ok';
    // A native id found in two homes stays two threads, each bound to its own
    // home. Station never copies rollouts between homes, so a shared id is a
    // hand-made copy, and once both copies continue they have forked: picking
    // one would hide the other's turns, and a winner that changed between
    // polls would mint a new thread for the same conversation.
    const sessions: AttachedSessionDescriptor[] = [];
    const registrations: SourceRegistration[] = [];
    const sorted = candidates.sort(compareCandidates);
    for (const candidate of page ? sorted.slice(offset, archiveEnd) : sorted) {
      const home = homes[candidate.home]!;
      const result = await this.discoverFile(
        home.root,
        home.identity,
        candidate.path,
        home.affinity,
      );
      if (!result.registration) {
        outcome = mergeOutcome(outcome, result.outcome);
        continue;
      }
      registrations.push(result.registration);
      sessions.push({
        ...result.registration.descriptor,
        modifiedAtMs: candidate.modifiedAt,
      });
    }
    // Replaced at once: a read during this scan still finds its session.
    this.handles.clear();
    for (const registration of registrations)
      this.handles.set(registration.descriptor.sourceHandle, registration);
    return {
      outcome,
      sessions,
      ...(page && sorted.length > archiveEnd ? { nextOffset: archiveEnd } : {}),
    };
  }

  /**
   * The configured homes that exist, default first, each once by canonical
   * root. A home list that fails to load leaves only the default home: the
   * extra homes are best-effort, the default home is not.
   */
  private async resolveHomes(): Promise<{
    homes: Array<{
      root: string;
      identity: string;
      affinity: ProviderSessionSourceAffinity;
    }>;
    homeLimitSeen: boolean;
  }> {
    let configured: readonly string[] = [];
    if (this.listConfiguredHomes) {
      try {
        const listed = await this.listConfiguredHomes();
        configured = Array.isArray(listed) ? listed : [];
      } catch {
        configured = [];
      }
    }
    const requested = [
      this.homeDir,
      ...configured.filter(
        (home): home is string =>
          typeof home === 'string' && isAbsolute(home) && !home.includes('\0'),
      ),
    ];
    const homes: Array<{
      root: string;
      identity: string;
      affinity: ProviderSessionSourceAffinity;
    }> = [];
    const scanned: string[] = [];
    const seen = new Set<string>();
    let homeLimitSeen = false;
    for (const home of requested) {
      const sourceHome = deriveConfigHomeAffinity(SOURCE_HOME_NAMESPACE, home);
      if (!sourceHome || seen.has(sourceHome.affinity.ref)) continue;
      const root = this.canonicalSessionsRoot(sourceHome.canonicalRoot);
      if (!root) continue;
      if (homes.length >= this.maxHomes) {
        homeLimitSeen = true;
        break;
      }
      seen.add(sourceHome.affinity.ref);
      scanned.push(home);
      homes.push({
        root,
        identity: filesystemIdentity(root),
        affinity: sourceHome.affinity,
      });
    }
    this.knownHomes = scanned.includes(this.homeDir)
      ? scanned
      : [this.homeDir, ...scanned];
    return { homes, homeLimitSeen };
  }

  /** Bounded, symlink-refusing walk of one home's `sessions` tree. */
  private async scanHome(
    root: string,
    limit: number,
  ): Promise<{
    candidates: Array<{ path: string; modifiedAt: number }>;
    limitSeen: boolean;
    rejected: boolean;
  }> {
    const candidates: Array<{ path: string; modifiedAt: number }> = [];
    let visitedEntries = 0;
    let candidateLimitSeen = false;
    let traversalExhausted = false;
    let rejected = false;
    const visit = async (directory: string, depth: number): Promise<void> => {
      if (traversalExhausted) return;
      if (depth > this.maxDepth) {
        candidateLimitSeen = true;
        return;
      }
      let directoryHandle: import('node:fs').Dir;
      try {
        directoryHandle = opendirSync(directory);
      } catch {
        rejected = true;
        return;
      }
      try {
        let entry = directoryHandle.readSync();
        while (entry) {
          visitedEntries += 1;
          if (visitedEntries > this.maxTraversalEntries) {
            traversalExhausted = true;
            return;
          }
          if (visitedEntries % 128 === 0) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          const candidate = join(directory, entry.name);
          let stat: import('node:fs').Stats;
          try {
            stat = lstatSync(candidate);
          } catch {
            rejected = true;
            entry = directoryHandle.readSync();
            continue;
          }
          if (stat.isSymbolicLink()) {
            rejected = true;
          } else if (stat.isDirectory()) {
            const canonical = canonicalInside(root, candidate);
            if (canonical) await visit(canonical, depth + 1);
            else rejected = true;
          } else if (stat.isFile() && isCodexRolloutName(entry.name)) {
            const canonical = canonicalRegularFile(root, candidate);
            if (canonical) {
              candidates.push({ path: canonical, modifiedAt: stat.mtimeMs });
            } else {
              rejected = true;
            }
          }
          entry = directoryHandle.readSync();
        }
      } finally {
        directoryHandle.closeSync();
      }
    };
    await visit(root, 0);
    // #6854: while Codex compresses a rollout both forms exist. They are one
    // session, and the plain one is the one still written to.
    const plain = new Set(candidates.map(({ path }) => path));
    const rollouts = candidates.filter(
      ({ path }) =>
        !isCompressedCodexRollout(path) ||
        !plain.has(plainCodexRolloutName(path)),
    );
    return {
      candidates: rollouts.sort(compareCandidates).slice(0, limit),
      limitSeen:
        candidateLimitSeen || traversalExhausted || rollouts.length > limit,
      rejected,
    };
  }

  async read(
    session: AttachedSessionDescriptor,
    previousCursor: AttachedSessionCursor = 0,
  ): Promise<AttachedSessionReadResult> {
    const registration = this.handles.get(session.sourceHandle);
    if (!registration || !sameDescriptor(registration.descriptor, session)) {
      return { outcome: 'unknown_source', events: [], cursor: 0 };
    }
    const affinity = session.affinity;
    const sourceHome = this.resolveSourceHome(affinity);
    if (!sourceHome || !affinity) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    const root = this.canonicalSessionsRoot(sourceHome);
    const canonical = root
      ? canonicalRegularFile(root, registration.path)
      : null;
    if (!canonical || canonical !== registration.path) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    // The header that proves whose file this is and the window read from it
    // must be one revision, checked once both are read: a rewrite in place
    // keeps the inode.
    const compressed = isCompressedCodexRollout(canonical);
    let revision: string;
    let current: SourceRegistration | undefined;
    try {
      revision = fileRevision(canonical);
      current = this.registerFile(
        root!,
        filesystemIdentity(root!),
        canonical,
        affinity,
        compressed
          ? await readStoredLeadingLine(canonical, MAX_ROLLOUT_HEADER_BYTES)
          : readLeadingLine(canonical, MAX_ROLLOUT_HEADER_BYTES),
      ).registration;
    } catch {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    if (
      !current ||
      !sameDescriptor(registration.descriptor, current.descriptor)
    ) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    const cursor = decodeCursor(previousCursor);
    if (!cursor) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    let fileSize: number;
    let content: Buffer;
    try {
      const decoded = compressed
        ? await readCompressedWindow(canonical, cursor.offset, this.maxBytes)
        : undefined;
      fileSize = decoded?.size ?? lstatSync(canonical).size;
      if (cursor.offset > fileSize) {
        return {
          outcome: 'rejected_candidate',
          events: [],
          cursor: previousCursor,
        };
      }
      content =
        decoded?.content ??
        readWindow(
          canonical,
          cursor.offset,
          Math.min(this.maxBytes, fileSize - cursor.offset),
        );
      // Another process can write between any two of these reads. A file that
      // only grew is refused here too, and read whole on the next poll.
      if (
        fileRevision(canonical) !== revision ||
        filesystemIdentity(canonical) !== registration.fileIdentity
      ) {
        return {
          outcome: 'rejected_candidate',
          events: [],
          cursor: previousCursor,
        };
      }
    } catch {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }

    const byteLimited = cursor.offset + content.length < fileSize;
    let outcome: AttachedSessionSourceOutcome = byteLimited
      ? 'byte_limit'
      : 'ok';
    let localOffset = 0;
    let state = cloneState(cursor.state);
    const events: CanonicalRuntimeEvent[] = [];
    let linesScanned = 0;

    if (state.codex.skipOversizedLine) {
      const newline = content.indexOf(0x0a);
      if (newline < 0) {
        return {
          outcome: 'line_limit',
          events,
          ...(cursor.offset + content.length < fileSize
            ? { hasMore: true as const }
            : {}),
          cursor: encodeCursor(cursor.offset + content.length, state),
        };
      }
      localOffset = newline + 1;
      delete state.codex.skipOversizedLine;
      outcome = mergeOutcome(outcome, 'line_limit');
    }

    while (localOffset < content.length && events.length < this.maxEvents) {
      linesScanned += 1;
      if (linesScanned % this.readYieldEveryLines === 0) {
        await this.yieldFn();
      }
      const lineStart = localOffset;
      const newline = content.indexOf(0x0a, lineStart);
      if (newline < 0) {
        const fragmentLength = content.length - lineStart;
        if (fragmentLength > this.maxLineBytes) {
          state.codex.skipOversizedLine = true;
          outcome = mergeOutcome(outcome, 'line_limit');
          localOffset = content.length;
        } else {
          outcome = mergeOutcome(outcome, 'incomplete_tail');
        }
        break;
      }

      const lineLength = newline - lineStart;
      if (lineLength > this.maxLineBytes) {
        outcome = mergeOutcome(outcome, 'line_limit');
        localOffset = newline + 1;
        continue;
      }
      const line = content.subarray(lineStart, newline).toString('utf8').trim();
      if (!line) {
        localOffset = newline + 1;
        continue;
      }
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        outcome = mergeOutcome(outcome, 'malformed_record');
        localOffset = newline + 1;
        continue;
      }

      const absoluteLineStart = cursor.offset + lineStart;
      const beforeRecord = cloneState(state);
      const mapped = mapCodexRecord(
        record,
        session,
        registration.relativePath,
        absoluteLineStart,
        beforeRecord,
      );
      const alreadyEmitted =
        cursor.offset === absoluteLineStart ? cursor.eventIndex : 0;
      if (alreadyEmitted > mapped.events.length) {
        return {
          outcome: 'rejected_candidate',
          events: [],
          cursor: previousCursor,
        };
      }
      const remaining = mapped.events.slice(alreadyEmitted);
      const capacity = this.maxEvents - events.length;
      if (remaining.length > capacity) {
        events.push(...remaining.slice(0, capacity));
        return {
          outcome,
          events,
          hasMore: true,
          cursor: encodeCursor(
            absoluteLineStart,
            beforeRecord,
            alreadyEmitted + capacity,
          ),
        };
      }
      events.push(...remaining);
      state = mapped.state;
      localOffset = newline + 1;
    }

    return {
      outcome,
      events,
      ...(cursor.offset + content.length < fileSize ||
      (events.length === this.maxEvents && localOffset < content.length)
        ? { hasMore: true as const }
        : {}),
      cursor: encodeCursor(cursor.offset + localOffset, state),
    };
  }

  /**
   * The canonical home an affinity names, among the homes Station currently
   * configures (the default home and the ones the last discovery listed), or
   * `null`. Continuation runs Codex under this home, so a session discovered
   * in a credential-profile home resumes there rather than in the default one.
   */
  resolveSourceHome(
    affinity: ProviderSessionSourceAffinity | undefined,
  ): string | null {
    if (!isCodexHomeAffinity(affinity)) return null;
    for (const home of this.knownHomes) {
      const resolved = resolveConfigHomeAffinity(
        SOURCE_HOME_NAMESPACE,
        home,
        affinity,
      );
      if (resolved) return resolved;
    }
    return null;
  }

  /**
   * {@link resolveSourceHome}, re-reading the configured home list once on a
   * miss (no rollout scan), so a continuation right after a restart does not
   * wait for the follower's first discovery. A home that is no longer
   * configured still answers `null`.
   */
  async resolveSourceHomeWithRefresh(
    affinity: ProviderSessionSourceAffinity | undefined,
  ): Promise<string | null> {
    if (!isCodexHomeAffinity(affinity)) return null;
    const known = this.resolveSourceHome(affinity);
    if (known) return known;
    // Concurrent misses share one read of the configured home list. Known
    // gap (accepted): a caller that joins a read already in flight can
    // answer null for a home configured after that read began; the next
    // miss or discovery reads the list again.
    this.homeRefresh ??= this.resolveHomes()
      .then(() => undefined)
      .finally(() => {
        this.homeRefresh = undefined;
      });
    await this.homeRefresh;
    return this.resolveSourceHome(affinity);
  }

  private canonicalSessionsRoot(configRoot: string): string | null {
    const sessionsDir = join(configRoot, 'sessions');
    try {
      if (!existsSync(sessionsDir)) return null;
      const stat = lstatSync(sessionsDir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
      const canonical = realpathSync(sessionsDir);
      return canonical.startsWith(`${configRoot}${sep}`) ? canonical : null;
    } catch {
      return null;
    }
  }

  private async discoverFile(
    root: string,
    sourceIdentity: string,
    file: string,
    affinity: ProviderSessionSourceAffinity,
  ): Promise<{
    outcome: AttachedSessionSourceOutcome;
    registration?: SourceRegistration;
  }> {
    try {
      return this.registerFile(
        root,
        sourceIdentity,
        file,
        affinity,
        await readStoredLeadingLine(file, MAX_ROLLOUT_HEADER_BYTES),
      );
    } catch {
      return { outcome: 'malformed_record' };
    }
  }

  /** What `file` is registered as, from its leading line `first`. */
  private registerFile(
    root: string,
    sourceIdentity: string,
    file: string,
    affinity: ProviderSessionSourceAffinity,
    first: string | null | undefined,
  ): {
    outcome: AttachedSessionSourceOutcome;
    registration?: SourceRegistration;
  } {
    try {
      if (first === null) return { outcome: 'line_limit' };
      if (!first) return { outcome: 'malformed_record' };
      const record = JSON.parse(first);
      if (!isRecord(record) || record.type !== 'session_meta') {
        return { outcome: 'malformed_record' };
      }
      const payload = asRecord(record.payload);
      const sessionId = boundedText(payload?.id);
      const cwd = boundedPathText(payload?.cwd);
      if (!sessionId || !cwd) return { outcome: 'malformed_record' };
      // The plain name for both forms: event ids are derived from it, so a
      // session re-read after compression repeats its events' ids.
      const relativePath = plainCodexRolloutName(relative(root, file));
      if (!relativePath || relativePath.startsWith(`..${sep}`)) {
        return { outcome: 'rejected_candidate' };
      }
      const fileIdentity = filesystemIdentity(file);
      const threadId = `external:codex:${digest([sourceIdentity, sessionId])}`;
      const descriptor: AttachedSessionDescriptor = {
        provider: this.provider,
        sessionId,
        threadId,
        cwd,
        createdAt: timestamp(record.timestamp ?? payload?.timestamp),
        sourceHandle: digest([
          this.kind,
          sourceIdentity,
          fileIdentity,
          relativePath,
          sessionId,
        ]),
        affinity,
      };
      return {
        outcome: 'ok',
        registration: { path: file, relativePath, fileIdentity, descriptor },
      };
    } catch {
      return { outcome: 'malformed_record' };
    }
  }
}

function mapCodexRecord(
  raw: unknown,
  session: AttachedSessionDescriptor,
  relativePath: string,
  lineOffset: number,
  previous: ParserState,
): MappedRecord {
  const state = cloneState(previous);
  if (!isRecord(raw)) return { events: [], state };
  const envelopeType = text(raw.type);
  const payload = asRecord(raw.payload) ?? {};
  const payloadType = text(payload?.type);
  const createdAt = timestamp(raw.timestamp);
  const base = {
    provider: 'codex' as const,
    threadId: session.threadId,
    createdAt,
  };
  const id = (index: number, kind: string): string =>
    eventId(session, relativePath, lineOffset, index, kind);

  if (envelopeType === 'event_msg' && payloadType === 'task_started') {
    const turnId = providerTurnId(payload);
    if (!turnId) return { events: [], state };
    const events = flushPendingTurn(state, session, relativePath);
    state.turnId = turnId;
    delete state.codex.activityObserved;
    delete state.codex.assistantTextObserved;
    state.codex.pendingTurn = { turnId, createdAt, lineOffset };
    return { events, state };
  }

  if (envelopeType === 'event_msg' && payloadType === 'user_message') {
    const prompt = text(payload?.message);
    const pending = state.codex.pendingTurn;
    if (!prompt || !state.turnId) {
      return { events: [], state };
    }
    const bounded = boundedPrompt(prompt, {
      maxBytes: MAX_PROMPT_BYTES,
      source: 'codex-rollout',
    });
    if (pending && pending.turnId === state.turnId) {
      delete state.codex.pendingTurn;
      return {
        events: [
          turnStartedEvent(
            pending,
            session,
            relativePath,
            bounded.value,
            bounded.metadata,
          ),
        ],
        state,
      };
    }
    if (state.codex.activityObserved) {
      return {
        events: [
          {
            ...base,
            eventId: id(0, 'turn-steer'),
            method: 'turn.started',
            turnId: state.turnId,
            inputKind: 'steer',
            prompt: bounded.value,
            metadata: {
              source: 'codex-rollout',
              inputPhase: 'after-activity',
              ...bounded.metadata,
            },
          },
        ],
        state,
      };
    }
    return {
      events: [
        {
          ...base,
          eventId: id(0, 'additional-input-phase-unknown'),
          method: 'runtime.warning',
          turnId: state.turnId,
          severity: 'warning',
          code: 'external_input_phase_unknown',
          message:
            'Codex rollout preserved additional user input without enough evidence to classify it as initial input or a steer.',
          details: {
            inputText: bounded.value,
            source: 'codex-rollout',
            ...bounded.metadata,
          },
        },
      ],
      state,
    };
  }

  if (
    envelopeType === 'event_msg' &&
    (payloadType === 'task_complete' || payloadType === 'turn_complete')
  ) {
    const turnId = providerTurnId(payload);
    if (!turnId) return { events: [], state };
    const events = flushPendingTurn(state, session, relativePath, turnId);
    const error = asRecord(payload?.error);
    const errorMessage = diagnosticText(error?.message);
    if (errorMessage) {
      events.push({
        ...base,
        eventId: id(events.length, 'turn-error'),
        method: 'runtime.error',
        ...providerFailure('provider_error'),
        turnId,
        severity: 'error',
        message: errorMessage,
      } satisfies ProviderRuntimeErrorEvent);
    }
    events.push({
      ...base,
      eventId: id(events.length, 'turn-completed'),
      method: 'turn.completed',
      turnId,
      finishReason: errorMessage ? 'other' : 'stop',
    });
    if (state.turnId === turnId) {
      delete state.turnId;
      delete state.codex.activityObserved;
    }
    return { events, state };
  }

  if (envelopeType === 'event_msg' && payloadType === 'turn_aborted') {
    const turnId = providerTurnId(payload) ?? state.turnId;
    if (!turnId) return { events: [], state };
    const events = flushPendingTurn(state, session, relativePath, turnId);
    events.push({
      ...base,
      eventId: id(events.length, 'turn-aborted'),
      method: 'turn.aborted',
      turnId,
      reason:
        diagnosticText(payload?.reason) ?? 'unknown provider abort reason',
    });
    if (state.turnId === turnId) {
      delete state.turnId;
      delete state.codex.activityObserved;
    }
    return { events, state };
  }

  if (envelopeType === 'event_msg' && payloadType === 'token_count') {
    const total = asRecord(asRecord(payload?.info)?.total_token_usage);
    if (!total) return { events: [], state };
    const events = flushPendingTurn(state, session, relativePath);
    const usage = tokenUsageEvent(
      total,
      payload,
      base,
      id(events.length, 'usage'),
      state,
    );
    if (usage) events.push(usage);
    return { events, state };
  }

  if (
    (envelopeType === 'event_msg' && payloadType === 'context_compacted') ||
    envelopeType === 'compacted'
  ) {
    const events = flushPendingTurn(state, session, relativePath);
    events.push({
      ...base,
      eventId: id(events.length, 'context-compacted'),
      method: 'extension.notification',
      namespace: 'codex-rollout',
      type: 'context-compacted',
      payload: {
        source:
          envelopeType === 'compacted'
            ? 'transcript-inference'
            : 'provider-event',
      },
    });
    return {
      events,
      state,
    };
  }

  if (envelopeType !== 'response_item' || !payloadType) {
    return { events: [], state };
  }

  if (payloadType === 'message') {
    if (payload?.role !== 'assistant') return { events: [], state };
    const events = flushPendingTurn(state, session, relativePath);
    const eventCountBeforeContent = events.length;
    const content = Array.isArray(payload.content) ? payload.content : [];
    const turnId = state.turnId;
    if (!turnId) return { events, state };
    // One message's output_text blocks join verbatim; only a new message
    // after text earlier in the turn opens a paragraph.
    let opensParagraph = state.codex.assistantTextObserved === true;
    for (const [contentIndex, block] of content.entries()) {
      const part = asRecord(block);
      if (part?.type !== 'output_text') continue;
      const rawText = text(part.text);
      if (!rawText) continue;
      const outputText =
        opensParagraph && !rawText.startsWith(PARAGRAPH_BREAK)
          ? `${PARAGRAPH_BREAK}${rawText}`
          : rawText;
      opensParagraph = false;
      state.codex.assistantTextObserved = true;
      const itemId =
        boundedText(payload.id) ??
        `codex-rollout-item:${digest([
          session.sessionId,
          relativePath,
          lineOffset,
          contentIndex,
        ])}`;
      for (const [chunkIndex, delta] of utf8Chunks(
        outputText,
        MAX_TEXT_CHUNK_BYTES,
      ).entries()) {
        events.push({
          ...base,
          eventId: id(events.length, `assistant-${contentIndex}-${chunkIndex}`),
          method: 'content.text-delta',
          turnId,
          itemId,
          delta,
        });
      }
    }
    if (events.length > eventCountBeforeContent) {
      state.codex.activityObserved = true;
    }
    return { events, state };
  }

  if (payloadType === 'reasoning') {
    const events = flushPendingTurn(state, session, relativePath);
    const eventCountBeforeContent = events.length;
    const turnId = state.turnId;
    if (!turnId) return { events, state };
    const summary = Array.isArray(payload.summary) ? payload.summary : [];
    for (const [summaryIndex, block] of summary.entries()) {
      const part = asRecord(block);
      if (part?.type !== 'summary_text') continue;
      const summaryText = text(part.text);
      if (!summaryText) continue;
      const itemId =
        boundedText(payload.id) ??
        `codex-rollout-reasoning:${digest([
          session.sessionId,
          relativePath,
          lineOffset,
        ])}`;
      for (const [chunkIndex, delta] of utf8Chunks(
        summaryText,
        MAX_TEXT_CHUNK_BYTES,
      ).entries()) {
        events.push({
          ...base,
          eventId: id(
            events.length,
            `reasoning-summary-${summaryIndex}-${chunkIndex}`,
          ),
          method: 'content.reasoning-delta',
          turnId,
          itemId,
          delta,
        });
      }
    }
    if (events.length > eventCountBeforeContent) {
      state.codex.activityObserved = true;
    }
    return { events, state };
  }

  if (payloadType === 'function_call' || payloadType === 'custom_tool_call') {
    const callId = boundedText(payload.call_id);
    const toolName = boundedText(payload.name);
    const turnId = state.turnId;
    if (!callId || !toolName || !turnId) return { events: [], state };
    const events = flushPendingTurn(state, session, relativePath);
    const rawArguments =
      payloadType === 'function_call' ? payload.arguments : payload.input;
    const projectedArguments = projectBoundedToolOutput(
      decodeJsonString(rawArguments),
    );
    state.codex.activityObserved = true;
    events.push({
      ...base,
      eventId: id(events.length, 'tool-started'),
      method: 'tool.started',
      turnId,
      itemId: callId,
      toolCallId: callId,
      toolName,
      arguments: projectedArguments.value,
    });
    if (projectedArguments.receipt) {
      events.push({
        ...base,
        eventId: id(events.length, 'tool-arguments-bounded'),
        method: 'runtime.warning',
        turnId,
        severity: 'warning',
        code: 'external_tool_arguments_bounded',
        message: 'Codex tool arguments exceeded the retained activity limit.',
        details: { toolCallId: callId, receipt: projectedArguments.receipt },
      });
    }
    const evicted = rememberOpenTool(state.codex, {
      callId,
      toolName,
      turnId,
    });
    if (evicted.length > 0) {
      events.push({
        ...base,
        eventId: id(events.length, 'tool-state-limit'),
        method: 'runtime.warning',
        turnId,
        severity: 'warning',
        code: 'external_tool_state_limit',
        message:
          'Codex rollout exceeded the bounded open-tool tracking limit; a later result may lack call attribution.',
        details: { omittedOpenToolCount: evicted.length },
      });
    }
    return { events, state };
  }

  if (
    payloadType === 'function_call_output' ||
    payloadType === 'custom_tool_call_output'
  ) {
    const callId = boundedText(payload.call_id);
    if (!callId) return { events: [], state };
    const open = state.codex.openTools?.find((tool) => tool.callId === callId);
    const outputName = boundedText(payload.name);
    const toolName = open?.toolName ?? outputName;
    const turnId = open?.turnId ?? state.turnId;
    if (!toolName || !turnId) return { events: [], state };
    const sanitized = sanitizeEncryptedOutput(decodeJsonString(payload.output));
    if (turnId === state.turnId) state.codex.activityObserved = true;
    const preview = projectBoundedToolOutput(sanitized.value);
    return {
      events: [
        {
          ...base,
          eventId: id(0, 'tool-output-observed'),
          method: 'tool.progress',
          turnId,
          itemId: callId,
          toolCallId: callId,
          message: boundedOutputMessage(preview.value),
          ...(preview.receipt ? { outputReceipt: preview.receipt } : {}),
        },
        {
          ...base,
          eventId: id(1, 'tool-result-status-unknown'),
          method: 'runtime.warning',
          turnId,
          severity: 'warning',
          code: 'external_tool_result_status_unknown',
          message: sanitized.redacted
            ? 'Codex rollout preserved tool output without a verdict; encrypted content was omitted.'
            : 'Codex rollout preserved tool output without a success or failure verdict.',
          details: {
            toolCallId: callId,
            toolName,
            ...(sanitized.redacted ? { encryptedContentOmitted: true } : {}),
          },
        },
      ],
      state,
    };
  }

  return { events: [], state };
}

function tokenUsageEvent(
  total: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: { provider: 'codex'; threadId: string; createdAt: string },
  eventIdValue: string,
  state: ParserState,
): CanonicalRuntimeEvent | null {
  const promptTokens = tokenFigure(total.input_tokens);
  const completionTokens = tokenFigure(total.output_tokens);
  const totalTokens = tokenFigure(total.total_tokens);
  const cacheReadTokens = tokenFigure(total.cached_input_tokens);
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    cacheReadTokens === undefined
  ) {
    return null;
  }
  const modelContextWindow = tokenFigure(
    asRecord(payload.info)?.model_context_window,
  );
  const turnId = providerTurnId(payload) ?? state.turnId;
  return {
    ...base,
    eventId: eventIdValue,
    method: 'token-usage.updated',
    ...(turnId ? { turnId } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(modelContextWindow !== undefined
      ? { contextWindowTokens: modelContextWindow }
      : {}),
  };
}

function flushPendingTurn(
  state: ParserState,
  session: AttachedSessionDescriptor,
  relativePath: string,
  expectedTurnId?: string,
): CanonicalRuntimeEvent[] {
  const pending = state.codex.pendingTurn;
  if (!pending || (expectedTurnId && pending.turnId !== expectedTurnId)) {
    return [];
  }
  delete state.codex.pendingTurn;
  return [turnStartedEvent(pending, session, relativePath)];
}

function turnStartedEvent(
  pending: NonNullable<CodexCursorState['pendingTurn']>,
  session: AttachedSessionDescriptor,
  relativePath: string,
  prompt?: string,
  metadata?: Record<string, unknown>,
): CanonicalRuntimeEvent {
  return {
    provider: 'codex',
    threadId: session.threadId,
    createdAt: pending.createdAt,
    eventId: eventId(
      session,
      relativePath,
      pending.lineOffset,
      0,
      'turn-started',
    ),
    method: 'turn.started',
    turnId: pending.turnId,
    ...(prompt ? { prompt } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

function decodeCursor(previous: AttachedSessionCursor): {
  offset: number;
  eventIndex: number;
  state: ParserState;
} | null {
  if (typeof previous === 'number') {
    return previous === 0
      ? { offset: previous, eventIndex: 0, state: emptyState() }
      : null;
  }
  if (!isOffset(previous.offset)) return null;
  if (
    previous.sourceState === undefined &&
    (previous.offset > 0 ||
      previous.eventIndex !== undefined ||
      previous.turnId)
  ) {
    return null;
  }
  const eventIndex = previous.eventIndex ?? 0;
  if (!isOffset(eventIndex)) return null;
  const sourceState = decodeCodexSourceState(previous.sourceState);
  if (!sourceState || (previous.turnId && !boundedText(previous.turnId))) {
    return null;
  }
  return {
    offset: previous.offset,
    eventIndex,
    state: {
      ...(previous.turnId ? { turnId: previous.turnId } : {}),
      codex: sourceState,
    },
  };
}

function encodeCursor(
  offset: number,
  state: ParserState,
  eventIndex?: number,
): AttachedSessionCursor {
  return {
    offset,
    sourceState: structuredClone(state.codex),
    ...(eventIndex ? { eventIndex } : {}),
    ...(state.turnId ? { turnId: state.turnId } : {}),
  };
}

function emptyState(): ParserState {
  return { codex: { version: 1 } };
}

function decodeCodexSourceState(
  raw: Record<string, unknown> | undefined,
): CodexCursorState | null {
  if (raw === undefined) return { version: 1 };
  if (!isPlainRecord(raw)) return null;
  if (
    !hasOnlyKeys(raw, [
      'version',
      'activityObserved',
      'assistantTextObserved',
      'pendingTurn',
      'openTools',
      'skipOversizedLine',
    ])
  ) {
    return null;
  }
  if (raw.version !== 1) return null;
  if (raw.activityObserved !== undefined && raw.activityObserved !== true) {
    return null;
  }
  if (raw.skipOversizedLine !== undefined && raw.skipOversizedLine !== true) {
    return null;
  }
  if (
    raw.assistantTextObserved !== undefined &&
    raw.assistantTextObserved !== true
  ) {
    return null;
  }
  let pendingTurn: CodexCursorState['pendingTurn'];
  if (raw.pendingTurn !== undefined) {
    const pending = asRecord(raw.pendingTurn);
    if (
      !pending ||
      !hasOnlyKeys(pending, ['turnId', 'createdAt', 'lineOffset']) ||
      !boundedText(pending.turnId) ||
      !isTimestamp(pending.createdAt) ||
      !isOffset(pending.lineOffset)
    ) {
      return null;
    }
    pendingTurn = {
      turnId: pending.turnId as string,
      createdAt: new Date(pending.createdAt as string).toISOString(),
      lineOffset: pending.lineOffset as number,
    };
  }
  let openTools: CodexCursorState['openTools'];
  if (raw.openTools !== undefined) {
    if (
      !Array.isArray(raw.openTools) ||
      raw.openTools.length > MAX_OPEN_TOOLS
    ) {
      return null;
    }
    if (
      Buffer.byteLength(JSON.stringify(raw.openTools)) >
      MAX_OPEN_TOOL_STATE_BYTES
    ) {
      return null;
    }
    const seen = new Set<string>();
    openTools = [];
    for (const value of raw.openTools) {
      const tool = asRecord(value);
      const callId = boundedText(tool?.callId);
      const toolName = boundedText(tool?.toolName);
      const turnId = boundedText(tool?.turnId);
      if (
        !tool ||
        !hasOnlyKeys(tool, ['callId', 'toolName', 'turnId']) ||
        !callId ||
        !toolName ||
        !turnId ||
        seen.has(callId)
      ) {
        return null;
      }
      seen.add(callId);
      openTools.push({ callId, toolName, turnId });
    }
  }
  return {
    version: 1,
    ...(raw.activityObserved === true ? { activityObserved: true } : {}),
    ...(raw.assistantTextObserved === true
      ? { assistantTextObserved: true }
      : {}),
    ...(pendingTurn ? { pendingTurn } : {}),
    ...(openTools?.length ? { openTools } : {}),
    ...(raw.skipOversizedLine === true ? { skipOversizedLine: true } : {}),
  };
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 64 &&
    Number.isFinite(Date.parse(value))
  );
}

function cloneState(state: ParserState): ParserState {
  return {
    ...(state.turnId ? { turnId: state.turnId } : {}),
    codex: structuredClone(state.codex),
  };
}

function rememberOpenTool(
  state: CodexCursorState,
  tool: { callId: string; toolName: string; turnId: string },
): Array<{ callId: string; toolName: string; turnId: string }> {
  const retained = (state.openTools ?? []).filter(
    (candidate) => candidate.callId !== tool.callId,
  );
  retained.push(tool);
  const evicted: Array<{
    callId: string;
    toolName: string;
    turnId: string;
  }> = [];
  while (
    retained.length > MAX_OPEN_TOOLS ||
    Buffer.byteLength(JSON.stringify(retained)) > MAX_OPEN_TOOL_STATE_BYTES
  ) {
    const omitted = retained.shift();
    if (omitted) evicted.push(omitted);
  }
  state.openTools = retained;
  return evicted;
}

function sanitizeEncryptedOutput(value: unknown): {
  value: unknown;
  redacted: boolean;
} {
  let redacted = false;
  const visit = (candidate: unknown, depth: number): unknown => {
    if (depth > 8 || candidate === null || typeof candidate !== 'object') {
      return candidate;
    }
    if (Array.isArray(candidate)) {
      return candidate.map((item) => visit(item, depth + 1));
    }
    const record = candidate as Record<string, unknown>;
    if (record.type === 'encrypted_content') {
      redacted = true;
      return { type: 'encrypted_content', omitted: true };
    }
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(record)) {
      if (key === 'encrypted_content') {
        redacted = true;
        continue;
      }
      result[key] = visit(child, depth + 1);
    }
    return result;
  };
  return { value: visit(value, 0), redacted };
}

function boundedOutputMessage(output: unknown): string {
  return typeof output === 'string'
    ? output
    : (safeStringify(output) ?? '[output]');
}

function diagnosticText(value: unknown): string | undefined {
  const valueText = text(value);
  return valueText
    ? truncateJsonString(valueText, MAX_DIAGNOSTIC_TEXT_BYTES).value
    : undefined;
}

function decodeJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function safeStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function providerTurnId(
  payload: Record<string, unknown> | undefined,
): string | undefined {
  return boundedText(payload?.turn_id) ?? boundedText(payload?.turnId);
}

function eventId(
  session: AttachedSessionDescriptor,
  relativePath: string,
  lineOffset: number,
  eventIndex: number,
  kind: string,
): string {
  return `attached:codex:${digest([
    session.threadId,
    session.sessionId,
    relativePath,
    lineOffset,
    eventIndex,
    kind,
  ])}`;
}

function sameDescriptor(
  expected: AttachedSessionDescriptor,
  actual: AttachedSessionDescriptor,
): boolean {
  return (
    actual.provider === expected.provider &&
    actual.sessionId === expected.sessionId &&
    actual.threadId === expected.threadId &&
    actual.cwd === expected.cwd &&
    actual.createdAt === expected.createdAt &&
    actual.sourceHandle === expected.sourceHandle &&
    actual.affinity?.kind === expected.affinity?.kind &&
    actual.affinity?.ref === expected.affinity?.ref
  );
}

function canonicalInside(root: string, candidate: string): string | null {
  try {
    const canonical = realpathSync(candidate);
    return canonical.startsWith(`${root}${sep}`) ? canonical : null;
  } catch {
    return null;
  }
}

function canonicalRegularFile(root: string, candidate: string): string | null {
  try {
    const stat = lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return canonicalInside(root, candidate);
  } catch {
    return null;
  }
}

function fileRevision(path: string): string {
  return transcriptRevision(lstatSync(path));
}

function filesystemIdentity(path: string): string {
  const stat = lstatSync(path);
  return `${stat.dev}:${stat.ino}`;
}

function compareCandidates(
  left: { path: string; modifiedAt: number },
  right: { path: string; modifiedAt: number },
): number {
  return (
    right.modifiedAt - left.modifiedAt || left.path.localeCompare(right.path)
  );
}

/** A well-formed Codex config-home affinity: exact keys, digest reference. */
function isCodexHomeAffinity(
  affinity: ProviderSessionSourceAffinity | undefined,
): affinity is ProviderSessionSourceAffinity {
  return (
    isSessionSourceAffinity(affinity) &&
    affinity.kind === SOURCE_HOME_NAMESPACE &&
    /^[a-f0-9]{64}$/u.test(affinity.ref)
  );
}

function mergeOutcome(
  current: AttachedSessionSourceOutcome,
  next: AttachedSessionSourceOutcome,
): AttachedSessionSourceOutcome {
  const priority: Record<AttachedSessionSourceOutcome, number> = {
    ok: 0,
    incomplete_tail: 1,
    byte_limit: 2,
    line_limit: 3,
    candidate_limit: 4,
    malformed_record: 5,
    rejected_candidate: 6,
    missing_root: 7,
    unknown_source: 8,
  };
  return priority[next] > priority[current] ? next : current;
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64) return EPOCH;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : EPOCH;
}

function tokenFigure(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function boundedText(value: unknown): string | undefined {
  const valueText = text(value);
  return valueText && Buffer.byteLength(valueText) <= MAX_CURSOR_TEXT_BYTES
    ? valueText
    : undefined;
}

function boundedPathText(value: unknown): string | undefined {
  const valueText = text(value);
  return valueText && Buffer.byteLength(valueText) <= 4096
    ? valueText
    : undefined;
}

function isOffset(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
