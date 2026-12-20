import { TRANSCRIPT_LINE_SKIPPED_CODE } from '@kontourai/station-contracts/provider-failure';

export { TRANSCRIPT_LINE_SKIPPED_CODE } from '@kontourai/station-contracts/provider-failure';

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, opendirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import type { ProviderSessionSourceAffinity } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { PROVIDER_TURN_TRIGGER } from '@kontourai/station-contracts/runtime-events';
import {
  CLAUDE_TRANSCRIPT_NAMESPACE,
  claudeTaskNotification,
} from '@kontourai/station-shared/extension-transcript-markers';
import { isRecord } from '../../utils/is-record.js';
import { createLogger } from '../../utils/logger.js';
import {
  claudeToolResultOutputReceipt,
  summarizeClaudeToolResult,
} from '../adapters/claude-adapter-events.js';
import {
  boundedPrompt,
  projectBoundedToolOutput,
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
  AttachedSessionUsageAccumulator,
} from './attached-session-source.js';

import {
  deriveConfigHomeAffinity,
  readWindow,
  resolveConfigHomeAffinity,
  scanLeadingLines,
} from './transcript-file-io.js';

const DEFAULT_MAX_CANDIDATES = 128;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_LINE_BYTES = 128 * 1024;
const DEFAULT_MAX_EVENTS = 512;
/**
 * Claude Code 2.1.x opens a transcript with metadata records (`ai-title`,
 * `custom-title`, `session-owner`, `queue-operation`) that carry a sessionId
 * but no cwd; the first record with both has been seen as late as the sixth.
 * Discovery reads at most this many leading records, and at most
 * `DEFAULT_MAX_LEADING_BYTES` of the file, before refusing it.
 */
const DEFAULT_MAX_LEADING_RECORDS = 16;
// A pasted image makes the first user record megabytes long (1.6 MB seen), and
// the identity then appears on the attachment record after it.
const DEFAULT_MAX_LEADING_BYTES = 4 * 1024 * 1024;
const MAX_RECORD_TURNS = 128;
const MAX_RECORD_TURN_STATE_BYTES = 16 * 1024;
/**
 * station#2210: transcript records are engine-written data of unbounded
 * size, and every mapped event must survive EventStore's 64 KiB ingress
 * ceiling — one oversized field used to wedge this source's poll cursor
 * permanently, failing ingestion on every 2s poll. The codex source's
 * budgets are reused verbatim so both providers bound identically.
 */
const MAX_PROMPT_BYTES = 32 * 1024;
const MAX_TEXT_CHUNK_BYTES = 16 * 1024;
const PROMPT_SOURCE = CLAUDE_TRANSCRIPT_NAMESPACE;
/**
 * archive#1997: how many transcript lines `read()` parses between event-loop
 * yields. Without an interior yield, a full `maxBytes` window (2MB of JSONL
 * with per-line JSON.parse + record mapping) runs as ONE synchronous slab on
 * the main thread — profiled live as the dominant non-idle stack while
 * identity probes timed out ("tolerating (slow is not dead)"). 256 lines
 * bounds each slab to a few hundred KB worst-case while keeping steady-state
 * delta reads (a handful of lines) yield-free.
 */
const DEFAULT_READ_YIELD_EVERY_LINES = 256;
/**
 * Subagent transcripts (`<session>/subagents/*.jsonl`) are read for their
 * newest write only while the session's own transcript was written within
 * this long, so a poll does not stat every old session's subagents.
 */
const SUBAGENT_WRITE_HORIZON_MS = 2 * 60 * 60_000;
/**
 * Bounds on one subagents directory. Each subagent writes a transcript and a
 * `.meta.json` beside it, so transcripts and entries are bounded apart; past
 * either bound the directory is not read at all (no partial newest).
 */
const DEFAULT_MAX_SUBAGENT_TRANSCRIPTS = 1024;
const DEFAULT_MAX_SUBAGENT_ENTRIES = 4096;
/**
 * A scan is reused while its directory's own time is unchanged (no subagent
 * added) for this long. Appends move only the file, so a reused scan can be
 * this stale; the attachment records writes in 30-second steps anyway.
 */
const SUBAGENT_SCAN_REUSE_MS = 25_000;
/** Project folders `discover()` lists between event-loop yields. */
const DISCOVERY_YIELD_EVERY_FOLDERS = 64;
/** `runtime.warning` code for a transcript record skipped by `maxLineBytes`. */

const EPOCH = '1970-01-01T00:00:00.000Z';
const SOURCE_HOME_NAMESPACE = 'claude-config-home';
const logger = createLogger({ name: 'claude-transcript-session-source' });

interface ClaudeTranscriptSessionSourceOptions {
  /** Claude config directory, not its projects child. */
  configDir?: string;
  maxCandidates?: number;
  maxBytes?: number;
  maxLineBytes?: number;
  maxEvents?: number;
  /** Directories opened plus entries lstat'ed in one discovery pass. */
  maxTraversalEntries?: number;
  /** Leading records discovery reads looking for the session's identity. */
  maxLeadingRecords?: number;
  /** Bytes discovery may read from one transcript's head. */
  maxLeadingBytes?: number;
  /** Lines parsed between event-loop yields in `read()` (archive#1997). */
  readYieldEveryLines?: number;
  /** Test seam: observe/replace the interior yield (archive#1997). */
  yieldFn?: () => Promise<void>;
  maxSubagentTranscripts?: number;
  maxSubagentEntries?: number;
  /** Test seam: the clock for subagent scan horizons and reuse. */
  now?: () => number;
}

/**
 * Bounded, read-only adapter for Claude Code's local JSONL transcript format.
 * The filesystem path is deliberately retained only behind an opaque source
 * handle; no result includes a path or emits it as an identifier.
 */
export class ClaudeTranscriptSessionSource implements AttachedSessionSource {
  readonly provider = 'claude';
  readonly kind = 'claude-transcript';
  private readonly configDir: string;
  private readonly projectsDir: string;
  private readonly maxCandidates: number;
  private readonly maxBytes: number;
  private readonly maxLineBytes: number;
  private readonly maxEvents: number;
  private readonly maxTraversalEntries: number;
  private readonly maxSkippedEntries: number;
  /** Newest transcript mtime per project folder, from the previous pass. */
  private newestTranscriptByFolder = new Map<string, number>();
  private readonly maxLeadingRecords: number;
  private readonly maxLeadingBytes: number;
  /** The no-session outcome last warned about, so a steady state logs once. */
  private warnedDiscoveryOutcome: AttachedSessionSourceOutcome | undefined;
  private readonly handles = new Map<string, string>();
  /**
   * Leading-record results for the current discovery snapshot's files. A
   * transcript's head never changes once written, so a scan is repeated only
   * when the file is replaced, shrinks, or (for a refusal) grows.
   */
  private leadingIdentities = new Map<string, CachedLeadingIdentity>();
  private readonly readYieldEveryLines: number;
  private readonly yieldFn: () => Promise<void>;

