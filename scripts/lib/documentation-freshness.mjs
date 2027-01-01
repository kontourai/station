import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectDocumentationChanges } from '../documentation-impact.mjs';
import { execFileSyncBounded } from './bounded-capture.mjs';
import {
  compileDocumentationReviews,
  reviewInputs,
} from './documentation-review.mjs';
import { captureInputs, compileLearningMedia } from './learning-media.mjs';
import { createLearningSourceReader } from './learning-source-reader.mjs';
import { releaseVersioningOutputsBetween } from './release-versioning-review.mjs';
import { bindingFile } from './review-binding.mjs';
import {
  createReviewInputComparator,
  isInternalTestSourcePath,
  isUnpinnedInternalTestInput,
  reviewDecisionChanged,
} from './review-history.mjs';
import {
  createReviewBlobCache,
  gitBlobOid,
  listNoteArchiveOidsAt,
  listReviewNoteFilesAt,
  listWorkingNoteArchiveFiles,
  noteArchiveFile,
  parseNoteArchive,
  REVIEW_LEDGER_DIR,
  REVIEW_LEDGER_INDEX,
  readGitObjects,
  readReviewState,
  readReviewStateAt,
  withReviewHistory,
} from './review-ledger-store.mjs';
import { redactReviewNoteHosts } from './review-note-privacy.mjs';

export { isInternalTestSourcePath, isUnpinnedInternalTestInput };

/**
 * One owner decides when a stale recorded review or capture blocks (#2923).
 *
 * Staleness is caught once, at PR time, in the change that caused it:
 * - `scoped` (local runs, pre-push, `ci:fast` and PR events): a stale entry
 *   blocks when this change's own diff against its merge base touches the
 *   entry's document, capture or a recorded source, or edits the entry itself.
 * - `advisory` (merge queue, pushes to main, Nightly and other non-PR
 *   workflow events): stale entries are reported, never failed. The queue
 *   candidate contains other PRs' changes, and every PR already passed the
 *   scoped check on its own head. The Nightly freshness sweep reports the
 *   remaining cross-PR staleness on main in one tracking issue.
 * - `strict`: every stale entry blocks. Used when the change scope cannot be
 *   computed, so a missing base fails closed rather than passing.
 */
export const DOCS_FRESHNESS_MODE_ENV = 'STATION_DOCS_FRESHNESS';
const DOCS_FRESHNESS_BASE_ENV = 'STATION_DOCS_FRESHNESS_BASE';
/** ci:fast's base; the PR check sets it to the pull request's base SHA. */
const CI_FAST_BASE_ENV = 'STATION_CI_FAST_BASE';
const MODES = new Set(['scoped', 'advisory', 'strict']);
/** Every environment variable the mode and scope are derived from. */
export const DOCS_FRESHNESS_ENV_KEYS = Object.freeze([
  DOCS_FRESHNESS_MODE_ENV,
  DOCS_FRESHNESS_BASE_ENV,
  CI_FAST_BASE_ENV,
  'GITHUB_ACTIONS',
  'GITHUB_EVENT_NAME',
]);

/**
 * A copy of `env` without the variables that choose a freshness mode, so a
 * caller (a test fixture, a spawned check) states its mode explicitly instead
 * of inheriting the job's.
 * @param {NodeJS.ProcessEnv} env
 */
export function withoutFreshnessEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !DOCS_FRESHNESS_ENV_KEYS.includes(key),
    ),
  );
}
const PR_EVENTS = new Set(['pull_request', 'pull_request_target']);
const NOTES_DIR = `${REVIEW_LEDGER_DIR}/notes`;

/**
 * Whether this run judges a pull request. Mode selection has already sent
 * every non-PR GitHub event (merge queue, push, Nightly) to advisory before
 * any scope is computed, so only PR events and ci:fast reach a scope.
 */
export function isPullRequestContext(env) {
  return (
    (env.GITHUB_ACTIONS === 'true' && PR_EVENTS.has(env.GITHUB_EVENT_NAME)) ||
    Boolean(env[CI_FAST_BASE_ENV])
  );
}

function git(root, args) {
  return execFileSyncBounded('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** @param {NodeJS.ProcessEnv} [env] */
export function documentationFreshnessMode(env = process.env) {
  const explicit = env[DOCS_FRESHNESS_MODE_ENV];
  if (explicit !== undefined && explicit !== '') {
    if (!MODES.has(explicit))
      throw new Error(
        `${DOCS_FRESHNESS_MODE_ENV} must be scoped, advisory or strict, not '${String(explicit).slice(0, 32)}'`,
      );
    return { mode: explicit, reason: `${DOCS_FRESHNESS_MODE_ENV}=${explicit}` };
  }
  if (env.GITHUB_ACTIONS === 'true' && !PR_EVENTS.has(env.GITHUB_EVENT_NAME))
    return {
      mode: 'advisory',
      reason: `GitHub ${env.GITHUB_EVENT_NAME || 'unknown'} event: pull requests own freshness, and the Nightly sweep reports what remains`,
    };
  return { mode: 'scoped', reason: 'stale entries this change touches block' };
}

/** Structural JSON equality ignoring key order and undefined properties. */
function sameJsonValue(left, right) {
  if (Object.is(left, right)) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== 'object' ||
    typeof right !== 'object'
  ) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameJsonValue(left[index], right[index])) return false;
    }
    return true;
  }
  const leftKeys = Object.keys(left);
  let definedLeft = 0;
  for (const key of leftKeys) {
    const value = left[key];
    if (value === undefined) continue;
    definedLeft += 1;
    if (!Object.hasOwn(right, key) || !sameJsonValue(value, right[key]))
      return false;
  }
  let definedRight = 0;
  for (const key of Object.keys(right)) {
    if (right[key] !== undefined) definedRight += 1;
  }
  return definedLeft === definedRight;
}

const byPath = (entries) =>
  new Map((entries ?? []).map((entry) => [entry.path, entry]));

/**
 * Entries added or edited since the merge base, compared in compiled form so
 * a storage-layout change alone never puts an entry in scope.
 */
function changedEntries(before, current) {
  return new Set(
    [...current]
      .filter(
        ([path, entry]) =>
          !before.has(path) || !sameJsonValue(before.get(path), entry),
      )
      .map(([path]) => path),
  );
}

/**
 * #2936 D5: a change must not escape re-review by editing a source and
 * deleting its citation. When a record or capture loses a source that this
 * change also modifies, the change must add a review note to that entry
 * (which `docs:review:record --drop-source` does). Removing the whole record
 * while its document remains and a cited source changed is refused outright.
 */
