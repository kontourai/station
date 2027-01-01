import { createHash } from 'node:crypto';
import { execFileSyncBounded } from './bounded-capture.mjs';
import { createLearningSourceReader } from './learning-source-reader.mjs';
import { releaseVersioningOutputsBetween } from './release-versioning-review.mjs';
import { bindingDigest, bindingFile } from './review-binding.mjs';
import { readGitObjects } from './review-git.mjs';
import {
  isNoteArchiveFile,
  REVIEW_LEDGER_DIR,
  REVIEW_NOTES_DIR,
} from './review-ledger-paths.mjs';
import { redactReviewNoteHosts } from './review-note-privacy.mjs';

function git(root, args) {
  return execFileSyncBounded('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const entries = (state) => [
  ...(state.ledger?.records ?? []),
  ...(state.media?.captures ?? []),
];
const inputs = (entry) => [
  entry.path,
  ...entry.sources.map((source) => source.path),
];
const notes = (entry) => entry?.notes ?? [];
// A note archive (#3394) holds notes added at or before an earlier baseline;
// adding one moves old notes, it never records a review in this range.
const addedNote = (status, file) =>
  status === 'A' &&
  file.startsWith(REVIEW_NOTES_DIR) &&
  !isNoteArchiveFile(file);

// A renamed privacy redaction retains its original review introduction. Only
// the exact same transformation accepted by append-only validation qualifies.
function noteRedactions(changes, before) {
  const redacted = new Map();
  for (const { status, file } of changes) {
    if (status !== 'D' || !addedNote('A', file)) continue;
    const original = before(file);
    if (original === undefined) continue;
    const replacement = redactReviewNoteHosts(file, original);
    if (replacement) redacted.set(replacement.file, replacement.text);
  }
  return redacted;
}

const INTERNAL_TEST_SOURCE_PATTERN =
  /(?:^|\/)(?:__tests__|__test-utils__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|^tests\/.+\.(?:[cm]?[jt]sx?|mjs|cjs)$/i;

/**
 * Whether a repo-relative source file is an internal test or test-utility
 * file. Editing a test file alone does not alter documented behavior unless
 * the document itself explicitly references that test file.
 *
 * @param {string} filePath
 */
export function isInternalTestSourcePath(filePath) {
  const normalized = String(filePath).replaceAll('\\', '/');
  return INTERNAL_TEST_SOURCE_PATTERN.test(normalized);
}

/**
 * Whether `input` on a documentation review entry is an unpinned internal
 * test file that should not force boilerplate review notes when edited.
 *
 * Never exempts:
 * - the reviewed document itself (`input === entry.path`),
 * - JSON/YAML value pointer bindings (`input !== bindingFile(input)`),
 * - test files explicitly mentioned (by path or filename) in the document text,
 * - or entries whose document text cannot be read (fail closed).
 *
 * @param {{ path: string }} entry
 * @param {string} input
 * @param {() => string | null} readDocumentText
 */
export function isUnpinnedInternalTestInput(entry, input, readDocumentText) {
  if (!entry || input === entry.path) return false;
  const file = bindingFile(input);
  if (input !== file) return false;
  if (!isInternalTestSourcePath(file)) return false;
  const docText = readDocumentText();
  if (typeof docText !== 'string') return false;
  const base = file.split('/').at(-1) ?? '';
  if (docText.includes(file) || (base && docText.includes(base))) {
    return false;
  }
  return true;
}

/** Compare human decisions across layouts, ignoring old derived bindings. */
export function reviewDecisionChanged(before, after) {
  const decision = (entry) =>
    entry &&
    JSON.stringify([
      entry.path,
      entry.kind,
      entry.state,
      entry.summary,
      entry.limits,
      entry.sources.map((source) => source.path).sort(),
      [...new Set(entry.declaredChecks ?? entry.checks ?? [])].sort(),
      entry.alt,
      entry.caption,
      entry.scenario,
      entry.evidence,
      entry.digest,
      entry.capturedRevision,
      entry.documents,
    ]);
  return decision(before) !== decision(after);
}

/** Compare cited values within one resolver; mutable refs are always reread. */
export function createReviewInputComparator(root) {
  const blobs = new Map();
  const identities = new Map();
  const digests = new Map();
  const immutable = (spec) => /^[a-f0-9]{40}(?:\^(?:[1-9]\d*)?)?:/.test(spec);
  const digest = (input, spec, bytes) => {
    if (bytes === undefined) return undefined;
    let identity = immutable(spec) ? identities.get(spec) : undefined;
    if (identity === undefined) {
      identity = createHash('sha256').update(bytes).digest('hex');
      if (immutable(spec)) identities.set(spec, identity);
    }
    let selectors = digests.get(identity);
    if (!selectors) {
      selectors = new Map();
      digests.set(identity, selectors);
    }
    if (!selectors.has(input))
      selectors.set(input, bindingDigest(input, bytes));
    return selectors.get(input);
  };
  return (paths, changedPaths, before, after) => {
    const candidates = paths.filter((input) =>
      changedPaths.has(bindingFile(input)),
    );
    const values = candidates.filter((input) => input !== bindingFile(input));
    const specs = values.flatMap((input) => [
      `${before}:${bindingFile(input)}`,
      `${after}:${bindingFile(input)}`,
    ]);
    const missing = [
      ...new Set(specs.filter((spec) => !immutable(spec) || !blobs.has(spec))),
    ];
    const observed = new Map(
      readGitObjects(root, missing).map((bytes, index) => {
        const spec = missing[index];
        if (immutable(spec)) blobs.set(spec, bytes);
        return [spec, bytes];
      }),
    );
    const objects = specs.map((spec) =>
      immutable(spec) ? blobs.get(spec) : observed.get(spec),
    );
    const changedValues = new Set(
      values.filter((input, index) => {
        const beforeDigest = digest(
          input,
          specs[index * 2],
          objects[index * 2],
        );
        const afterDigest = digest(
          input,
          specs[index * 2 + 1],
          objects[index * 2 + 1],
        );
        return (
          beforeDigest === undefined ||
          afterDigest === undefined ||
          beforeDigest !== afterDigest
        );
      }),
    );
    // Callers append decision/dirty paths, so each comparison owns its array.
    return candidates.filter(
      (input) => input === bindingFile(input) || changedValues.has(input),
    );
  };
}

/** One stream of landing units; callers choose the range, never one log per commit. */
function landingChanges(root, range) {
  const tokens = git(root, [
    'log',
    '--first-parent',
    '--reverse',
    '--format=%x00COMMIT:%H',
    '--name-status',
    '-z',
    '--diff-merges=first-parent',
    '--no-renames',
    range,
  ]).split('\0');
  const commits = [];
  let current;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index].trim();
    if (token.startsWith('COMMIT:')) {
      current = { revision: token.slice(7), changes: [] };
      commits.push(current);
    } else if (/^[AMDT]$/.test(token) && current) {
      current.changes.push({ status: token, file: tokens[++index] });
    }
  }
  return commits;
}