  constructor(options: ClaudeTranscriptSessionSourceOptions = {}) {
    this.configDir =
      options.configDir ??
      process.env.STATION_EXTERNAL_CLAUDE_SOURCE_ROOT ??
      process.env.CLAUDE_CONFIG_DIR ??
      join(homedir(), '.claude');
    this.projectsDir = join(this.configDir, 'projects');
    this.maxCandidates = options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.maxTraversalEntries =
      options.maxTraversalEntries ?? this.maxCandidates * 32;
    this.maxSkippedEntries = this.maxTraversalEntries * 4;
    this.maxLeadingRecords =
      options.maxLeadingRecords ?? DEFAULT_MAX_LEADING_RECORDS;
    this.maxLeadingBytes = options.maxLeadingBytes ?? DEFAULT_MAX_LEADING_BYTES;
    this.readYieldEveryLines =
      Number.isInteger(options.readYieldEveryLines) &&
      (options.readYieldEveryLines ?? 0) > 0
        ? options.readYieldEveryLines!
        : DEFAULT_READ_YIELD_EVERY_LINES;
    this.yieldFn =
      options.yieldFn ??
      (() => new Promise<void>((resolve) => setImmediate(resolve)));
    this.maxSubagentTranscripts =
      options.maxSubagentTranscripts ?? DEFAULT_MAX_SUBAGENT_TRANSCRIPTS;
    this.maxSubagentEntries =
      options.maxSubagentEntries ?? DEFAULT_MAX_SUBAGENT_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  private readonly maxSubagentTranscripts: number;
  private readonly maxSubagentEntries: number;
  private readonly now: () => number;
  /** Per subagents directory: its last scan, keyed by the directory's time. */
  private readonly subagentScans = new Map<
    string,
    { directoryMs: number; scannedAt: number; newest: number }
  >();

  async discover(
    page?: AttachedSessionDiscoveryPage,
  ): Promise<AttachedSessionDiscoveryResult> {
    const sourceHome = deriveConfigHomeAffinity(
      SOURCE_HOME_NAMESPACE,
      this.configDir,
    );
    if (!sourceHome) return { outcome: 'missing_root', sessions: [] };
    const root = this.canonicalProjectsRoot(sourceHome.canonicalRoot);
    if (!root) return { outcome: 'missing_root', sessions: [] };

    // Handles are capabilities for the current bounded discovery snapshot,
    // rather than an append-only record of every transcript ever observed.
    this.handles.clear();

    // Claude lays sessions out as `projects/<project>/<session>.jsonl`. A
    // session's sibling directory (`<session>/subagents/agent-*.jsonl`,
    // `<session>/tool-results/`) holds sidechain transcripts that repeat the
    // parent's sessionId, so discovery never descends below a project folder.
    //
    // The traversal bound charges each directory opened and each entry
    // lstat'ed. Entries rejected by name or dirent type cost no syscall and
    // count against a separate, larger bound. Either bound, once passed,
    // stops the traversal as `candidate_limit`.
    const candidates: Array<{ path: string; modifiedAt: number }> = [];
    let rejected = false;
    let candidatesTruncated = false;
    let chargedEntries = 0;
    let skippedEntries = 0;
    const charge = (): boolean => {
      chargedEntries += 1;
      if (chargedEntries > this.maxTraversalEntries) candidatesTruncated = true;
      return !candidatesTruncated;
    };
    const listDirectory = (
      directory: string,
      accept: (path: string, stat: import('node:fs').Stats) => void,
      wanted: (entry: import('node:fs').Dirent) => boolean,
    ): void => {
      if (!charge()) return;
      let directoryHandle: import('node:fs').Dir;
      try {
        directoryHandle = opendirSync(directory);
      } catch {
        rejected = true;
        return;
      }
      try {
        for (
          let entry = directoryHandle.readSync();
          entry;
          entry = directoryHandle.readSync()
        ) {
          if (!wanted(entry)) {
            skippedEntries += 1;
            if (skippedEntries > this.maxSkippedEntries) {
              candidatesTruncated = true;
              return;
            }
            continue;
          }
          if (!charge()) return;
          const candidate = join(directory, entry.name);
          let stat: import('node:fs').Stats;
          try {
            stat = lstatSync(candidate);
          } catch {
            rejected = true;
            continue;
          }
          if (stat.isSymbolicLink()) {
            rejected = true;
            continue;
          }
          accept(candidate, stat);
        }
      } finally {
        directoryHandle.closeSync();
      }
    };
    // A dirent of unknown type (some filesystems) is lstat'ed to find out.
    const typeUnknown = (entry: import('node:fs').Dirent) =>
      !entry.isFile() && !entry.isDirectory() && !entry.isSymbolicLink();
    // A folder's own mtime moves when a session file is created in it, not
    // when one is appended to, so a folder ranks by the newer of that and the
    // newest transcript the previous pass saw in it. Only when the bound is
    // reached does this order decide which folders go unvisited.
    const previousNewest = this.newestTranscriptByFolder;
    this.newestTranscriptByFolder = new Map();
    const projectDirectories: Array<{ path: string; rank: number }> = [];
    listDirectory(
      root,
      (path, stat) => {
        if (!stat.isDirectory()) return;
        const canonical = this.canonicalInside(root, path);
        if (!canonical) {
          rejected = true;
          return;
        }
        const seen = previousNewest.get(canonical);
        if (seen !== undefined)
          this.newestTranscriptByFolder.set(canonical, seen);
        projectDirectories.push({
          path: canonical,
          rank: Math.max(stat.mtimeMs, seen ?? 0),
        });
      },
      (entry) =>
        entry.isDirectory() || entry.isSymbolicLink() || typeUnknown(entry),
    );
    projectDirectories.sort(
      (left, right) =>
        right.rank - left.rank || left.path.localeCompare(right.path),
    );
    let foldersListed = 0;
    for (const project of projectDirectories) {
      if (candidatesTruncated) break;
      // A whole large home is a few tens of milliseconds of synchronous
      // directory work; yield between slices of it (archive#1997).
      foldersListed += 1;
      if (foldersListed % DISCOVERY_YIELD_EVERY_FOLDERS === 0)
        await this.yieldFn();
      let newest: number | undefined;
      listDirectory(
        project.path,
        (path, stat) => {
          if (!stat.isFile()) return;
          candidates.push({ path, modifiedAt: stat.mtimeMs });
          newest = Math.max(newest ?? 0, stat.mtimeMs);
        },
        (entry) => entry.name.endsWith('.jsonl') && !entry.isDirectory(),
      );
      if (candidatesTruncated) {
        // A partial listing only raises what the previous pass knew.
        const known = this.newestTranscriptByFolder.get(project.path);
        if (newest !== undefined && newest > (known ?? 0))
          this.newestTranscriptByFolder.set(project.path, newest);
      } else if (newest !== undefined) {
        this.newestTranscriptByFolder.set(project.path, newest);
      } else {
        // Every transcript is gone; the folder ranks by its own mtime again.
        this.newestTranscriptByFolder.delete(project.path);
      }
    }
    const offset = page?.offset ?? 0;
    const end = offset + (page?.limit ?? this.maxCandidates);
    const candidateLimit =
      candidatesTruncated || (!page && candidates.length > end);
    // Only the selected files are canonicalized; their folder already is.
    const files: Array<{ path: string; modifiedAt: number }> = [];
    for (const candidate of candidates
      .sort(
        (left, right) =>
          right.modifiedAt - left.modifiedAt ||
          left.path.localeCompare(right.path),
      )
      .slice(offset, end)) {
      const canonical = this.canonicalInside(root, candidate.path);
      if (canonical)
        files.push({ path: canonical, modifiedAt: candidate.modifiedAt });
      else rejected = true;
    }

    const sessions: AttachedSessionDescriptor[] = [];
    let outcome: AttachedSessionSourceOutcome = candidateLimit
      ? 'candidate_limit'
      : rejected
        ? 'rejected_candidate'
        : 'ok';
    const refusals: Partial<Record<AttachedSessionSourceOutcome, number>> = {};
    const previousIdentities = this.leadingIdentities;
    this.leadingIdentities = new Map();
    for (const { path: file, modifiedAt } of files) {
      const descriptor = this.discoverFile(
        file,
        sourceHome.affinity,
        previousIdentities.get(file),
      );
      if (!descriptor.session) {
        // A truncated pass stays `candidate_limit`: the refusals of the files
        // it did reach are reported by count, not as the pass's outcome.
        if (descriptor.outcome !== 'ok' && !candidateLimit)
          outcome = descriptor.outcome;
        refusals[descriptor.outcome] = (refusals[descriptor.outcome] ?? 0) + 1;
        continue;
      }
      this.handles.set(descriptor.session.sourceHandle, file);
      sessions.push({ ...descriptor.session, modifiedAtMs: modifiedAt });
    }
    this.warnWhenNothingAccepted(
      files.length,
      sessions.length,
      outcome,
      refusals,
    );
    return {
      outcome,
      sessions,
      ...(page && candidates.length > end ? { nextOffset: end } : {}),
    };
  }

  /**
   * Every candidate refused is otherwise visible only as a metric outcome,
   * which is how a transcript-format change once hid every Claude session.
   * Warn once when that state begins or its outcome changes, not every poll.
   */
  private warnWhenNothingAccepted(
    candidates: number,
    accepted: number,
    outcome: AttachedSessionSourceOutcome,
    refusals: Partial<Record<AttachedSessionSourceOutcome, number>>,
  ): void {
    if (candidates === 0 || accepted > 0) {
      this.warnedDiscoveryOutcome = undefined;
      return;
    }
    if (this.warnedDiscoveryOutcome === outcome) return;
    this.warnedDiscoveryOutcome = outcome;
    logger.warn(
      'Claude transcript discovery found transcripts but accepted none of them',
      { outcome, candidates, refusals },
    );
  }

  async initialCursor(
    session: AttachedSessionDescriptor,
  ): Promise<AttachedSessionCursor | undefined> {
    const file = this.handles.get(session.sourceHandle);
    const home = this.resolveSourceHome(session.affinity);
    const root = home ? this.canonicalProjectsRoot(home) : null;
    const canonical =
      file && root ? this.canonicalRegularFile(root, file) : null;
    if (!canonical || session.provider !== this.provider) return undefined;
    try {
      const offset = Math.max(0, lstatSync(canonical).size - this.maxBytes);
      return {
        offset,
        usageAggregationVersion: 1,
        ...(offset > 0 ? { usageDeferred: true } : {}),
        sourceState: {
          ...encodeRecordTurns(new Map()),
          ...(offset > 0 ? { skipPartialLine: true } : {}),
        },
      };
    } catch {
      return undefined;
    }
  }

  async read(
    session: AttachedSessionDescriptor,
    previousCursor: AttachedSessionCursor = 0,
  ): Promise<AttachedSessionReadResult> {
    const result = await this.readTranscript(session, previousCursor);
    if (
      result.outcome === 'unknown_source' ||
      result.outcome === 'rejected_candidate'
    )
      return result;
    const sourceWriteAt = this.newestWrite(session);
    return sourceWriteAt ? { ...result, sourceWriteAt } : result;
  }

  /**
   * The newest write to the session: its transcript, and while that was
   * written recently, its subagents' own transcripts, which a running
   * subagent writes while the session's transcript stays silent. A
   * subagents directory past its entry bound is not read.
   */
  private newestWrite(session: AttachedSessionDescriptor): string | undefined {
    const file = this.handles.get(session.sourceHandle);
    const home = this.resolveSourceHome(session.affinity);
    const root = home ? this.canonicalProjectsRoot(home) : null;
    const canonical =
      file && root ? this.canonicalRegularFile(root, file) : null;
    if (!canonical || !root) return undefined;
    let newest: number;
    try {
      newest = lstatSync(canonical).mtimeMs;
    } catch {
      return undefined;
    }
    if (this.now() - newest <= SUBAGENT_WRITE_HORIZON_MS) {
      const subagents = join(
        dirname(canonical),
        basename(canonical, '.jsonl'),
        'subagents',
      );
      newest = Math.max(newest, this.newestSubagentWrite(root, subagents));
    }
    return new Date(newest).toISOString();
  }

  private newestSubagentWrite(root: string, directory: string): number {
    let directoryMs: number;
    try {
      const stat = lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return 0;
      if (!this.canonicalInside(root, directory)) return 0;
      directoryMs = stat.mtimeMs;
    } catch {
      this.subagentScans.delete(directory);
      return 0;
    }
    const now = this.now();
    const reused = this.subagentScans.get(directory);
    if (
      reused &&
      reused.directoryMs === directoryMs &&
      now - reused.scannedAt < SUBAGENT_SCAN_REUSE_MS
    )
      return reused.newest;
    const newest = this.scanSubagents(directory);
    this.subagentScans.delete(directory);
    this.subagentScans.set(directory, { directoryMs, scannedAt: now, newest });
    // Bounded by the discovered set, like the source's other per-session state.
    if (this.subagentScans.size > this.maxCandidates * 2) {
      const oldest = this.subagentScans.keys().next().value;
      if (oldest !== undefined) this.subagentScans.delete(oldest);
    }
    return newest;
  }

  /** The newest subagent transcript write, or 0 past either bound. */
  private scanSubagents(directory: string): number {
    let newest = 0;
    try {
      const dir = opendirSync(directory);
      try {
        let entries = 0;
        let transcripts = 0;
        for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
          if (++entries > this.maxSubagentEntries) return 0;
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
          if (++transcripts > this.maxSubagentTranscripts) return 0;
          newest = Math.max(
            newest,
            lstatSync(join(directory, entry.name)).mtimeMs,
          );
        }
      } finally {
        dir.closeSync();
      }
    } catch {
      return 0;
    }
    return newest;
  }