function unreviewedSourceDrops(kind, before, current, changedPaths, exists) {
  const problems = [];
  const inputs = kind === 'review' ? reviewInputs : captureInputs;
  for (const [path, previous] of before) {
    const touched = previous.sources
      .map((source) => source.path)
      .filter((source) => changedPaths.has(bindingFile(source)));
    const now = current.get(path);
    if (!now) {
      if (touched.length && exists(path))
        problems.push({
          kind,
          path,
          inputs: inputs(previous),
          changed: touched,
          rule: 'record-removed',
          problem: `record removed while this change modifies its cited sources: ${touched.join(', ')}; keep the record and review it`,
        });
      continue;
    }
    const dropped = touched.filter(
      (source) => !now.sources.some((entry) => entry.path === source),
    );
    if (!dropped.length) continue;
    const earlier = new Set(previous.notes.map((note) => note.file));
    if (now.notes.some((note) => !earlier.has(note.file))) continue;
    problems.push({
      kind,
      path,
      inputs: inputs(now),
      changed: dropped,
      rule: 'unreviewed-drop',
      problem: `dropped cited sources this change modifies without a review note: ${dropped.join(', ')}; record the review with npm run docs:review:record -- ${path} --note "<what you checked>" --drop-source <path>`,
    });
  }
  return problems;
}

const noteProblem = (path, rule, problem) => ({
  kind: 'note',
  path,
  inputs: [],
  changed: [],
  rule,
  problem,
});

/**
 * Notes are append-only (#3036) and note archives immutable (#3394), judged
 * against the merge base, so a note another PR landed later is never mistaken
 * for this change's deletion. A loose note may leave only into the one archive
 * `docs:review:record -- --advance-baseline` writes, which the merge base fully
 * determines: it is named for the merge base's coverage baseline, the same
 * change moves that baseline (whose new value `baselineAdvanceProblem` judges),
 * and it holds exactly the merge base's loose notes that were already in the
 * tree at that baseline, with their exact merge-base bytes. Any other added
 * archive is refused, so no PR can pre-empt the name the next advance writes.
 * @param {string} root
 * @param {string} mergeBase
 * @param {{ from?: string, to?: string }} baseline the coverage baseline at the
 * merge base (`from`) and in this change (`to`)
 */
export function appendOnlyNoteProblems(
  root,
  mergeBase,
  { from, to },
  blobCache = undefined,
) {
  const problems = [];
  const reader = createLearningSourceReader(root);
  const blobs = (ref, files) =>
    readGitObjects(
      root,
      files.map((file) => `${ref}:${file}`),
    ).map((bytes) => bytes?.toString('utf8'));
  const baseArchiveOids = listNoteArchiveOidsAt(root, mergeBase);
  const headArchiveOids = listNoteArchiveOidsAt(root, 'HEAD');
  const baseArchives = [...baseArchiveOids.keys()];
  for (const [file, baseOid] of baseArchiveOids) {
    const headOid = headArchiveOids.get(file);
    let diskOid;
    const cached = blobCache?.workingTree.get(file);
    if (cached) {
      const oidField = baseOid.length === 64 ? 'oid64' : 'oid40';
      if (cached[oidField] === undefined)
        cached[oidField] = gitBlobOid(cached.rawBuffer, baseOid.length);
      diskOid = cached[oidField];
    } else if (reader.exists(file)) {
      diskOid = gitBlobOid(reader.read(file), baseOid.length);
    }
    if (headOid !== baseOid || diskOid !== baseOid)
      problems.push(
        noteProblem(
          file,
          'archive-changed',
          `note archive ${file} exists at the merge base but was ${diskOid === undefined || headOid === undefined ? 'removed' : 'modified'}; archives are immutable; restore it and add notes with npm run docs:review:record`,
        ),
      );
  }
  const baseNotes = listReviewNoteFilesAt(root, mergeBase);
  const landed = new Set(baseArchives);
  /** Notes moved by an accepted archive. */
  const moved = new Set();
  for (const archive of listWorkingNoteArchiveFiles(root).filter(
    (file) => !landed.has(file),
  )) {
    const held = parseNoteArchive(
      archive,
      reader.read(archive).toString('utf8'),
    );
    const refuse = (why) =>
      problems.push(
        noteProblem(
          archive,
          'archive-unbacked',
          `note archive ${archive} ${why}; only npm run docs:review:record -- --advance-baseline writes an archive`,
        ),
      );
    const expectedName = /^[0-9a-f]{40}$/.test(String(from))
      ? noteArchiveFile(from)
      : undefined;
    if (archive !== expectedName) {
      refuse(
        expectedName
          ? `is not named for the merge base's coverage baseline (${expectedName})`
          : 'is added, but the merge base has no coverage baseline to archive',
      );
      continue;
    }
    if (!to || to === from) {
      refuse(
        `is added by a change that does not advance coverageBaseline from ${from}`,
      );
      continue;
    }
    const atBaseline = new Set(listReviewNoteFilesAt(root, from));
    const expected = baseNotes.filter((file) => atBaseline.has(file));
    const missing = expected.filter((file) => !held.has(file));
    const extra = [...held.keys()].filter((file) => !expected.includes(file));
    if (missing.length || extra.length) {
      refuse(
        `must hold exactly the ${expected.length} loose note(s) the merge base had at baseline ${from}${
          missing.length ? `; missing ${missing.join(', ')}` : ''
        }${extra.length ? `; not eligible ${extra.join(', ')}` : ''}`,
      );
      continue;
    }
    const files = [...held.keys()];
    const atBase = blobs(mergeBase, files);
    const changed = files.filter(
      (file, index) => atBase[index] !== held.get(file),
    );
    if (changed.length) {
      refuse(
        `does not carry the exact merge-base bytes of ${changed.join(', ')}`,
      );
      continue;
    }
    for (const file of files) moved.add(file);
  }
  // Privacy redactions retain the original review context and every byte
  // outside recognized private hostnames. Reworded claims and removed inputs
  // cannot satisfy this exact transformation, nor can an edited archive.
  const workingHas = (file) =>
    blobCache ? blobCache.workingTree.has(file) : reader.exists(file);
  const removedNotes = baseNotes.filter(
    (file) => !workingHas(file) && !moved.has(file),
  );
  const atBase = blobs(mergeBase, removedNotes);
  for (const [index, file] of removedNotes.entries()) {
    const redacted = redactReviewNoteHosts(file, atBase[index]);
    if (
      redacted &&
      reader.exists(redacted.file) &&
      reader.read(redacted.file).toString('utf8') === redacted.text
    )
      moved.add(file);
  }
  const currentNotes = new Set(listReviewNoteFilesAt(root, 'HEAD'));
  for (const file of baseNotes)
    if (
      (!currentNotes.has(file) ||
        (!blobCache?.workingTree.has(file) && !existsSync(join(root, file)))) &&
      !moved.has(file)
    )
      problems.push(
        noteProblem(
          file,
          'note-removed',
          `note file ${file} exists at the merge base but is gone; notes are append-only; re-record instead (npm run docs:review:record -- <doc> --note "<what you checked>")`,
        ),
      );
  return problems;
}