/**
 * Use HEAD's dependency lists throughout history. Removed citations stop tracking
 * old changes; new citations can expose old changes. Scoped checks separately
 * compare both ends of the PR and retain source-drop protection.
 * @param {string} root
 * @param {any} state compiled review state
 * @param {() => Set<string>} committedNotes every note committed at HEAD,
 * loose or archived, by note file name
 */
export function deriveReviewHistory(root, state, committedNotes) {
  const baseline = state.ledger.coverageBaseline;
  const current = entries(state).filter(
    (entry) => entry.historyChanges !== undefined,
  );
  let commits;
  try {
    if (git(root, ['rev-parse', '--is-shallow-repository']) === 'true')
      throw new Error('shallow checkout');
    if (!baseline || !/^[a-f0-9]{40}$/.test(baseline))
      throw new Error('missing or invalid coverage baseline');
    git(root, ['merge-base', '--is-ancestor', baseline, 'HEAD']);
    commits = landingChanges(root, `${baseline}..HEAD`);
  } catch (error) {
    state.ledger.historyUnavailable = `Review history unavailable: ${String(error.message).split('\n')[0]}. Fetch full history and restore a reachable coverage baseline before judging freshness.`;
    for (const entry of current)
      entry.historyUnavailable = state.ledger.historyUnavailable;
    return;
  }
  const capturePaths = new Set(
    (state.media?.captures ?? []).map((entry) => entry.path),
  );
  const recordPath = (entry) =>
    `${REVIEW_LEDGER_DIR}/${capturePaths.has(entry.path) ? 'captures' : 'records'}/${entry.path}.json`;
  const owned = new Map(current.map((entry) => [recordPath(entry), entry]));
  const pointers = [
    ...new Set(
      current.flatMap(inputs).filter((input) => input !== bindingFile(input)),
    ),
  ];
  const committedNoteFiles = committedNotes();
  const dirty = new Set(
    git(root, ['diff', '--no-renames', '--name-only', '-z', 'HEAD', '--'])
      .split('\0')
      .filter(Boolean),
  );
  const reader = createLearningSourceReader(root);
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
  const unpinnedTestInput = (entry, input) =>
    !capturePaths.has(entry.path) &&
    reader.exists(bindingFile(input)) &&
    isUnpinnedInternalTestInput(entry, input, () => readDocText(entry.path));
  const workingNoteChanges = [
    ...[...dirty]
      .filter((file) => committedNoteFiles.has(file) && !reader.exists(file))
      .map((file) => ({ status: 'D', file })),
    ...[
      ...new Set(
        current
          .flatMap(notes)
          .filter((note) => !committedNoteFiles.has(note.file))
          .map((note) => note.file),
      ),
    ].map((file) => ({ status: 'A', file })),
  ];
  const specs = new Set([
    'HEAD:docs/learn/media.json',
    ...workingNoteChanges
      .filter(({ status }) => status === 'D')
      .map(({ file }) => `HEAD:${file}`),
    ...current.map((entry) => `HEAD:${recordPath(entry)}`),
  ]);
  for (const commit of commits) {
    const changed = new Set(commit.changes.map(({ file }) => file));
    if (changed.has('docs/learn/media.json')) {
      specs.add(`${commit.revision}^1:docs/learn/media.json`);
      specs.add(`${commit.revision}:docs/learn/media.json`);
    }
    for (const { status, file } of commit.changes) {
      if (addedNote(status, file)) specs.add(`${commit.revision}:${file}`);
      if (status === 'D' && addedNote('A', file))
        specs.add(`${commit.revision}^1:${file}`);
      if (owned.has(file)) {
        specs.add(`${commit.revision}^1:${file}`);
        specs.add(`${commit.revision}:${file}`);
      }
    }
    for (const input of pointers)
      if (changed.has(bindingFile(input))) {
        specs.add(`${commit.revision}^1:${bindingFile(input)}`);
        specs.add(`${commit.revision}:${bindingFile(input)}`);
      }
  }
  const requested = [...specs];
  const blobs = new Map(
    readGitObjects(root, requested).map((bytes, index) => [
      requested[index],
      bytes,
    ]),
  );
  // These blobs are immutable for this replay; selectors still include format
  // and the full pointer, and an absent digest remains a changed input.
  const blobIdentities = new Map();
  const valueDigests = new Map();
  const digest = (input, spec) => {
    if (!blobIdentities.has(spec))
      blobIdentities.set(
        spec,
        createHash('sha256').update(blobs.get(spec)).digest('hex'),
      );
    const identity = blobIdentities.get(spec);
    let selectors = valueDigests.get(identity);
    if (!selectors) {
      selectors = new Map();
      valueDigests.set(identity, selectors);
    }
    if (!selectors.has(input))
      selectors.set(input, bindingDigest(input, blobs.get(spec)));
    return selectors.get(input);
  };
  // Resolve each file's value bindings together so the bounded parser cache
  // does not repeatedly parse one YAML blob while replaying other entries.
  const pointersByFile = new Map();
  for (const input of pointers) {
    const file = bindingFile(input);
    const grouped = pointersByFile.get(file) ?? [];
    grouped.push(input);
    pointersByFile.set(file, grouped);
  }
  for (const commit of commits)
    for (const { file } of commit.changes) {
      const grouped = pointersByFile.get(file);
      if (!grouped) continue;
      const specs = [
        `${commit.revision}^1:${file}`,
        `${commit.revision}:${file}`,
      ];
      if (specs.some((spec) => blobs.get(spec) === undefined)) continue;
      for (const spec of specs)
        for (const input of grouped) digest(input, spec);
    }
  const json = (spec) =>
    blobs.get(spec) === undefined
      ? undefined
      : JSON.parse(blobs.get(spec).toString('utf8'));
  const captureMetadata = (ref, file) =>
    json(`${ref}:docs/learn/media.json`)?.captures.find(
      (capture) => capture.path === file,
    );
  const decision = (data) =>
    data && {
      ...data,
      sources: data.sources.map((source) =>
        typeof source === 'string' ? { path: source } : source,
      ),
    };
  const deletedNoteBytes = new Map();
  for (const commit of commits)
    for (const { status, file } of commit.changes)
      if (status === 'D' && addedNote('A', file))
        deletedNoteBytes.set(
          file,
          blobs.get(`${commit.revision}^1:${file}`)?.toString('utf8'),
        );
  // Include uncommitted deletions before replay: the replacement may have
  // been committed first, but it still records the original review only.
  const historicalRedactions = new Map([
    ...noteRedactions(
      [...deletedNoteBytes.keys()].map((file) => ({ status: 'D', file })),
      (file) => deletedNoteBytes.get(file),
    ),
    ...noteRedactions(workingNoteChanges, (file) =>
      blobs.get(`HEAD:${file}`)?.toString('utf8'),
    ),
  ]);
  const pending = new Map(current.map((entry) => [entry.path, new Set()]));
  for (const commit of commits) {
    const changed = new Set(commit.changes.map(({ file }) => file));
    // The same release-versioning contract the scoped check applies: a landed
    // version bump or generated changelog section leaves no review gap.
    const release = releaseVersioningOutputsBetween(
      root,
      `${commit.revision}^1`,
      commit.revision,
      commit.changes,
    );
    for (const entry of current) {
      const outstanding = pending.get(entry.path);
      for (const input of inputs(entry)) {
        const file = bindingFile(input);
        if (!changed.has(file)) continue;
        if (
          input === file &&
          ((input !== entry.path && release.manifests.has(file)) ||
            (input === entry.path &&
              !capturePaths.has(entry.path) &&
              entry.kind === 'historical' &&
              release.changelogs.has(file)))
        )
          continue;
        if (unpinnedTestInput(entry, input)) continue;
        const a = blobs.get(`${commit.revision}^1:${file}`);
        const b = blobs.get(`${commit.revision}:${file}`);
        if (
          input === file ||
          a === undefined ||
          b === undefined ||
          digest(input, `${commit.revision}^1:${file}`) !==
            digest(input, `${commit.revision}:${file}`)
        )
          outstanding.add(input);
      }
      if (
        capturePaths.has(entry.path) &&
        changed.has('docs/learn/media.json')
      ) {
        const a = captureMetadata(`${commit.revision}^1`, entry.path);
        const b = captureMetadata(commit.revision, entry.path);
        if (JSON.stringify(a) !== JSON.stringify(b))
          outstanding.add(entry.path);
      }
      const file = recordPath(entry);
      if (
        changed.has(file) &&
        reviewDecisionChanged(
          decision(json(`${commit.revision}^1:${file}`)),
          decision(json(`${commit.revision}:${file}`)),
        )
      )
        outstanding.add(entry.path);
    }
    for (const { status, file } of commit.changes) {
      if (
        !addedNote(status, file) ||
        historicalRedactions.get(file) ===
          blobs.get(`${commit.revision}:${file}`)?.toString('utf8')
      )
        continue;
      for (const note of json(`${commit.revision}:${file}`).notes)
        for (const input of note.inputs ?? [])
          pending.get(note.path)?.delete(input);
    }
  }
  // Only a note not yet committed may cover a working-tree edit; an archived
  // note is committed even though no loose file carries its name.
  const redactedWorking = new Map([
    ...historicalRedactions,
    ...noteRedactions(workingNoteChanges, (file) =>
      blobs.get(`HEAD:${file}`)?.toString('utf8'),
    ),
  ]);
  for (const entry of current) {
    const outstanding = pending.get(entry.path);
    const committed = decision(json(`HEAD:${recordPath(entry)}`));
    if (
      reviewDecisionChanged(
        capturePaths.has(entry.path) && committed
          ? { ...captureMetadata('HEAD', entry.path), ...committed }
          : committed,
        entry,
      )
    )
      outstanding.add(entry.path);
    for (const note of notes(entry).filter(
      (note) =>
        !committedNoteFiles.has(note.file) &&
        (!redactedWorking.has(note.file) ||
          reader.read(note.file).toString('utf8') !==
            redactedWorking.get(note.file)),
    ))
      for (const input of note.inputs ?? []) outstanding.delete(input);
    for (const input of inputs(entry))
      if (dirty.has(bindingFile(input)) && !unpinnedTestInput(entry, input))
        outstanding.add(input);
    entry.historyChanges = [...outstanding].sort();
    entry.reviewBaseline = baseline;
  }
}