  private async readTranscript(
    session: AttachedSessionDescriptor,
    previousCursor: AttachedSessionCursor,
  ): Promise<AttachedSessionReadResult> {
    const file = this.handles.get(session.sourceHandle);
    if (!file || session.provider !== this.provider) {
      return { outcome: 'unknown_source', events: [], cursor: 0 };
    }
    const sourceHome = this.resolveSourceHome(session.affinity);
    if (!sourceHome) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    const root = this.canonicalProjectsRoot(sourceHome);
    const canonical = root ? this.canonicalRegularFile(root, file) : null;
    if (!canonical) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    const cursorOffset =
      typeof previousCursor === 'number'
        ? previousCursor
        : previousCursor.offset;
    const cursorEventIndex =
      typeof previousCursor === 'number' ? 0 : (previousCursor.eventIndex ?? 0);
    const sourceState =
      typeof previousCursor === 'number'
        ? undefined
        : previousCursor.sourceState;
    let activeTurn: ClaudeRecordTurn | undefined;
    if (typeof previousCursor !== 'number' && previousCursor.turnId) {
      activeTurn = {
        turnId: previousCursor.turnId,
        ...(sourceState?.activeTurnTrigger === PROVIDER_TURN_TRIGGER
          ? { trigger: PROVIDER_TURN_TRIGGER }
          : {}),
        ...(sourceState?.awaitingProviderContent === true
          ? { awaitingProviderContent: true }
          : {}),
      };
    }
    let usage =
      typeof previousCursor === 'number' ? undefined : previousCursor.usage;
    const recordTurns = decodeRecordTurns(sourceState);
    if (!recordTurns) {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    // A persisted numeric cursor, or an unmarked nonzero object cursor,
    // predates turn aggregation. It may be in the middle of a turn whose
    // earlier calls we cannot honestly reconstruct. Missing `usage` is not a
    // legacy signal: a cursor written immediately after a flush also lacks it,
    // and deferring there would skip the next complete turn.
    let usageDeferred =
      typeof previousCursor === 'number'
        ? cursorOffset > 0
        : (previousCursor.usageAggregationVersion === undefined &&
            cursorOffset > 0) ||
          (previousCursor.usageDeferred ?? false);
    let content: Buffer;
    let windowStart: number;
    let byteLimited = false;
    let hasMoreBytes = false;
    try {
      const stat = lstatSync(canonical);
      if (cursorOffset > stat.size) {
        logger.warn('Claude transcript shrank; resetting its replay anchor', {
          threadId: session.threadId,
          previousOffset: cursorOffset,
          size: stat.size,
        });
        // The follower persists zero, then pins a fresh bounded window before
        // reading again. Deleted bytes cannot be replayed.
        return {
          outcome: 'rejected_candidate',
          events: [],
          cursor: 0,
        };
      }
      windowStart =
        (cursorOffset > 0 || typeof previousCursor !== 'number') &&
        cursorOffset <= stat.size
          ? cursorOffset
          : Math.max(0, stat.size - this.maxBytes);
      if (
        typeof previousCursor !== 'number' &&
        previousCursor.sourceState === undefined &&
        previousCursor.usageAggregationVersion === 1 &&
        usage &&
        activeTurn &&
        cursorOffset > 0 &&
        cursorOffset <= stat.size
      ) {
        await this.bootstrapRecordTurns(
          canonical,
          cursorOffset,
          activeTurn,
          recordTurns,
        );
      }
      const bytesToRead = Math.min(this.maxBytes, stat.size - windowStart);
      hasMoreBytes = windowStart + bytesToRead < stat.size;
      byteLimited = windowStart > 0 || hasMoreBytes;
      content = readWindow(canonical, windowStart, bytesToRead);
    } catch {
      return {
        outcome: 'rejected_candidate',
        events: [],
        cursor: previousCursor,
      };
    }
    let start = 0;
    const skipPartialLine =
      (windowStart > 0 && cursorOffset === 0) ||
      (typeof previousCursor !== 'number' &&
        previousCursor.sourceState?.skipPartialLine === true);
    if (skipPartialLine) {
      const firstNewline = content.indexOf(0x0a);
      if (firstNewline < 0) {
        return {
          outcome: 'byte_limit',
          events: [],
          ...(hasMoreBytes ? { hasMore: true as const } : {}),
          cursor: {
            offset: windowStart + content.length,
            usageAggregationVersion: 1,
            ...(activeTurn ? { turnId: activeTurn.turnId } : {}),
            ...(usage ? { usage } : {}),
            ...(usageDeferred ? { usageDeferred } : {}),
            sourceState: {
              ...encodeRecordTurns(recordTurns, activeTurn),
              skipPartialLine: true,
            },
          },
        };
      }
      start = firstNewline + 1;
    }
    const finalNewline = content.lastIndexOf(0x0a);
    const completeEnd = finalNewline < start ? start : finalNewline + 1;
    if (completeEnd === start && content.length - start > this.maxLineBytes) {
      return {
        outcome: 'line_limit',
        events: [
          transcriptLineSkippedWarning(
            session,
            windowStart + start,
            content.length - start,
            this.maxLineBytes,
            activeTurn?.turnId,
            session.createdAt,
          ),
        ],
        ...(hasMoreBytes ? { hasMore: true as const } : {}),
        cursor: {
          offset: windowStart + content.length,
          usageAggregationVersion: 1,
          ...(activeTurn ? { turnId: activeTurn.turnId } : {}),
          ...(usage ? { usage } : {}),
          ...(usageDeferred ? { usageDeferred } : {}),
          sourceState: {
            ...encodeRecordTurns(recordTurns, activeTurn),
            skipPartialLine: true,
          },
        },
      };
    }
    const incompleteTail = completeEnd < content.length;
    const events: CanonicalRuntimeEvent[] = [];
    let outcome: AttachedSessionSourceOutcome = byteLimited
      ? 'byte_limit'
      : incompleteTail
        ? 'incomplete_tail'
        : 'ok';
    let offset = start;
    let linesScanned = 0;

    // A bounded first window can also start halfway through a turn.
    if (windowStart > 0 && cursorOffset === 0 && !usage) usageDeferred = true;

    while (offset < completeEnd && events.length < this.maxEvents) {
      // archive#1997: a fresh cursor over a large window otherwise parses the
      // whole slab (JSON.parse per line + record mapping) without ever
      // letting the event loop breathe — the profiled starvation source.
      linesScanned += 1;
      if (linesScanned % this.readYieldEveryLines === 0) {
        await this.yieldFn();
      }
      const lineStart = offset;
      const newline = content.indexOf(0x0a, offset);
      const lineEnd = newline < 0 ? completeEnd : newline;
      const lineLength = lineEnd - offset;
      if (lineLength > this.maxLineBytes) {
        outcome = 'line_limit';
        offset = lineEnd + 1;
        // #216: the bound stays (archive#1997), but the record it drops (often
        // a large tool result) must not vanish silently. Record the gap at its
        // position with a content-free warning; the byte offset keeps its id
        // stable across replays of an append-only transcript. The loop guard
        // leaves room for this one event.
        events.push(
          transcriptLineSkippedWarning(
            session,
            windowStart + lineStart,
            lineLength,
            this.maxLineBytes,
            activeTurn?.turnId,
            events.at(-1)?.createdAt ?? session.createdAt,
          ),
        );
        continue;
      }
      const line = content.subarray(offset, lineEnd).toString('utf8').trim();
      offset = lineEnd + 1;
      if (!line) continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        outcome = 'malformed_record';
        continue;
      }
      const mapped = mapClaudeRecord(
        record,
        session,
        windowStart + lineStart,
        activeTurn,
        recordTurns,
      );
      // `turn_duration` is only an optional early close signal. A user prompt or
      // provider turn starts the next turn, so flush the prior complete
      // accumulator before mapping that new turn. A final file turn remains in
      // the cursor at EOF (93 of 2,075 turns across the 120 most recently
      // modified local transcripts): emitting it partially here would mislabel
      // an incomplete turn as a per-turn usage event.
      const usageEventAtNextTurn =
        mapped.startsTurn && hasClaudeUsage(usage)
          ? usageEventForTurn(usage, mapped.startsTurn, session.sessionId)
          : null;
      let nextUsage = usage;
      let nextUsageDeferred = usageDeferred;
      if (mapped.startsTurn) {
        nextUsage = { turnId: mapped.nextTurn!.turnId };
        nextUsageDeferred = false;
      }
      if (mapped.usage && !nextUsageDeferred) {
        nextUsage = addClaudeUsage(
          nextUsage,
          mapped.usage,
          mapped.nextTurn!.turnId,
        );
      }
      const usageEventAtTurnDuration =
        mapped.completesTurn &&
        hasClaudeUsage(nextUsage) &&
        nextUsage.turnId === mapped.completesTurn.turnId
          ? usageEventForTurn(
              nextUsage,
              mapped.completesTurn,
              session.sessionId,
            )
          : null;
      const mappedEvents = [
        ...(usageEventAtNextTurn ? [usageEventAtNextTurn] : []),
        ...(usageEventAtTurnDuration
          ? [
              ...mapped.events.slice(0, -1),
              usageEventAtTurnDuration,
              mapped.events.at(-1)!,
            ]
          : mapped.events),
      ];
      const absoluteLineStart = windowStart + lineStart;
      const alreadyEmitted =
        cursorOffset === absoluteLineStart ? cursorEventIndex : 0;
      const remaining = mappedEvents.slice(alreadyEmitted);
      const capacity = this.maxEvents - events.length;
      if (remaining.length > capacity) {
        events.push(...remaining.slice(0, capacity));
        return {
          outcome,
          events,
          hasMore: true,
          cursor: {
            offset: absoluteLineStart,
            usageAggregationVersion: 1,
            eventIndex: alreadyEmitted + capacity,
            ...(activeTurn ? { turnId: activeTurn.turnId } : {}),
            ...(usage ? { usage } : {}),
            ...(usageDeferred ? { usageDeferred } : {}),
            sourceState: encodeRecordTurns(recordTurns, activeTurn),
          },
        };
      }
      events.push(...remaining);
      if (mapped.displacedTurnId) {
        // Retire all parent aliases only after the boundary record has been
        // emitted in full, so a split read can rebuild the same event list.
        for (const [key, turn] of recordTurns) {
          if (Array.isArray(turn) && turn[0] === mapped.displacedTurnId)
            recordTurns.delete(key);
        }
      }
      const recordId = isRecord(record) ? text(record.uuid) : undefined;
      const recordTurn = mapped.completesTurn ?? mapped.nextTurn;
      if (
        recordId &&
        recordTurn &&
        (mapped.events.length > 0 || mapped.usage || mapped.startsTurn)
      ) {
        retainRecordTurn(recordTurns, recordId, recordTurn, mapped.nextTurn);
      }
      activeTurn = mapped.nextTurn;
      if (
        activeTurn?.awaitingProviderContent &&
        (mapped.usage ||
          mapped.events.some(
            (event) =>
              event.turnId === activeTurn?.turnId &&
              event.method !== 'turn.started' &&
              event.method !== 'extension.notification',
          ))
      ) {
        delete activeTurn.awaitingProviderContent;
      }
      usage =
        mapped.completesTurn?.turnId === nextUsage?.turnId
          ? undefined
          : nextUsage;
      usageDeferred = nextUsageDeferred;
    }

    return {
      outcome,
      events,
      ...(hasMoreBytes || offset < completeEnd
        ? { hasMore: true as const }
        : {}),
      cursor: {
        offset: windowStart + offset,
        usageAggregationVersion: 1,
        ...(activeTurn ? { turnId: activeTurn.turnId } : {}),
        ...(usage ? { usage } : {}),
        ...(usageDeferred ? { usageDeferred } : {}),
        sourceState: encodeRecordTurns(recordTurns, activeTurn),
      },
    };
  }