const explanationCommit = (value) =>
  typeof value === 'string' && /^[a-f0-9]{40}$/.test(value) ? value : null;

// Allow repo coordinates, not prose, absolute paths or private endpoints.
// This uses the privacy vocabulary of public-docs-hygiene without importing
// its publication/build graph into the ordinary checker.
function explanationCoordinate(value) {
  if (
    typeof value !== 'string' ||
    !/^[a-zA-Z0-9_./#:@~-]+$/.test(value) ||
    value.startsWith('/') ||
    value.split('#')[0].includes(':') ||
    value.split('/').includes('..') ||
    /\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:internal|corp|local|lan|home\.arpa)(?![a-z0-9-]|\.[a-z0-9-])|(?:[a-z0-9-]+\.)?ts\.net)\b|\b(?:127|10|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d/i.test(
      value,
    ) ||
    /@[a-z0-9.-]+\.(?:com|net|org)\b/i.test(value) ||
    /(?:^|[^\da-f])(?:::1|(?:fc|fd)[\da-f]{2}:[\da-f:]*|fe[89ab][\da-f]:[\da-f:]*)(?=$|[^\da-f])/i.test(
      value,
    )
  )
    return '[redacted]';
  return value;
}

function explanationNote(note) {
  const name = typeof note.file === 'string' ? note.file.split('/').at(-1) : '';
  const noteId = /^\d{8}T\d{6}\.\d{3}Z-[a-f0-9]{12}\.json$/.test(name)
    ? name
    : null;
  const contextRevision = explanationCommit(note.revision);
  return { noteId, contextRevision, redacted: !noteId || !contextRevision };
}

/**
 * @typedef {ReturnType<typeof readReviewState>['ledger']['coverageBaseline']} DocumentationCoverageBaseline
 * @typedef {ReturnType<typeof explanationNote>} DocumentationExplanationNote
 */

/**
 * @typedef {object} DocumentationFreshnessProblem
 * @property {'review' | 'capture' | 'note'} kind
 * @property {string} path
 * @property {string[]} inputs
 * @property {string[]} changed
 * @property {string} rule
 * @property {string} [problem]
 */

/**
 * @typedef {object} DocumentationFreshnessPolicy
 * @property {'scoped' | 'advisory' | 'strict'} mode
 * @property {string} reason
 * @property {string} [base]
 * @property {string} [mergeBase]
 * @property {Set<string>} [changedPaths]
 * @property {Set<string>} [historyEntries]
 * @property {{ from: DocumentationCoverageBaseline, to: DocumentationCoverageBaseline }} [baselineChange]
 * @property {{ review: Set<string>, capture: Set<string> }} [changedEntries]
 * @property {'verified' | 'not-applicable' | 'NOT_VERIFIED'} [appendOnly]
 * @property {DocumentationFreshnessProblem[]} [sourceDrops]
 * @property {DocumentationFreshnessExplanation} [explanation]
 */

/**
 * @typedef {object} DocumentationFreshnessVisitFacts
 * @property {boolean | 'not-evaluated' | 'not-present'} coversInput
 * @property {boolean | 'not-evaluated'} dirtyBinding
 * @property {string | null} introduced
 * @property {'not-evaluated' | 'range-membership' | 'head-equality'} validityTest
 * @property {boolean | 'not-evaluated'} contextValid
 * @property {number | 'not-evaluated'} laterTouches
 * @property {number | 'not-evaluated'} comparatorVisits
 * @property {boolean | 'not-evaluated'} changedLater
 * @property {string | null} firstChangedCommit
 * @property {boolean | 'not-evaluated'} rangeMembershipAtRejection
 */

/**
 * @typedef {object} DocumentationFreshnessVisit
 * @property {number} addedOrdinal
 * @property {null | 'input-not-covered' | 'dirty-binding' | 'accepted-uncommitted-at-head' | 'later-input-change' | 'unintroduced-context-not-head' | 'context-outside-range' | 'accepted'} outcome
 * @property {DocumentationFreshnessVisitFacts} facts
 */

/**
 * @typedef {object} DocumentationFreshnessCoverageInput
 * @property {string} binding
 * @property {boolean} redacted
 * @property {boolean} covered
 * @property {number | null} acceptedAddedOrdinal
 * @property {DocumentationFreshnessVisit[]} visited
 * @property {'uncovered-no-added-note' | 'covered' | 'uncovered'} [status]
 * @property {{ startOrdinal: number, count: number, status: 'unevaluated-short-circuit' | 'none' }} [unvisitedAddedSuffix]
 */

/**
 * @typedef {DocumentationExplanationNote & {
 *   ordinal: number,
 *   excludedBy: ('merge-base' | 'base-branch')[],
 *   eligible: boolean
 * }} DocumentationFreshnessStoredCandidate
 */

/**
 * @typedef {object} DocumentationFreshnessCoverageEntry
 * @property {'review' | 'capture'} kind
 * @property {string} path
 * @property {boolean} redacted
 * @property {DocumentationFreshnessStoredCandidate[]} storedCandidates
 * @property {DocumentationFreshnessCoverageInput[]} inputs
 * @property {DocumentationExplanationNote[]} rejected
 */

/**
 * @typedef {object} DocumentationFreshnessExplanationProblem
 * @property {'review' | 'capture' | 'note' | 'baseline' | 'error'} kind
 * @property {string} path
 * @property {string[] | undefined} changed
 * @property {keyof typeof explanationRules | 'error'} rule
 * @property {'baseline' | 'compiled-staleness' | 'note-coverage' | 'append-only' | 'source-drop'} origin
 * @property {boolean} problemPresent
 * @property {boolean} redacted
 * @property {{
 *   code: keyof typeof explanationRules | 'error',
 *   summary: string,
 *   noteIds: string[],
 *   contextRevisions: string[],
 *   detailState: 'detail-redacted' | 'no-problem'
 * }} problem
 */