  private async bootstrapRecordTurns(
    file: string,
    cursorOffset: number,
    activeTurn: ClaudeRecordTurn,
    recordTurns: Map<string, StoredClaudeRecordTurn>,
  ): Promise<void> {
    // Older aggregation cursors have counters but no ancestry. Recover only
    // identities after their exact turn boundary, never counters or events.
    const start = Math.max(0, cursorOffset - this.maxBytes);
    const content = readWindow(file, start, cursorOffset - start);
    const startsAtBoundary =
      start === 0 || readWindow(file, start - 1, 1)[0] === 0x0a;
    let offset = startsAtBoundary ? 0 : content.indexOf(0x0a) + 1;
    let inActiveTurn = false;
    let lines = 0;
    while (offset < content.length) {
      const end = content.indexOf(0x0a, offset);
      if (end < 0) break;
      const lineStart = offset;
      offset = end + 1;
      if (++lines % this.readYieldEveryLines === 0) await this.yieldFn();
      if (end - lineStart > this.maxLineBytes) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(content.subarray(lineStart, end).toString('utf8'));
      } catch {
        continue;
      }
      if (!isRecord(raw)) continue;
      const message = isRecord(raw.message) ? raw.message : undefined;
      const recordId = text(raw.uuid) ?? `offset-${start + lineStart}`;
      const notification =
        raw.type === 'user' &&
        claudeTaskNotification(message?.content, raw.promptSource, raw.origin);
      const startsTurn =
        raw.type === 'user' &&
        (notification || claudeUserPrompt(raw, message) !== undefined);
      if (startsTurn) {
        inActiveTurn = recordId === activeTurn.turnId;
        if (inActiveTurn && notification)
          activeTurn.trigger = PROVIDER_TURN_TRIGGER;
      }
      if (
        inActiveTurn &&
        message &&
        (startsTurn ||
          raw.type === 'assistant' ||
          (raw.type === 'user' &&
            Array.isArray(message.content) &&
            message.content.some(isClaudeToolResult)))
      ) {
        retainRecordTurn(recordTurns, recordId, activeTurn, activeTurn);
      }
    }
  }

  resolveSourceHome(
    affinity: ProviderSessionSourceAffinity | undefined,
  ): string | null {
    return resolveConfigHomeAffinity(
      SOURCE_HOME_NAMESPACE,
      this.configDir,
      affinity,
    );
  }

  private canonicalProjectsRoot(configRoot: string): string | null {
    try {
      if (!existsSync(this.projectsDir)) return null;
      const stat = lstatSync(this.projectsDir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
      const canonical = realpathSync(this.projectsDir);
      return isInside(configRoot, canonical) ? canonical : null;
    } catch {
      return null;
    }
  }

  private canonicalInside(root: string, candidate: string): string | null {
    try {
      const canonical = realpathSync(candidate);
      return isInside(root, canonical) ? canonical : null;
    } catch {
      return null;
    }
  }

  private canonicalRegularFile(root: string, candidate: string): string | null {
    try {
      const stat = lstatSync(candidate);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      return this.canonicalInside(root, candidate);
    } catch {
      return null;
    }
  }

  private discoverFile(
    file: string,
    affinity: ProviderSessionSourceAffinity,
    cached: CachedLeadingIdentity | undefined,
  ): {
    outcome: AttachedSessionSourceOutcome;
    session?: AttachedSessionDescriptor;
  } {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        return { outcome: 'rejected_candidate' };
      }
      const reusable =
        cached &&
        cached.dev === stat.dev &&
        cached.ino === stat.ino &&
        ('outcome' in cached.identity
          ? cached.size === stat.size
          : cached.size <= stat.size);
      const identity = reusable
        ? cached.identity
        : this.readLeadingIdentity(file);
      this.leadingIdentities.set(file, {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        identity,
      });
      if ('outcome' in identity) return { outcome: identity.outcome };
      const { sessionId, cwd, createdAt } = identity;
      const sourceHandle = opaqueHandle(file);
      return {
        outcome: 'ok',
        session: {
          provider: 'claude',
          sessionId,
          threadId: claudeAttachedThreadId(sessionId),
          cwd,
          createdAt,
          sourceHandle,
          affinity,
        },
      };
    } catch {
      return { outcome: 'malformed_record' };
    }
  }

  /**
   * Find the first leading record that names both the session and its cwd.
   * The session starts at the earliest timestamp among the records read, which
   * is normally the queue record written before the first user message.
   */
  private readLeadingIdentity(file: string): LeadingIdentity {
    let sessionId: string | undefined;
    let cwd: string | undefined;
    let earliest: { at: number; value: string } | undefined;
    let conflict = false;
    let sidechain = false;
    let skippedOversized = false;
    const end = scanLeadingLines(
      file,
      {
        maxLines: this.maxLeadingRecords,
        maxLineBytes: this.maxLineBytes,
        maxBytes: this.maxLeadingBytes,
      },
      (line) => {
        if (line === null) {
          skippedOversized = true;
          return false;
        }
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          return false;
        }
        if (!isRecord(record)) return false;
        const recordSession = text(record.sessionId);
        if (recordSession && sessionId && recordSession !== sessionId) {
          conflict = true;
          return true;
        }
        sessionId ??= recordSession;
        const at =
          typeof record.timestamp === 'string'
            ? Date.parse(record.timestamp)
            : Number.NaN;
        if (Number.isFinite(at) && (!earliest || at < earliest.at)) {
          earliest = { at, value: record.timestamp as string };
        }
        cwd = recordSession ? text(record.cwd) : undefined;
        if (!cwd) return false;
        // A sidechain (subagent) transcript repeats its parent's sessionId;
        // it is part of that session, not a session of its own.
        sidechain = record.isSidechain === true;
        return true;
      },
    );
    if (conflict) return { outcome: 'malformed_record' };
    if (end === 'stopped' && sidechain)
      return { outcome: 'rejected_candidate' };
    if (end === 'stopped' && sessionId && cwd) {
      return { sessionId, cwd, createdAt: earliest?.value ?? EPOCH };
    }
    return {
      outcome:
        end === 'byte_budget' || skippedOversized
          ? 'line_limit'
          : 'malformed_record',
    };
  }
}