/**
 * @typedef {object} DocumentationFreshnessExplanation
 * @property {1} schemaVersion
 * @property {{
 *   selectedMode: 'scoped' | 'advisory' | 'strict' | null,
 *   effectiveMode: 'scoped' | 'advisory' | 'strict' | null,
 *   modeReason: string,
 *   head: {
 *     status: 'not-observed' | 'observed',
 *     commit: string | null,
 *     site: 'not-observed' | 'scoped-range-head-read'
 *   },
 *   declaredBase: {
 *     source: 'not-consulted' | 'STATION_DOCS_FRESHNESS_BASE' | 'STATION_CI_FAST_BASE' | 'default',
 *     display: string | null,
 *     redacted: boolean
 *   },
 *   resolvedBaseObservation: {
 *     status: 'not-read-for-mode-or-layout' | 'observed',
 *     commit: string | null,
 *     site: 'not-observed' | 'base-state-choice'
 *   },
 *   mergeBase: {
 *     status: 'not-computed' | 'observed',
 *     commit: string | null,
 *     site: 'not-observed' | 'collectDocumentationChanges'
 *   },
 *   baseLedgerRead: {
 *     source: 'not-read' | 'merge-base-state-reuse' | 'symbolic-base-read',
 *     knownCommit: string | null,
 *     atomicWithResolvedBaseObservation: false
 *   },
 *   atomicSnapshot: false
 * }} context
 * @property {{
 *   status: 'supplied-policy-unobserved' | 'not-applicable-mode-or-layout' | 'unavailable' | 'evaluated-scoped-v3',
 *   entries: DocumentationFreshnessCoverageEntry[]
 * }} coverage
 * @property {DocumentationFreshnessExplanationProblem[]} problems
 */

/**
 * @param {string} mode
 * @param {string} modeReason
 * @returns {DocumentationFreshnessExplanation}
 */
function freshnessExplanation(mode, modeReason) {
  return {
    schemaVersion: 1,
    context: {
      selectedMode: MODES.has(mode) ? mode : null,
      effectiveMode: MODES.has(mode) ? mode : null,
      modeReason,
      head: { status: 'not-observed', commit: null, site: 'not-observed' },
      declaredBase: { source: 'not-consulted', display: null, redacted: false },
      resolvedBaseObservation: {
        status: 'not-read-for-mode-or-layout',
        commit: null,
        site: 'not-observed',
      },
      mergeBase: { status: 'not-computed', commit: null, site: 'not-observed' },
      baseLedgerRead: {
        source: 'not-read',
        knownCommit: null,
        atomicWithResolvedBaseObservation: false,
      },
      atomicSnapshot: false,
    },
    coverage: {
      status:
        modeReason === 'supplied-policy'
          ? 'supplied-policy-unobserved'
          : 'not-applicable-mode-or-layout',
      entries: [],
    },
    problems: [],
  };
}

const explanationRules = {
  stale: 'Recorded inputs require review.',
  'record-removed': 'A removed record still owns changed sources.',
  'unreviewed-drop': 'Changed source citations were dropped without review.',
  'archive-changed': 'A retained note archive changed.',
  'archive-unbacked': 'An added archive lacks the required baseline backing.',
  'note-removed': 'An append-only note was removed.',
  'append-only-unverified': 'Append-only history could not be verified.',
  baseline: 'The coverage baseline advance was refused.',
};

function explanationProblem(entry, origin, coverage) {
  const path = explanationCoordinate(entry.path);
  const changed = entry.changed?.map(explanationCoordinate);
  const rule = Object.hasOwn(explanationRules, entry.rule)
    ? entry.rule
    : 'error';
  const kind = ['review', 'capture', 'note', 'baseline'].includes(entry.kind)
    ? entry.kind
    : 'error';
  const rejected =
    coverage?.entries.find((item) => item.kind === kind && item.path === path)
      ?.rejected ?? [];
  const problemPresent = Object.hasOwn(entry, 'problem');
  return {
    kind,
    path,
    changed,
    rule,
    origin,
    problemPresent,
    redacted:
      path !== entry.path ||
      changed?.some((item, index) => item !== entry.changed[index]) ||
      rule !== entry.rule,
    problem: {
      code: rule,
      summary:
        explanationRules[rule] ?? 'Documentation freshness reported a problem.',
      noteIds: rejected.map((note) => note.noteId).filter(Boolean),
      contextRevisions: rejected
        .map((note) => note.contextRevision)
        .filter(Boolean),
      detailState: problemPresent ? 'detail-redacted' : 'no-problem',
    },
  };
}

/**
 * Resolve the freshness policy for a checkout.
 * @param {{ root?: string, env?: NodeJS.ProcessEnv, ledger?: { records: any[] }, media?: { captures: any[] }, explain?: boolean }} [input]
 * @returns {DocumentationFreshnessPolicy}
 * `ledger` and `media` are the compiled working-tree state from
 * `readReviewState`; they are read when omitted.
 */