type LeadingIdentity =
  | { sessionId: string; cwd: string; createdAt: string }
  | { outcome: AttachedSessionSourceOutcome };

interface CachedLeadingIdentity {
  dev: number;
  ino: number;
  size: number;
  identity: LeadingIdentity;
}

function claudeUserPrompt(
  record: Record<string, unknown>,
  message: Record<string, unknown> | undefined,
): string | undefined {
  if (
    record.isMeta === true ||
    record.isSynthetic === true ||
    record.isCompactSummary === true ||
    record.isVisibleInTranscriptOnly === true
  ) {
    return undefined;
  }
  const content = message?.content;
  if (typeof content === 'string') return content;
  // The CLI stamps SDK prompts with both fields. Text-shaped reminders and
  // tool follow-ups can also use the user role without being SDK prompts.
  if (
    record.promptSource !== 'sdk' ||
    record.turnOrigin !== 'sdk' ||
    record.isSidechain === true ||
    message?.role !== 'user' ||
    !Array.isArray(content)
  ) {
    return undefined;
  }
  const blocks: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) return undefined;
    if (block.type === 'text' && typeof block.text === 'string') {
      blocks.push(block.text);
    } else if (block.type !== 'image' && block.type !== 'document') {
      return undefined;
    }
  }
  return blocks.length > 0 ? blocks.join('') : undefined;
}