export function resolveDocumentationFreshness({
  root = process.cwd(),
  env = process.env,
  ledger,
  media,
  explain = false,
  blobCache = undefined,
} = {}) {
  const { mode, reason } = documentationFreshnessMode(env);
  const explanation = explain
    ? freshnessExplanation(
        mode,
        reason.startsWith(`${DOCS_FRESHNESS_MODE_ENV}=`)
          ? 'explicit-mode'
          : mode === 'advisory'
            ? 'non-pr-event'
            : 'default-local-or-pr',
      )
    : undefined;
  if (mode !== 'scoped')
    return { mode, reason, ...(explanation ? { explanation } : {}) };
  if (git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true') {
    if (explanation) {
      explanation.context.effectiveMode = 'advisory';
      explanation.context.modeReason = 'shallow-fallback';
    }
    return {
      mode: 'advisory',
      reason: 'shallow checkout: report review history, do not judge scope',
      ...(explanation ? { explanation } : {}),
    };
  }
  const base =
    env[DOCS_FRESHNESS_BASE_ENV] || env[CI_FAST_BASE_ENV] || 'origin/main';
  if (explanation)
    explanation.context.declaredBase = {
      source: env[DOCS_FRESHNESS_BASE_ENV]
        ? DOCS_FRESHNESS_BASE_ENV
        : env[CI_FAST_BASE_ENV]
          ? CI_FAST_BASE_ENV
          : 'default',
      display:
        base === 'origin/main' || explanationCommit(base) ? base : '[redacted]',
      redacted: base !== 'origin/main' && !explanationCommit(base),
    };
  if (base.startsWith('-'))
    throw new Error('Documentation freshness base must be a Git ref');
  let selection;
  try {
    selection = collectDocumentationChanges(root, base);
  } catch (error) {
    if (explanation) {
      explanation.context.effectiveMode = 'strict';
      explanation.context.modeReason = 'scope-unavailable';
      explanation.coverage.status = 'unavailable';
    }
    const detail = String(error?.stderr || error?.message || error)
      .trim()
      .split('\n')[0];
    const strictReason = `cannot compute this change's scope against ${base} (${detail}); every stale entry blocks. Set ${DOCS_FRESHNESS_BASE_ENV} to the change's base.`;
    // Only the version 3 layout has notes to protect.
    const layout = (ledger ?? readReviewState(root, { history: false }).ledger)
      ?.layoutVersion;
    if (layout !== 3)
      return {
        mode: 'strict',
        reason: strictReason,
        appendOnly: 'not-applicable',
        ...(explanation ? { explanation } : {}),
      };
    // Strict cannot see a deleted note, so without a merge base the
    // append-only guard is unverified. A PR must not pass on that.
    if (isPullRequestContext(env))
      return {
        mode: 'strict',
        reason: strictReason,
        appendOnly: 'NOT_VERIFIED',
        ...(explanation ? { explanation } : {}),
        sourceDrops: [
          {
            kind: 'note',
            path: NOTES_DIR,
            inputs: [],
            changed: [],
            rule: 'append-only-unverified',
            problem: `cannot verify that notes are append-only without a merge base against ${base} (${detail}); fetch the base history or set ${DOCS_FRESHNESS_BASE_ENV}`,
          },
        ],
      };
    return {
      mode: 'strict',
      reason: strictReason,
      appendOnly: 'NOT_VERIFIED',
      ...(explanation ? { explanation } : {}),
    };
  }
  const cache = blobCache ?? (ledger ? undefined : createReviewBlobCache());
  const current = ledger
    ? { ledger, media }
    : readReviewState(root, { history: false, blobCache: cache });
  const previous = readReviewStateAt(root, selection.mergeBase, {
    blobCache: cache,
  });
  const touchedReviewInputs = createReviewInputComparator(root);
  const reader = createLearningSourceReader(root);
  const changedPaths = new Set(selection.paths);
  const entries = {
    review: [byPath(previous.ledger?.records), byPath(current.ledger?.records)],
    capture: [
      byPath(previous.media?.captures),
      byPath(current.media?.captures),
    ],
  };
  const noteCoverage = [];
  const historyEntries = new Set();
  const dirty = new Set(
    git(root, ['diff', '--name-only', '-z', 'HEAD', '--'])
      .split('\0')
      .filter(Boolean),
  );
  const noteIntroductions = new Map();
  let noteIntroductionsLoaded = false;
  const noteIntroduction = (file) => {
    if (!noteIntroductionsLoaded) {
      let commit;
      for (const token of git(root, [
        'log',
        '--diff-merges=first-parent',
        '--no-renames',
        '--diff-filter=A',
        '-z',
        '--format=\u0001%H',
        '--name-only',
        `${selection.mergeBase}..HEAD`,
        '--',
        NOTES_DIR,
      ]).split('\0')) {
        const line = token.startsWith('\n') ? token.slice(1) : token;
        if (line.startsWith('\u0001')) commit = line.slice(1);
        else if (line && commit && !noteIntroductions.has(line))
          noteIntroductions.set(line, commit);
      }
      noteIntroductionsLoaded = true;
    }
    return noteIntroductions.get(file) ?? '';
  };
  const rangeCommits = new Set(
    git(root, ['rev-list', `${selection.mergeBase}..HEAD`])
      .trim()
      .split('\n')
      .filter(Boolean),
  );
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  if (explanation) {
    explanation.context.head = {
      status: 'observed',
      commit: explanationCommit(head),
      site: 'scoped-range-head-read',
    };
    explanation.context.mergeBase = {
      status: 'observed',
      commit: explanationCommit(selection.mergeBase),
      site: 'collectDocumentationChanges',
    };
  }
  // Committed release-versioning output (version bumps and generated changelog
  // sections from consumed notes) needs no note. A dirty input is re-added below.
  const release = releaseVersioningOutputsBetween(
    root,
    selection.mergeBase,
    head,
    nameStatus(root, selection.mergeBase, head),
  );
  const releaseOutput = (kind, entry, input) =>
    input === bindingFile(input) &&
    ((input !== entry.path && release.manifests.has(input)) ||
      (kind === 'review' &&
        input === entry.path &&
        entry.kind === 'historical' &&
        release.changelogs.has(input)));
  const docTextCache = new Map();
  const readDocText = (docPath) => {
    if (!docTextCache.has(docPath)) {
      try {
        docTextCache.set(
          docPath,
          reader.exists(docPath) ? reader.read(docPath).toString('utf8') : null,
        );
      } catch {
        docTextCache.set(docPath, null);
      }
    }
    return docTextCache.get(docPath);
  };
  const unpinnedTestInput = (kind, entry, input) =>
    kind === 'review' &&
    reader.exists(bindingFile(input)) &&
    isUnpinnedInternalTestInput(entry, input, () => readDocText(entry.path));
  // One log of the range, not one per note and input: each spawn costs more
  // than the walk on a busy host. Unlike a path-limited log this keeps commits
  // on simplified-away side branches, which only adds candidates to recheck.
  // --no-renames keeps a moved-away input's old path; -z keeps paths unquoted.
  let rangeTouches;
  const commitsTouching = (file) => {
    if (!rangeTouches) {
      rangeTouches = new Map();
      let commit;
      for (const token of git(root, [
        'log',
        '--no-merges',
        '--no-renames',
        '-z',
        '--format=\u0001%H',
        '--name-only',
        `${selection.mergeBase}..HEAD`,
        `^${base}`,
      ]).split('\0')) {
        // -z ends the format with NUL and starts the file list with a newline.
        const line = token.startsWith('\n') ? token.slice(1) : token;
        if (line.startsWith('\u0001')) commit = line.slice(1);
        else if (line && commit) {
          if (!rangeTouches.has(line)) rangeTouches.set(line, []);
          rangeTouches.get(line).push(commit);
        }
      }
    }
    return rangeTouches.get(file) ?? [];
  };
  const commitsAfter = new Map();
  const reachableAfter = (from) => {
    if (!commitsAfter.has(from))
      commitsAfter.set(
        from,
        new Set(
          git(root, ['rev-list', `${from}..HEAD`, `^${base}`])
            .trim()
            .split('\n')
            .filter(Boolean),
        ),
      );
    return commitsAfter.get(from);
  };
  const appendOnlyProblems = [];
  const layoutV3 = current.ledger?.layoutVersion === 3;
  if (layoutV3) {
    // Resolve a mutable base at the point it would be read; never cache the
    // result across resolver calls. Equal commits already share `previous`.
    const baseCommit =
      base === selection.mergeBase
        ? base
        : git(root, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
    const baseState =
      baseCommit === selection.mergeBase
        ? previous
        : readReviewStateAt(root, base, { blobCache: cache });
    if (explanation) {
      explanation.coverage.status = 'evaluated-scoped-v3';
      explanation.context.resolvedBaseObservation = {
        status: 'observed',
        commit: explanationCommit(baseCommit),
        site: 'base-state-choice',
      };
      explanation.context.baseLedgerRead = {
        source:
          baseCommit === selection.mergeBase
            ? 'merge-base-state-reuse'
            : 'symbolic-base-read',
        knownCommit:
          baseCommit === selection.mergeBase
            ? explanationCommit(selection.mergeBase)
            : null,
        atomicWithResolvedBaseObservation: false,
      };
    }
    appendOnlyProblems.push(
      ...appendOnlyNoteProblems(
        root,
        selection.mergeBase,
        {
          from: previous.ledger?.coverageBaseline,
          to: current.ledger?.coverageBaseline,
        },
        cache,
      ),
    );
    for (const [kind, [before, now]] of Object.entries(entries)) {
      const landed = byPath(
        kind === 'review'
          ? baseState.ledger?.records
          : baseState.media?.captures,
      );
      for (const [path, entry] of now) {
        historyEntries.add(path);
        const old = before.get(path);
        const dependencies = [
          ...new Set([...inputsFor(old), ...inputsFor(entry)]),
        ];
        const touched = touchedReviewInputs(
          dependencies,
          changedPaths,
          selection.mergeBase,
          head,
        ).filter(
          (input) =>
            !releaseOutput(kind, entry, input) &&
            !unpinnedTestInput(kind, entry, input),
        );
        // Working-tree edits are included even when HEAD still holds the old value.
        if (reviewDecisionChanged(old, entry) && !touched.includes(path))
          touched.push(path);
        for (const input of dependencies)
          if (
            dirty.has(bindingFile(input)) &&
            !touched.includes(input) &&
            !unpinnedTestInput(kind, entry, input)
          )
            touched.push(input);
        /** @type {DocumentationFreshnessCoverageEntry | undefined} */
        const entryExplanation = explanation
          ? {
              kind,
              path: explanationCoordinate(path),
              redacted: explanationCoordinate(path) !== path,
              storedCandidates: [],
              inputs: [],
              rejected: [],
            }
          : undefined;
        if (entryExplanation)
          explanation.coverage.entries.push(entryExplanation);
        const earlierOrigins = explanation ? new Map() : undefined;
        const oldNotes = old?.notes ?? [];
        const earlier = new Set(
          [...oldNotes, ...(landed.get(path)?.notes ?? [])].map(
            (note, index) => {
              if (earlierOrigins) {
                if (!earlierOrigins.has(note.file))
                  earlierOrigins.set(note.file, new Set());
                earlierOrigins
                  .get(note.file)
                  .add(index < oldNotes.length ? 'merge-base' : 'base-branch');
              }
              return note.file;
            },
          ),
        );
        const added = (entry.notes ?? []).filter((note, ordinal) => {
          const eligible = !earlier.has(note.file);
          if (entryExplanation)
            entryExplanation.storedCandidates.push({
              ordinal,
              ...explanationNote(note),
              excludedBy: [...(earlierOrigins.get(note.file) ?? [])],
              eligible,
            });
          return eligible;
        });
        const rewrittenNotes = new Map();
        const uncovered = touched.filter((input) => {
          /** @type {DocumentationFreshnessCoverageInput | undefined} */
          const inputExplanation = entryExplanation
            ? {
                binding: explanationCoordinate(input),
                redacted: explanationCoordinate(input) !== input,
                covered: false,
                acceptedAddedOrdinal: null,
                visited: [],
              }
            : undefined;
          if (inputExplanation) entryExplanation.inputs.push(inputExplanation);
          const covered = added.some((note, addedOrdinal) => {
            /** @type {DocumentationFreshnessVisit | undefined} */
            const observation = inputExplanation
              ? {
                  addedOrdinal,
                  outcome: null,
                  facts: {
                    coversInput: 'not-evaluated',
                    dirtyBinding: 'not-evaluated',
                    introduced: 'not-evaluated',
                    validityTest: 'not-evaluated',
                    contextValid: 'not-evaluated',
                    laterTouches: 'not-evaluated',
                    comparatorVisits: 'not-evaluated',
                    changedLater: 'not-evaluated',
                    firstChangedCommit: null,
                    rangeMembershipAtRejection: 'not-evaluated',
                  },
                }
              : undefined;
            if (observation) inputExplanation.visited.push(observation);
            const coversInput = note.inputs?.includes(input);
            if (observation)
              observation.facts.coversInput = coversInput ?? 'not-present';
            if (!coversInput) {
              if (observation) observation.outcome = 'input-not-covered';
              return false;
            }
            const dirtyBinding = dirty.has(bindingFile(input));
            if (observation) observation.facts.dirtyBinding = dirtyBinding;
            if (dirtyBinding) {
              if (observation) observation.outcome = 'dirty-binding';
              return false;
            }
            // Do not let an old note approve a later edit on this PR. Excluding
            // the base branch keeps another landed PR from invalidating this note.
            const introduced = noteIntroduction(note.file);
            const validRevision = introduced
              ? rangeCommits.has(note.revision)
              : note.revision === head;
            if (observation) {
              observation.facts.introduced = explanationCommit(introduced);
              observation.facts.validityTest = introduced
                ? 'range-membership'
                : 'head-equality';
              observation.facts.contextValid = validRevision;
            }
            if (!introduced && validRevision) {
              if (observation) {
                observation.outcome = 'accepted-uncommitted-at-head';
                inputExplanation.acceptedAddedOrdinal = addedOrdinal;
              }
              return true;
            }
            const after = reachableAfter(introduced || head);
            const later = commitsTouching(bindingFile(input)).filter((commit) =>
              after.has(commit),
            );
            if (observation) {
              observation.facts.laterTouches = later.length;
              observation.facts.comparatorVisits = 0;
            }
            const changedLater = later.some((commit) => {
              const changes = touchedReviewInputs(
                [input],
                new Set([bindingFile(input)]),
                `${commit}^`,
                commit,
              ).length;
              if (observation) {
                observation.facts.comparatorVisits += 1;
                if (changes)
                  observation.facts.firstChangedCommit =
                    explanationCommit(commit);
              }
              return changes;
            });
            if (observation) observation.facts.changedLater = changedLater;
            if (changedLater) {
              if (observation) observation.outcome = 'later-input-change';
              return false;
            }
            if (!validRevision) {
              const inRange = rangeCommits.has(note.revision);
              if (observation) {
                observation.facts.rangeMembershipAtRejection = inRange;
                observation.outcome = inRange
                  ? 'unintroduced-context-not-head'
                  : 'context-outside-range';
              }
              if (!inRange) {
                if (!rewrittenNotes.has(note.file))
                  rewrittenNotes.set(note.file, { note, inputs: new Set() });
                rewrittenNotes.get(note.file).inputs.add(input);
              }
              return false;
            }
            if (observation) {
              observation.outcome = 'accepted';
              inputExplanation.acceptedAddedOrdinal = addedOrdinal;
            }
            return true;
          });
          if (inputExplanation) {
            inputExplanation.covered = covered;
            inputExplanation.status = !added.length
              ? 'uncovered-no-added-note'
              : covered
                ? 'covered'
                : 'uncovered';
            inputExplanation.unvisitedAddedSuffix = {
              startOrdinal: inputExplanation.visited.length,
              count: added.length - inputExplanation.visited.length,
              status:
                added.length > inputExplanation.visited.length
                  ? 'unevaluated-short-circuit'
                  : 'none',
            };
          }
          return !covered;
        });
        const rejected = [...rewrittenNotes.values()]
          .filter(({ inputs }) => uncovered.some((input) => inputs.has(input)))
          .map(({ note }) => note);
        if (entryExplanation)
          entryExplanation.rejected = rejected.map(explanationNote);
        if (uncovered.length)
          noteCoverage.push({
            kind,
            path,
            inputs: dependencies,
            changed: uncovered,
            rule: 'stale',
            ...(rejected.length
              ? {
                  problem: `note revision outside this change's range: ${rejected.map((note) => `${note.file} (revision ${note.revision})`).join(', ')}; history was rewritten after recording (or the note came from another history). Re-record with npm run docs:review:record -- ${path} --note "<what you checked>".`,
                }
              : {}),
          });
      }
    }
  }
  return {
    mode,
    reason: `${reason} (base ${base}, merge base ${selection.mergeBase})`,
    base,
    mergeBase: selection.mergeBase,
    changedPaths,
    historyEntries,
    // Judged in checkDocumentationFreshness: the check replays Git history.
    baselineChange:
      previous.ledger?.coverageBaseline !== current.ledger?.coverageBaseline
        ? {
            from: previous.ledger?.coverageBaseline,
            to: current.ledger?.coverageBaseline,
          }
        : undefined,
    changedEntries: {
      review: changedEntries(...entries.review),
      capture: changedEntries(...entries.capture),
    },
    appendOnly: layoutV3 ? 'verified' : 'not-applicable',
    sourceDrops: [
      ...appendOnlyProblems,
      ...noteCoverage,
      ...Object.entries(entries).flatMap(([kind, [before, now]]) =>
        unreviewedSourceDrops(kind, before, now, changedPaths, (path) =>
          reader.exists(path),
        ),
      ),
    ],
    ...(explanation ? { explanation } : {}),
  };
}

/** `git diff --name-status` between two commits, renames split. */
function nameStatus(root, from, to) {
  const tokens = git(root, [
    'diff',
    '--no-renames',
    '--name-status',
    '-z',
    from,
    to,
    '--',
  ])
    .split('\0')
    .filter(Boolean);
  const changes = [];
  for (let index = 0; index + 1 < tokens.length; index += 2)
    changes.push({ status: tokens[index], file: tokens[index + 1] });
  return changes;
}

const inputsFor = (entry) =>
  entry ? [entry.path, ...entry.sources.map((source) => source.path)] : [];

/**
 * The single decision: does this stale entry block under `policy`?
 * @param {{ mode: string, changedPaths?: Set<string>, changedEntries?: Record<string, Set<string>> }} policy
 * @param {{ kind: 'review' | 'capture', path: string, inputs: string[] }} entry
 */
export function freshnessBlocks(policy, { kind, path, inputs }) {
  if (policy.mode === 'strict') return true;
  if (policy.mode === 'advisory') return false;
  if (policy.mode !== 'scoped')
    throw new Error(`Unknown documentation freshness mode: ${policy.mode}`);
  if (policy.historyEntries?.has(path)) return false;
  return (
    Boolean(policy.changedEntries?.[kind]?.has(path)) ||
    policy.changedPaths.has(path) ||
    inputs.some((input) => policy.changedPaths.has(bindingFile(input)))
  );
}

/** Adapts a policy to the `requireFresh` option of the review and media compilers. */
export function freshnessRequirement(policy, kind) {
  return ({ path, inputs }) => freshnessBlocks(policy, { kind, path, inputs });
}

export function formatFreshnessAdvisory(policy, advisories) {
  if (!advisories.length) return '';
  return [
    `Documentation freshness (${policy.mode}): ${advisories.length} stale entries outside this change's scope are advisory; the Nightly freshness sweep tracks them.`,
    ...advisories.map(
      (entry) =>
        `  ${entry.kind} ${entry.path}; changed: ${entry.changed.join(', ')}`,
    ),
  ].join('\n');
}

/**
 * Tracked paths plus a reader that returns the same bytes for every read of a
 * path, so digests and validation see one snapshot.
 * @param {string} root
 */
export function createRepositorySnapshot(root) {
  const reader = createLearningSourceReader(root);
  const tracked = new Set(
    git(root, ['ls-files', '-z']).split('\0').filter(Boolean),
  );
  const captured = new Map();
  const read = async (file) => {
    if (!captured.has(file)) captured.set(file, reader.read(file));
    return captured.get(file);
  };
  const checked = new Set();
  const checkFile = async (file) => {
    if (captured.has(file) || checked.has(file)) return;
    reader.checkFile(file);
    checked.add(file);
  };
  return { tracked, read, checkFile };
}

/**
 * Check every recorded review and capture in a checkout under one policy.
 * Returns the blocking and advisory stale entries; throws only through
 * `assertDocumentationFresh`, so callers can report all of them at once.
 * @param {{ root?: string, env?: NodeJS.ProcessEnv, policy?: ReturnType<typeof resolveDocumentationFreshness>, explain?: boolean }} [input]
 */
export async function checkDocumentationFreshness({
  root = process.cwd(),
  env = process.env,
  policy,
  explain = false,
} = {}) {
  const { tracked, read, checkFile } = createRepositorySnapshot(root);
  const blobCache = createReviewBlobCache();
  let { ledger, media } = readReviewState(root, {
    history: false,
    blobCache,
  });
  const resolved =
    policy ??
    resolveDocumentationFreshness({
      root,
      env,
      ledger,
      media,
      explain,
      blobCache,
    });
  if (resolved.mode !== 'scoped')
    ({ ledger, media } = withReviewHistory(root, { ledger, media }));
  if (resolved.mode === 'strict' && ledger.historyUnavailable)
    throw new Error(
      `Strict documentation freshness cannot judge freshness. ${ledger.historyUnavailable}`,
    );
  const documents = new Map();
  for (const file of tracked)
    if (/\.(md|mdx|markdown)$/i.test(file))
      documents.set(
        file,
        createHash('sha256')
          .update(await read(file))
          .digest('hex'),
      );
  // A document or source that is no longer tracked is a stale input, not a
  // malformed ledger: the policy decides, so the queue never fails on a file
  // another PR removed, while a PR's own deletion is in its scope.
  const reviews = await compileDocumentationReviews(
    ledger,
    documents,
    tracked,
    read,
    { reportMissing: true, checkSource: checkFile },
  );
  const captures = media
    ? await compileLearningMedia(media, tracked, read, { reportMissing: true })
    : new Map();
  const stale = [
    ...[...reviews.values()]
      .filter((review) => review.changed.length)
      .map((review) => ({
        kind: 'review',
        path: review.path,
        inputs: reviewInputs(review),
        changed: review.changed,
        rule: 'stale',
      })),
    ...[...captures.values()]
      .filter((capture) => capture.changed.length)
      .map((capture) => ({
        kind: 'capture',
        path: capture.path,
        inputs: captureInputs(capture),
        changed: capture.changed,
        rule: 'stale',
      })),
  ];
  const baselineProblem =
    resolved.mode === 'scoped' && resolved.baselineChange
      ? await baselineAdvanceProblem(
          root,
          resolved.baselineChange,
          resolved.mergeBase,
        )
      : undefined;
  const blocking = [
    ...stale.filter((entry) => freshnessBlocks(resolved, entry)),
    ...(resolved.sourceDrops ?? []),
    ...(baselineProblem ? [baselineProblem] : []),
  ];
  const advisory = stale.filter(
    (entry) =>
      !blocking.some(
        (problem) => problem.kind === entry.kind && problem.path === entry.path,
      ),
  );
  const explanation = explain
    ? policy
      ? freshnessExplanation(resolved.mode, 'supplied-policy')
      : resolved.explanation
    : undefined;
  if (explanation)
    explanation.problems = [...blocking, ...advisory].map((entry) =>
      explanationProblem(
        entry,
        entry === baselineProblem
          ? 'baseline'
          : stale.includes(entry)
            ? 'compiled-staleness'
            : entry.rule === 'stale'
              ? 'note-coverage'
              : entry.kind === 'note'
                ? 'append-only'
                : 'source-drop',
        explanation.coverage,
      ),
    );
  return {
    policy: resolved,
    reviews,
    captures,
    blocking,
    historyUnavailable: ledger.historyUnavailable,
    advisory,
    ...(explanation ? { explanation } : {}),
  };
}

/**
 * A PR that changes `coverageBaseline` may only move it to a commit reachable
 * from its merge base at which strict freshness passes: the same rule
 * `docs:review:record -- --advance-baseline` enforces, so a hand edit cannot
 * skip an uncovered main commit. Returns a blocking entry, or undefined.
 */
async function baselineAdvanceProblem(root, { from, to }, mergeBase) {
  const fail = (problem) => ({
    kind: 'baseline',
    path: REVIEW_LEDGER_INDEX,
    rule: 'baseline',
    problem: `${problem} Move the baseline only with npm run docs:review:record -- --advance-baseline on a clean checkout of main, then commit the index.`,
  });
  const label = `coverageBaseline ${String(from)} -> ${String(to)}`;
  if (!/^[0-9a-f]{40}$/.test(String(to)))
    return fail(`${label}: not a commit id.`);
  try {
    git(root, ['merge-base', '--is-ancestor', to, mergeBase]);
  } catch {
    return fail(
      `${label}: the new baseline is not reachable from this change's merge base.`,
    );
  }
  const dir = mkdtempSync(join(tmpdir(), 'station-baseline-'));
  try {
    git(root, ['worktree', 'add', '--detach', '--quiet', dir, to]);
    assertDocumentationFresh(
      await checkDocumentationFreshness({
        root: dir,
        env: { STATION_DOCS_FRESHNESS: 'strict' },
      }),
    );
  } catch (error) {
    return fail(
      `${label}: strict freshness does not pass at the new baseline (${String(
        error?.message ?? error,
      )
        .split('\n')
        .slice(0, 4)
        .join('; ')}).`,
    );
  } finally {
    try {
      git(root, ['worktree', 'remove', '--force', dir]);
    } catch {
      rmSync(dir, { recursive: true, force: true });
      try {
        git(root, ['worktree', 'prune']);
      } catch {}
    }
  }
  return undefined;
}

export function assertDocumentationFresh(result) {
  if (!result.blocking.length) return;
  throw new Error(
    [
      `Documentation review needs refresh (${result.policy.mode}: ${result.policy.reason}):`,
      ...result.blocking.map(
        (entry) =>
          `  ${entry.kind} ${entry.path}; ${entry.problem ?? `changed: ${entry.changed.join(', ')}`}`,
      ),
      'Review the changed claims, then record them with npm run docs:review:record -- <path> --note "<what you checked>". After checking every page that cites one changed source, npm run docs:review:record -- --input <source> --note "<what you checked>" records that note for each of them; an edited document or record still needs its own note.',
    ].join('\n'),
  );
}