interface ClaudeRecordTurn {
  turnId: string;
  trigger?: typeof PROVIDER_TURN_TRIGGER;
  awaitingProviderContent?: true;
}

type StoredClaudeRecordTurn = string | [string, typeof PROVIDER_TURN_TRIGGER];

function mapClaudeRecord(
  raw: unknown,
  session: AttachedSessionDescriptor,
  lineOffset: number,
  activeTurn: ClaudeRecordTurn | undefined,
  recordTurns: ReadonlyMap<string, StoredClaudeRecordTurn>,
): {
  events: CanonicalRuntimeEvent[];
  nextTurn?: ClaudeRecordTurn;
  startsTurn?: { createdAt: string; recordId: string; threadId: string };
  usage?: ClaudeUsage;
  displacedTurnId?: string;
  completesTurn?: ClaudeRecordTurn & {
    createdAt: string;
    recordId: string;
    threadId: string;
  };
} {
  if (!isRecord(raw)) return { events: [], nextTurn: activeTurn };
  const type = text(raw.type);
  const recordId = text(raw.uuid) ?? `offset-${lineOffset}`;
  const createdAt = timestamp(raw.timestamp);
  const parentId = text(raw.parentUuid);
  const base = {
    provider: 'claude' as const,
    threadId: session.threadId,
    createdAt,
  };
  const message = isRecord(raw.message) ? raw.message : undefined;

  if (type === 'user') {
    const content = message?.content;
    const notification = claudeTaskNotification(
      content,
      raw.promptSource,
      raw.origin,
    );
    if (notification) {
      const notice: CanonicalRuntimeEvent = {
        ...base,
        turnId: activeTurn?.turnId,
        eventId: eventId(session.sessionId, recordId, 0, 'task-notification'),
        method: 'extension.notification',
        namespace: CLAUDE_TRANSCRIPT_NAMESPACE,
        type: notification,
        payload: activeTurn?.awaitingProviderContent
          ? { beforeProviderContent: true }
          : {},
      };
      if (activeTurn?.awaitingProviderContent) {
        return { events: [notice], nextTurn: activeTurn };
      }
      return {
        events: [
          notice,
          {
            ...base,
            turnId: recordId,
            eventId: eventId(session.sessionId, recordId, 0, 'provider-turn'),
            method: 'turn.started',
            metadata: { trigger: PROVIDER_TURN_TRIGGER },
          },
        ],
        nextTurn: {
          turnId: recordId,
          trigger: PROVIDER_TURN_TRIGGER,
          awaitingProviderContent: true,
        },
        startsTurn: { createdAt, recordId, threadId: session.threadId },
      };
    }
    const prompt = claudeUserPrompt(raw, message);
    if (prompt !== undefined) {
      const turnId = recordId;
      // station#2210: a pasted prompt is real user data of unbounded size.
      // Bounded with a marker, never dropped — a wedge here stalled this
      // source's cursor for good.
      const bounded = boundedPrompt(prompt, {
        maxBytes: MAX_PROMPT_BYTES,
        source: PROMPT_SOURCE,
      });
      // Preserve provenance for prompt text that legacy replay could mistake
      // for a notice once the transcript fields are gone.
      const metadata = claudeTaskNotification(prompt, undefined, undefined)
        ? { ...bounded.metadata, claudeTranscriptPrompt: true }
        : bounded.metadata;
      const displacedTurnId = activeTurn?.awaitingProviderContent
        ? activeTurn.turnId
        : undefined;
      const events: CanonicalRuntimeEvent[] = [];
      if (displacedTurnId) {
        events.push({
          ...base,
          turnId: displacedTurnId,
          eventId: eventId(
            session.sessionId,
            recordId,
            0,
            'provider-displaced',
          ),
          method: 'turn.completed',
          finishReason: 'stop',
          metadata: {
            trigger: PROVIDER_TURN_TRIGGER,
            claudeProviderDisplaced: true,
          },
        });
      }
      events.push({
        ...base,
        turnId,
        eventId: eventId(session.sessionId, recordId, 0, 'user'),
        method: 'turn.started',
        prompt: bounded.value,
        ...(metadata ? { metadata } : {}),
      });
      return {
        events,
        displacedTurnId,
        nextTurn: { turnId },
        startsTurn: { createdAt, recordId, threadId: session.threadId },
      };
    }
    if (Array.isArray(content)) {
      const turn = activeTurn ?? { turnId: parentId ?? recordId };
      const events = content.flatMap((block, index) =>
        mapToolResult(
          block,
          { ...base, turnId: turn.turnId },
          session.sessionId,
          recordId,
          index,
        ),
      );
      return { events, nextTurn: events.length ? turn : activeTurn };
    }
    return { events: [], nextTurn: activeTurn };
  }

  if (type === 'assistant' && message) {
    const turn = activeTurn ?? { turnId: parentId ?? recordId };
    const content = Array.isArray(message.content) ? message.content : [];
    const usage = decodeClaudeUsage(message.usage);
    return {
      events: [
        ...content.flatMap((block, index) =>
          mapAssistantBlock(
            block,
            { ...base, turnId: turn.turnId },
            session.sessionId,
            recordId,
            index,
          ),
        ),
      ],
      nextTurn: turn,
      ...(usage ? { usage } : {}),
    };
  }

  if (type === 'system' && text(raw.subtype) === 'turn_duration') {
    // A late completion's parent can belong to an earlier turn; unknown
    // ancestry cannot close or clear the current turn's accumulator.
    const parentTurn = parentId
      ? recordTurns.get(recordKey(parentId))
      : undefined;
    const turn = Array.isArray(parentTurn)
      ? { turnId: parentTurn[0], trigger: parentTurn[1] }
      : parentTurn
        ? { turnId: parentTurn }
        : !parentId || parentId === activeTurn?.turnId
          ? activeTurn
          : undefined;
    if (!turn) return { events: [], nextTurn: activeTurn };
    return {
      events: [
        {
          ...base,
          turnId: turn.turnId,
          eventId: eventId(session.sessionId, recordId, 0, 'completed'),
          method: 'turn.completed',
          finishReason: 'stop',
          ...(turn.trigger ? { metadata: { trigger: turn.trigger } } : {}),
        },
      ],
      nextTurn: activeTurn,
      completesTurn: {
        createdAt,
        recordId,
        threadId: session.threadId,
        ...turn,
      },
    };
  }
  return { events: [], nextTurn: activeTurn };
}

function recordKey(recordId: string): string {
  return createHash('sha256').update(recordId).digest('hex');
}

function encodeRecordTurns(
  recordTurns: ReadonlyMap<string, StoredClaudeRecordTurn>,
  activeTurn?: ClaudeRecordTurn,
): Record<string, unknown> {
  return {
    version: 1,
    recordTurns: [...recordTurns],
    ...(activeTurn?.trigger ? { activeTurnTrigger: activeTurn.trigger } : {}),
    ...(activeTurn?.awaitingProviderContent
      ? { awaitingProviderContent: true }
      : {}),
  };
}

function decodeRecordTurns(
  raw: Record<string, unknown> | undefined,
): Map<string, StoredClaudeRecordTurn> | null {
  if (raw === undefined) return new Map();
  if (
    !isRecord(raw) ||
    raw.version !== 1 ||
    (raw.activeTurnTrigger !== undefined &&
      raw.activeTurnTrigger !== PROVIDER_TURN_TRIGGER) ||
    (raw.awaitingProviderContent !== undefined &&
      (raw.awaitingProviderContent !== true ||
        raw.activeTurnTrigger !== PROVIDER_TURN_TRIGGER)) ||
    (raw.skipPartialLine !== undefined &&
      typeof raw.skipPartialLine !== 'boolean') ||
    !Array.isArray(raw.recordTurns) ||
    raw.recordTurns.length > MAX_RECORD_TURNS ||
    Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_RECORD_TURN_STATE_BYTES
  )
    return null;
  const result = new Map<string, StoredClaudeRecordTurn>();
  for (const entry of raw.recordTurns) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      typeof entry[0] !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry[0])
    )
      return null;
    const value: unknown = entry[1];
    const turnId = Array.isArray(value) ? value[0] : value;
    if (
      typeof turnId !== 'string' ||
      turnId.length === 0 ||
      turnId.length > 512
    )
      return null;
    if (Array.isArray(value)) {
      if (value.length !== 2 || value[1] !== PROVIDER_TURN_TRIGGER) return null;
      result.set(entry[0], [turnId, PROVIDER_TURN_TRIGGER]);
    } else {
      result.set(entry[0], turnId);
    }
  }
  return result;
}

function retainRecordTurn(
  recordTurns: Map<string, StoredClaudeRecordTurn>,
  recordId: string,
  { turnId, trigger }: ClaudeRecordTurn,
  activeTurn?: ClaudeRecordTurn,
): void {
  if (turnId.length > 512) return;
  const key = recordKey(recordId);
  recordTurns.delete(key);
  recordTurns.set(key, trigger ? [turnId, trigger] : turnId);
  while (
    recordTurns.size > MAX_RECORD_TURNS ||
    Buffer.byteLength(
      JSON.stringify(encodeRecordTurns(recordTurns, activeTurn)),
      'utf8',
    ) > MAX_RECORD_TURN_STATE_BYTES
  ) {
    const oldest = recordTurns.keys().next().value;
    if (oldest === undefined) break;
    recordTurns.delete(oldest);
  }
}

interface ClaudeUsage {
  promptTokens?: number;
  completionTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWriteTokens5m?: number;
  cacheWriteTokens1h?: number;
  serviceTier?: string;
}

function decodeClaudeUsage(raw: unknown): ClaudeUsage | null {
  if (!isRecord(raw)) return null;
  const promptTokens = tokenCount(raw.input_tokens);
  const completionTokens = tokenCount(raw.output_tokens);
  const cacheReadTokens = tokenCount(raw.cache_read_input_tokens);
  const cacheWriteTokens = tokenCount(raw.cache_creation_input_tokens);
  const cacheCreation = isRecord(raw.cache_creation)
    ? raw.cache_creation
    : undefined;
  const cacheWriteTokens5m = tokenCount(
    cacheCreation?.ephemeral_5m_input_tokens,
  );
  const cacheWriteTokens1h = tokenCount(
    cacheCreation?.ephemeral_1h_input_tokens,
  );
  const serviceTier = text(raw.service_tier);

  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined &&
    cacheWriteTokens5m === undefined &&
    cacheWriteTokens1h === undefined
  )
    return null;
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(cacheWriteTokens5m !== undefined ? { cacheWriteTokens5m } : {}),
    ...(cacheWriteTokens1h !== undefined ? { cacheWriteTokens1h } : {}),
    ...(serviceTier ? { serviceTier } : {}),
  };
}

function addClaudeUsage(
  previous: AttachedSessionUsageAccumulator | undefined,
  added: ClaudeUsage,
  turnId: string,
): AttachedSessionUsageAccumulator {
  const result: AttachedSessionUsageAccumulator =
    previous?.turnId === turnId ? { ...previous } : { turnId };
  for (const key of [
    'promptTokens',
    'completionTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'cacheWriteTokens5m',
    'cacheWriteTokens1h',
  ] as const) {
    if (added[key] !== undefined) result[key] = (result[key] ?? 0) + added[key];
  }
  if (added.serviceTier) {
    if (result.serviceTier && result.serviceTier !== added.serviceTier) {
      result.serviceTierConflict = true;
      delete result.serviceTier;
    } else if (!result.serviceTierConflict)
      result.serviceTier = added.serviceTier;
  }
  return result;
}

function hasClaudeUsage(
  usage: AttachedSessionUsageAccumulator | undefined,
): usage is AttachedSessionUsageAccumulator {
  return Boolean(
    usage &&
      [
        usage.promptTokens,
        usage.completionTokens,
        usage.cacheReadTokens,
        usage.cacheWriteTokens,
        usage.cacheWriteTokens5m,
        usage.cacheWriteTokens1h,
      ].some((value) => value !== undefined),
  );
}

function usageEventForTurn(
  usage: AttachedSessionUsageAccumulator,
  completed: { createdAt: string; recordId: string; threadId: string },
  sessionId: string,
): Extract<CanonicalRuntimeEvent, { method: 'token-usage.updated' }> {
  return {
    provider: 'claude',
    threadId: completed.threadId,
    turnId: usage.turnId,
    createdAt: completed.createdAt,
    eventId: eventId(sessionId, completed.recordId, 0, 'usage'),
    method: 'token-usage.updated',
    ...(usage.promptTokens !== undefined
      ? { promptTokens: usage.promptTokens }
      : {}),
    ...(usage.completionTokens !== undefined
      ? { completionTokens: usage.completionTokens }
      : {}),
    ...(usage.promptTokens !== undefined && usage.completionTokens !== undefined
      ? { totalTokens: usage.promptTokens + usage.completionTokens }
      : {}),
    ...(usage.cacheReadTokens !== undefined
      ? { cacheReadTokens: usage.cacheReadTokens }
      : {}),
    ...(usage.cacheWriteTokens !== undefined
      ? { cacheWriteTokens: usage.cacheWriteTokens }
      : {}),
    ...(usage.cacheWriteTokens5m !== undefined
      ? { cacheWriteTokens5m: usage.cacheWriteTokens5m }
      : {}),
    ...(usage.cacheWriteTokens1h !== undefined
      ? { cacheWriteTokens1h: usage.cacheWriteTokens1h }
      : {}),
    ...(usage.serviceTier ? { serviceTier: usage.serviceTier } : {}),
  };
}

function mapAssistantBlock(
  raw: unknown,
  base: {
    provider: 'claude';
    threadId: string;
    createdAt: string;
    turnId: string;
  },
  sessionId: string,
  recordId: string,
  index: number,
): CanonicalRuntimeEvent[] {
  if (!isRecord(raw)) return [];
  const type = text(raw.type);
  const itemId = `${recordId}:${index}`;
  if (type === 'text' && typeof raw.text === 'string') {
    // station#2210: one transcript record can carry an arbitrarily large
    // assistant message. Chunk it — the deltas reassemble to the full text
    // downstream — rather than emitting an event the event store must
    // refuse, which used to wedge this source's cursor.
    return utf8Chunks(raw.text, MAX_TEXT_CHUNK_BYTES).map((delta, chunk) => ({
      ...base,
      eventId: eventId(
        sessionId,
        recordId,
        index,
        chunk === 0 ? 'text' : `text:${chunk}`,
      ),
      method: 'content.text-delta' as const,
      itemId: chunk === 0 ? itemId : `${itemId}:${chunk}`,
      delta,
    }));
  }
  const reasoning = typeof raw.thinking === 'string' ? raw.thinking : raw.text;
  if (
    (type === 'thinking' || type === 'reasoning') &&
    typeof reasoning === 'string'
  ) {
    return utf8Chunks(reasoning, MAX_TEXT_CHUNK_BYTES).map((delta, chunk) => ({
      ...base,
      eventId: eventId(
        sessionId,
        recordId,
        index,
        chunk === 0 ? 'reasoning' : `reasoning:${chunk}`,
      ),
      method: 'content.reasoning-delta' as const,
      itemId: chunk === 0 ? itemId : `${itemId}:${chunk}`,
      delta,
    }));
  }
  if (
    type === 'tool_use' &&
    typeof raw.id === 'string' &&
    typeof raw.name === 'string'
  ) {
    // station#2210: tool arguments (a pasted Write input, for example) are
    // transcript data of unbounded size. Bound them structurally — the same
    // projector and warning event the codex transcript source emits — so
    // the truncation is announced in the stream, never silent.
    const projectedArguments = projectBoundedToolOutput(raw.input);
    return [
      {
        ...base,
        eventId: eventId(sessionId, recordId, index, 'tool-started'),
        method: 'tool.started',
        itemId,
        toolCallId: raw.id,
        toolName: raw.name,
        arguments: projectedArguments.value,
      },
      ...(projectedArguments.receipt
        ? [
            {
              ...base,
              eventId: eventId(
                sessionId,
                recordId,
                index,
                'tool-arguments-bounded',
              ),
              method: 'runtime.warning' as const,
              severity: 'warning' as const,
              code: 'external_tool_arguments_bounded',
              message:
                'Claude tool arguments exceeded the retained activity limit.',
              details: {
                toolCallId: raw.id,
                receipt: projectedArguments.receipt,
              },
            },
          ]
        : []),
    ];
  }
  return [];
}

function isClaudeToolResult(
  block: unknown,
): block is Record<string, unknown> & { tool_use_id: string } {
  return (
    isRecord(block) &&
    block.type === 'tool_result' &&
    typeof block.tool_use_id === 'string'
  );
}

function mapToolResult(
  raw: unknown,
  base: {
    provider: 'claude';
    threadId: string;
    createdAt: string;
    turnId: string;
  },
  sessionId: string,
  recordId: string,
  index: number,
): CanonicalRuntimeEvent[] {
  if (!isClaudeToolResult(raw)) return [];
  // station#2210: a tool_result's content is engine output of unbounded
  // size — the exact shape that exceeded the 64 KiB ingress ceiling on the
  // live instance (a 64,675-byte `output` string), failed ingestion every
  // 2s poll, and wedged this source's cursor. Bound it the same way the
  // live Claude adapter does: head-slice plus an explicit outputReceipt.
  const output = summarizeClaudeToolResult(raw.content);
  const receipt = claudeToolResultOutputReceipt(raw.content);
  return [
    {
      ...base,
      eventId: eventId(sessionId, recordId, index, 'tool-completed'),
      method: 'tool.completed',
      itemId: `${recordId}:${index}`,
      toolCallId: raw.tool_use_id,
      toolName: text(raw.name) ?? 'tool',
      status:
        text(raw.is_error) === 'true' || raw.is_error === true
          ? 'error'
          : 'success',
      output,
      ...(receipt ? { outputReceipt: receipt } : {}),
    },
  ];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * A literal zero is observed data; invalid or absent values stay absent. A
 * token count is a count, so a fraction or a value past `MAX_SAFE_INTEGER` is
 * invalid rather than approximate — and the durable cursor's validator rejects
 * exactly those, so accepting one here would persist a cursor that cannot be
 * restored after a restart.
 */
function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function timestamp(value: unknown): string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? value
    : EPOCH;
}

function transcriptLineSkippedWarning(
  session: AttachedSessionDescriptor,
  byteOffset: number,
  byteLength: number,
  maxLineBytes: number,
  turnId: string | undefined,
  createdAt: string,
): CanonicalRuntimeEvent {
  return {
    eventId: eventId(session.sessionId, `line@${byteOffset}`, 0, 'skipped'),
    provider: 'claude',
    threadId: session.threadId,
    createdAt,
    ...(turnId ? { turnId } : {}),
    method: 'runtime.warning',
    severity: 'warning',
    code: TRANSCRIPT_LINE_SKIPPED_CODE,
    message: `A ${byteLength}-byte transcript record exceeds the ${maxLineBytes}-byte line limit and was not imported; this session's history is missing it.`,
    details: { byteOffset, byteLength, maxLineBytes },
  };
}

function eventId(
  sessionId: string,
  recordId: string,
  index: number,
  kind: string,
): string {
  return `attached:claude:${createHash('sha256').update(`${sessionId}\u0000${recordId}\u0000${index}\u0000${kind}`).digest('hex')}`;
}

function opaqueHandle(path: string): string {
  return createHash('sha256').update(path).digest('hex');
}

export function claudeAttachedThreadId(sessionId: string): string {
  const digest = createHash('sha256').update(sessionId).digest('hex');
  return `external:claude:${digest.slice(0, 32)}`;
}

function isInside(root: string, candidate: string): boolean {
  const relativePath = relative(resolve(root), resolve(candidate));
  return (
    relativePath === '' ||
    (!relativePath.startsWith(`..${sep}`) && relativePath !== '..')
  );
}
