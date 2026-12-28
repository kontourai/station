#!/usr/bin/env node
/**
 * Deploy ledger appender (archive#4572).
 *
 * Appends one entry to docs/reference/deploy-ledger.json (array, newest
 * first) and regenerates docs/reference/deploy-ledger.md from the JSON, so
 * the rendered view is always a pure function of the ledger — regenerating
 * twice writes identical bytes. The same entries project
 * docs/user/whats-new.md through renderWhatsNewMarkdown.
 * scripts/whats-new-page.mjs checks that projection byte for byte.
 * renderLedgerMarkdown's output stays the bytes the generated review compares.
 *
 * The ledger answers the owner's question — "on this date, this version was
 * deployed, so how out of date am I?" — and its honesty rules are strict:
 *
 * - The entry's SHA is PASSED IN from the workflow's own decided ship SHA
 *   (`steps.decide.outputs.head_sha` in nightly.yml, `needs.*.outputs.sha` in
 *   the release flows). This script never runs `git rev-parse` to "find" a
 *   SHA: a gate or ledger on a different SHA than the one that shipped is a
 *   lie, and that mistake is exactly what archive#4572 closes.
 * - Every field is validated (timestamp not in the future beyond clock skew,
 *   channel from the closed list, version over a strict charset, sha 40
 *   lowercase hex, https run URL, non-empty artifacts and gate sentence);
 *   anything malformed fails loud (exit 1), because a workflow that cannot
 *   record its ship must be red, not green-with-a-gap.
 * - Fields the caller cannot verify may be null (the historical seed uses
 *   this), but never invented.
 *
 * The changelog slice embedded in each entry is derived by
 * scripts/deploy-changelog.mjs between the previous same-channel ship SHA and
 * the new SHA. Only the FIRST entry of a same-sha batch carries that slice;
 * same-sha companions (a multi-package npm publish writes several entries at
 * one SHA) get an omission note referencing the batch leader, because there
 * are no commits between them. This script never commits or pushes: the
 * bounded-retry commit-back lives in scripts/lib/deploy-ledger-commit.mjs
 * (checked-in text, pinned by tests), called by the workflows visibly.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHANGELOG_GROUP_ORDER,
  deriveChangelogSlice,
} from './deploy-changelog.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

export const DEPLOY_LEDGER_CHANNELS = Object.freeze([
  'nightly-android',
  'nightly-npm',
  'nightly-desktop',
  'stable-desktop',
  'stable-npm',
]);

export const DEPLOY_LEDGER_JSON_PATH = 'docs/reference/deploy-ledger.json';
export const DEPLOY_LEDGER_MD_PATH = 'docs/reference/deploy-ledger.md';
export const WHATS_NEW_MD_PATH = 'docs/user/whats-new.md';
export const WHATS_NEW_SLICE_LIMIT = 8;

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const HTTPS_URL_PATTERN = /^https:\/\/\S+$/;

function validArtifactBuiltAt(value) {
  if (typeof value !== 'string' || !TIMESTAMP_PATTERN.test(value)) return false;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z');
  return new Date(parsed).toISOString() === canonical;
}

function readArtifactManifest(path) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error('artifact manifest must be readable JSON');
  }
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    typeof manifest.sha !== 'string' ||
    !SHA_PATTERN.test(manifest.sha) ||
    !validArtifactBuiltAt(manifest.builtAt)
  ) {
    throw new Error('artifact manifest must contain canonical sha and builtAt');
  }
  return { sha: manifest.sha, builtAt: manifest.builtAt };
}

/**
 * Versions the ledger accepts: alphanumeric plus `.`, `+`, `~`, `-` — the
 * charset of every real channel version (semver, npm prerelease tags, the
 * nightly `0.1.2-nightly.2430` scheme). It excludes exactly the characters
 * a parse artifact carries: quotes, braces, brackets, commas, colons,
 * whitespace. A version that fails this pattern is not a version a user
 * could see in `station --version`, npm, or the Play console.
 */
export const DEPLOY_LEDGER_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+~-]*$/;

/** Workflow clocks can lag the recorder's; five minutes of skew is
 * generous for a `date -u` taken in the same second as the publish. */
export const FUTURE_TIMESTAMP_SKEW_MS = 5 * 60_000;

function validateChangelog(changelog) {
  if (changelog === undefined || changelog === null) return [];
  if (typeof changelog !== 'object' || Array.isArray(changelog))
    return ['changelog must be an object or null'];
  const errors = [];
  if (
    changelog.previousSha !== null &&
    (typeof changelog.previousSha !== 'string' ||
      !SHA_PATTERN.test(changelog.previousSha))
  )
    errors.push('changelog.previousSha must be a full SHA or null');
  if (
    changelog.note !== undefined &&
    changelog.note !== null &&
    (typeof changelog.note !== 'string' || !changelog.note.trim())
  )
    errors.push('changelog.note must be a non-empty string or null');
  if (changelog.groups === undefined) {
    if (typeof changelog.note !== 'string' || !changelog.note.trim())
      errors.push('A historical changelog without groups needs a note');
  } else if (
    !changelog.groups ||
    typeof changelog.groups !== 'object' ||
    Array.isArray(changelog.groups)
  ) {
    errors.push('changelog.groups must map known groups to string arrays');
  } else {
    for (const [group, lines] of Object.entries(changelog.groups)) {
      if (
        !Object.hasOwn(GROUP_TITLES, group) ||
        !Array.isArray(lines) ||
        lines.some((line) => typeof line !== 'string' || !line.trim())
      )
        errors.push(`Invalid changelog group: ${group}`);
    }
  }
  if (
    (changelog.groups !== undefined || changelog.commitCount !== undefined) &&
    (!Number.isSafeInteger(changelog.commitCount) || changelog.commitCount < 0)
  )
    errors.push('changelog.commitCount must be a non-negative safe integer');
  return errors;
}

export function validateEntry(entry) {
  const errors = [];
  if (
    typeof entry.timestampUtc !== 'string' ||
    !TIMESTAMP_PATTERN.test(entry.timestampUtc) ||
    Number.isNaN(Date.parse(entry.timestampUtc))
  ) {
    errors.push(
      `timestampUtc must be an ISO 8601 UTC string: ${String(entry.timestampUtc)}`,
    );
  } else if (
    Date.parse(entry.timestampUtc) >
    Date.now() + FUTURE_TIMESTAMP_SKEW_MS
  ) {
    errors.push(
      `timestampUtc is in the future (${entry.timestampUtc}); a recording step cannot have run after the moment it records. Pass the workflow's own \`date -u\` timestamp rather than a projected one.`,
    );
  }
  if (
    typeof entry.channel !== 'string' ||
    !DEPLOY_LEDGER_CHANNELS.includes(entry.channel)
  ) {
    errors.push(
      `channel must be one of ${DEPLOY_LEDGER_CHANNELS.join(', ')}: ${String(entry.channel)}`,
    );
  }
  if (typeof entry.version !== 'string' || entry.version.trim() === '') {
    errors.push(`version must be a non-empty string: ${String(entry.version)}`);
  } else if (!DEPLOY_LEDGER_VERSION_PATTERN.test(entry.version)) {
    errors.push(
      `version contains characters no real version has (allowed: alphanumeric . + ~ -): ${JSON.stringify(entry.version)}. A value carrying quotes, braces, or brackets is a parse artifact — publish-packages.yml's published-packages output is a JSON array and must be parsed with scripts/lib/parse-published-packages.mjs, never text-split.`,
    );
  }
  if (entry.package !== undefined) {
    if (
      typeof entry.package !== 'string' ||
      !/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(entry.package)
    ) {
      errors.push(
        `package must be an npm package name when present: ${String(entry.package)}`,
      );
    }
  }
  if (typeof entry.sha !== 'string' || !SHA_PATTERN.test(entry.sha)) {
    errors.push(
      `sha must be 40 lowercase hex characters: ${String(entry.sha)}`,
    );
  }
  if (
    entry.workflowRunUrl !== null &&
    (typeof entry.workflowRunUrl !== 'string' ||
      !HTTPS_URL_PATTERN.test(entry.workflowRunUrl))
  ) {
    errors.push(
      `workflowRunUrl must be an https URL or null: ${String(entry.workflowRunUrl)}`,
    );
  }
  if (
    !Array.isArray(entry.artifacts) ||
    entry.artifacts.length === 0 ||
    entry.artifacts.some(
      (artifact) => typeof artifact !== 'string' || artifact.trim() === '',
    )
  ) {
    errors.push('artifacts must be a non-empty array of non-empty strings');
  }
  if (typeof entry.gateResult !== 'string' || entry.gateResult.trim() === '') {
    errors.push(
      `gateResult must be a non-empty string: ${String(entry.gateResult)}`,
    );
  }
  if (
    entry.artifactBuiltAt !== undefined &&
    entry.artifactBuiltAt !== null &&
    !validArtifactBuiltAt(entry.artifactBuiltAt)
  ) {
    errors.push(
      `artifactBuiltAt must be a canonical artifact UTC timestamp: ${String(entry.artifactBuiltAt)}`,
    );
  }
  if (
    entry.notes !== null &&
    entry.notes !== undefined &&
    (!Array.isArray(entry.notes) ||
      entry.notes.some(
        (note) => typeof note !== 'string' || note.trim() === '',
      ))
  ) {
    errors.push('notes must be null or an array of non-empty strings');
  }
  errors.push(...validateChangelog(entry.changelog));
  return { ok: errors.length === 0, errors };
}

export function assertValidEntry(entry) {
  const { ok, errors } = validateEntry(entry);
  if (!ok) {
    throw new Error(
      `invalid deploy ledger entry:\n  - ${errors.join('\n  - ')}`,
    );
  }
}

/** Duplicate identity: the same channel shipping the same version from the
 * same SHA is a re-record, not a second ship — REGARDLESS of the artifact
 * list. Artifact lists are conditional (nightly's workflow-artifact entry
 * depends on a step outcome), so keying on them let a re-run with fewer
 * artifacts double-record the same ship. */
export function entryIdentityKey(entry) {
  // `package` joins the identity for npm-channel entries: one changesets
  // publish ships MANY packages from one sha, and their semvers can
  // coincide (three 0.7.0s in one run) — without the name, the second row
  // reads as a re-record of the first.
  return [entry.channel, entry.sha, entry.version, entry.package ?? ''].join(
    '|',
  );
}

export function appendEntry(entries, entry) {
  assertValidEntry(entry);
  const duplicate = entries.find(
    (existing) => entryIdentityKey(existing) === entryIdentityKey(entry),
  );
  if (duplicate) {
    throw new Error(
      `deploy ledger already records this ship: ${duplicate.channel} ${duplicate.version} at ${duplicate.sha}`,
    );
  }
  return [entry, ...entries];
}

/**
 * The previous recorded ship of this channel with a DIFFERENT SHA. Same-sha
 * entries (a multi-package npm publish writes several) are not "previous
 * ships" — there are no commits between them.
 */
export function previousShipSha(entries, channel, sha) {
  const previous = entries.find(
    (existing) => existing.channel === channel && existing.sha !== sha,
  );
  return previous ? previous.sha : null;
}

/**
 * The first recorded entry of this channel at exactly this SHA — the batch
 * leader of a same-sha batch (a multi-package publish writes one entry per
 * package, all at the build SHA). Only the leader carries the changelog
 * slice; companions reference it instead of repeating the same N-commit
 * slice once per package.
 */
export function sameShaBatchLeader(entries, channel, sha) {
  const leader = entries.find(
    (existing) => existing.channel === channel && existing.sha === sha,
  );
  return leader ?? null;
}

/** The changelog object a same-sha companion entry carries: no slice, a note
 * naming the leader, and no commit count (there are no commits between
 * same-sha ships). */
export function sameShaCompanionChangelog(leader, sha) {
  return {
    previousSha: null,
    groups: Object.fromEntries(CHANGELOG_GROUP_ORDER.map((g) => [g, []])),
    note: `Changelog slice omitted: this ship is a same-sha companion of ${leader.channel} ${leader.version} (recorded at ${sha.slice(0, 7)}) — no commits exist between same-sha ships, so the slice would repeat that entry's.`,
    commitCount: 0,
  };
}

function tableCell(value) {
  return String(value ?? '')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ');
}

function shortSha(sha) {
  return sha.slice(0, 7);
}

const GROUP_TITLES = Object.freeze({
  feat: 'Features',
  fix: 'Fixes',
  ci: 'CI / workflow',
  docs: 'Docs',
  other: 'Other',
});

function renderChangelogSection(entry, githubRepo) {
  const changelog = entry.changelog;
  if (!changelog) return '';
  const lines = ['', '### Changelog', ''];
  if (changelog.note) {
    lines.push(`> ${changelog.note}`, '');
  }
  // A slice with a note is a slice that could not be derived (unreachable
  // predecessor, same-sha companion): the note already says why, and a
  // "Commits since" header over an empty list would contradict it.
  if (changelog.previousSha && !changelog.note) {
    const fullSha = githubRepo
      ? ` ([full sha](https://github.com/${githubRepo}/commit/${changelog.previousSha}))`
      : '';
    lines.push(
      `Commits since \`${shortSha(changelog.previousSha)}\`${fullSha}:`,
      '',
    );
  }
  let any = false;
  for (const [group, groupLines] of Object.entries(changelog.groups ?? {})) {
    if (!Array.isArray(groupLines) || groupLines.length === 0) continue;
    any = true;
    lines.push(`**${GROUP_TITLES[group] ?? group}**`, '');
    for (const line of groupLines) lines.push(`- ${line}`);
    lines.push('');
  }
  if (!any && !changelog.note) {
    lines.push('_No user-visible changes recorded for this slice._', '');
  }
  return lines.join('\n');
}

/**
 * The rendered view is derived ONLY from the entries (plus the repo slug for
 * links), so regeneration is idempotent by construction.
 */
export function renderLedgerMarkdown({ entries, githubRepo }) {
  if (!Array.isArray(entries)) {
    throw new Error('ledger entries must be an array');
  }
  const repoSlug = typeof githubRepo === 'string' ? githubRepo : '';
  const rawLedgerUrl = repoSlug
    ? `https://raw.githubusercontent.com/${repoSlug}/main/${DEPLOY_LEDGER_JSON_PATH}`
    : null;
  const lines = [
    '# Deploy ledger',
    '',
    "Release records appended by the publishing workflows, plus explicitly qualified historical entries (archive#4572). Check each record's source revision, workflow and caveats; this ledger is not proof that every attempted publication succeeded or was recorded.",
    '',
    '## Machine-readable source of truth',
    '',
    `- JSON (stable location, newest first): [\`${DEPLOY_LEDGER_JSON_PATH}\`](deploy-ledger.json) on \`main\`. This public repository makes the current ledger readable at [the raw JSON URL](${rawLedgerUrl}).`,
    '- This markdown view is generated from that JSON by `scripts/deploy-ledger.mjs`; it is a projection, never edited by hand.',
    '',
    '### JSON schema (one array element per ship)',
    '',
    '- `timestampUtc` — ISO 8601 UTC, never in the future. For a `nightly-npm` row, the moment the publishing job verified the publish against the registry (the row itself may be written later in the run); for every other row, when the recording workflow step ran, immediately after the publish it records.',
    '- `artifactBuiltAt` — canonical ISO 8601 UTC from the immutable packaged artifact manifest, or `null` when a provider/package artifact cannot prove one. It is never a provider upload, device install, or ledger-recording timestamp.',
    `- \`channel\` — one of \`${DEPLOY_LEDGER_CHANNELS.join('`, `')}\`.`,
    '- `version` — the channel-specific version identity users see (`station --version`, Play console, npm); alphanumeric plus `. + ~ -` only.',
    '- `sha` — the exact commit shipped, 40 lowercase hex, taken from the workflow\u2019s own decided ship SHA (never re-derived). A ship is identified by `channel` + `sha` + `version`; a re-record of the same identity is refused regardless of artifact list.',
    '- `workflowRunUrl` — the GitHub Actions run that recorded the ship, or null when unverifiable (historical seed entries).',
    '- `artifacts` — what shipped, one descriptor each (store track, npm package, retained bundle, release asset).',
    '- `gateResult` — the gate verdict that preceded the ship, as a sentence.',
    '- `notes` — null or honest caveats (fields that could not be verified for a seeded historical entry, for example).',
    '- `changelog` — `{ previousSha, groups, note, commitCount }`; `groups` maps `feat`/`fix`/`ci`/`docs`/`other` to markdown lines linking the delivering pull request. `docs(ledger):` bookkeeping commits are excluded from every slice. `note` carries the first-entry case and the same-sha-companion case (only the first entry of a same-sha batch carries the slice).',
    '',
    '### Site consumption',
    '',
    'The public raw JSON URL can be read without authentication. Publishing workflows invoke the appender for their shipped surfaces and use a separate commit-back step. A publication and its ledger update can fail independently; this Markdown cannot establish completeness or current artifact availability. Consumers may read the JSON directly or copy it under their own caching and refresh policy. Because `main` moves, retain each entry’s `sha` and `workflowRunUrl` rather than treating a later fetch as an immutable release receipt.',
    '',
    '## Ledger',
    '',
    '| Date (UTC) | Channel | Version | Ship SHA | Gate | Run |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const entry of entries) {
    const run = entry.workflowRunUrl ? `[run](${entry.workflowRunUrl})` : '—';
    lines.push(
      `| ${tableCell(entry.timestampUtc)} | ${tableCell(entry.channel)} | ${tableCell(entry.version)} | \`${shortSha(entry.sha)}\` | ${tableCell(entry.gateResult)} | ${run} |`,
    );
  }
  for (const entry of entries) {
    lines.push(
      '',
      `## ${tableCell(entry.timestampUtc)} · ${tableCell(entry.channel)} · ${tableCell(entry.version)}`,
      '',
      `- Ship SHA: \`${entry.sha}\``,
      ...(entry.artifactBuiltAt
        ? [
            `- Artifact built at: \`${entry.artifactBuiltAt}\` (not provider upload/record time)`,
          ]
        : entry.artifactBuiltAt === null
          ? [
              '- Artifact built at: `unknown` (no immutable artifact manifest binding)',
            ]
          : []),
      ...entry.artifacts.map((artifact) => `- Artifact: ${artifact}`),
    );
    if (entry.notes && entry.notes.length > 0) {
      lines.push(...entry.notes.map((note) => `- Note: ${note}`));
    }
    lines.push(renderChangelogSection(entry, repoSlug).trimEnd());
  }
  return `${lines.join('\n')}\n`;
}

// Only these public explanations may cross from ledger notes to What's new.
const APP_STATUS = new Map([
  ['no-mac', 'Command line only; no app this time: GitHub had no Mac'],
  ['mac', 'Command line only. The macOS build failed.'],
  ['android', 'Command line only. The Android build failed.'],
  ['windows', 'Command line only. The Windows build failed.'],
  ['linux', 'Command line only. The Linux build failed.'],
  ['ios', 'Command line only. The iOS build failed.'],
  ['assembly', 'Command line only. Desktop assembly failed.'],
  ['plan', 'Command line only. The native build plan failed.'],
  [
    'unverified',
    'Command line only. The native build results could not be verified.',
  ],
  ['incomplete', 'Command line only. Native staging did not finish.'],
  [
    'cancelled',
    'The Nightly was cancelled before publication could be confirmed.',
  ],
  [
    'publication',
    'Native publication did not finish. Check the run for individual app results.',
  ],
]);

const WHATS_NEW_CHANNEL_LABELS = Object.freeze({
  'nightly-android': 'Nightly for Android',
  'nightly-npm': 'Nightly npm package',
  'nightly-desktop': 'Nightly desktop',
  'stable-desktop': 'Stable desktop',
  'stable-npm': 'Stable npm package',
});

function changelogGroupLines(entry, group) {
  const lines = entry?.changelog?.groups?.[group];
  if (!Array.isArray(lines)) return [];
  return lines.filter((line) => typeof line === 'string');
}

/**
 * Newest user-visible slices. A slice with a note is a companion or an
 * underived range, so it is skipped. Entries that share a ship SHA and the
 * same feature and fix lines collapse into one slice, in encounter order.
 * The walk keeps attaching those channels after the slice limit is full.
 */
export function selectWhatsNewSlices(entries, limit = WHATS_NEW_SLICE_LIMIT) {
  if (!Array.isArray(entries)) {
    throw new Error('ledger entries must be an array');
  }
  const slices = [];
  const byKey = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const changelog = entry.changelog;
    if (!changelog || changelog.note) continue;
    const feat = changelogGroupLines(entry, 'feat');
    const fix = changelogGroupLines(entry, 'fix');
    const key = `${entry.sha}\n${feat.join('\n')}\n${fix.join('\n')}`;
    const channel = { channel: entry.channel, version: entry.version };
    const channelId = `${channel.channel}\0${channel.version}`;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.channelIds.has(channelId)) {
        existing.channelIds.add(channelId);
        existing.channels.push(channel);
      }
      continue;
    }
    if (slices.length >= limit) continue;
    const slice = {
      sha: entry.sha,
      timestampUtc: entry.timestampUtc,
      channels: [channel],
      channelIds: new Set([channelId]),
      feat,
      fix,
    };
    slices.push(slice);
    byKey.set(key, slice);
  }
  return slices.map((slice) => ({
    sha: slice.sha,
    timestampUtc: slice.timestampUtc,
    channels: slice.channels,
    feat: slice.feat,
    fix: slice.fix,
  }));
}

function whatsNewRepoSlug(githubRepo) {
  return typeof githubRepo === 'string' && /^[^/\s]+\/[^/\s]+$/.test(githubRepo)
    ? githubRepo
    : 'kontourai/station';
}

function utcDay(timestampUtc) {
  return typeof timestampUtc === 'string' &&
    /^\d{4}-\d{2}-\d{2}/.test(timestampUtc)
    ? timestampUtc.slice(0, 10)
    : String(timestampUtc ?? '');
}

/**
 * Public What's new page. Feature and fix lines pass through unchanged.
 * Workflow, docs, and other groups stay in the ledger.
 */
export function renderWhatsNewMarkdown({ entries, githubRepo }) {
  const repo = whatsNewRepoSlug(githubRepo);
  const ledgerUrl = `https://github.com/${repo}/blob/main/${DEPLOY_LEDGER_MD_PATH}`;
  const slices = selectWhatsNewSlices(entries);
  const lines = [
    "# What's new",
    '',
    `Nightly publications record what changed since the previous ship on that channel. This page is generated from the [deploy ledger](${ledgerUrl}). It lists up to ${WHATS_NEW_SLICE_LIMIT} of the newest slices that carry a changelog. One slice covers every channel that shipped the same commit with the same feature and fix lines. The ledger keeps the gate result, the workflow run, and every older row.`,
    '',
  ];
  if (slices.length === 0) {
    lines.push('The ledger has no changelog slice to list yet.', '');
  }
  for (const slice of slices) {
    const channels = slice.channels
      .map((item) => {
        const label = WHATS_NEW_CHANNEL_LABELS[item.channel] ?? item.channel;
        return `${label} \`${item.version}\``;
      })
      .join(' · ');
    const short = typeof slice.sha === 'string' ? slice.sha.slice(0, 7) : '';
    lines.push(
      `## ${utcDay(slice.timestampUtc)}`,
      '',
      channels,
      '',
      `[\`${short}\`](https://github.com/${repo}/commit/${slice.sha})`,
      '',
    );
    const cli = slice.channels.find((item) => item.channel === 'nightly-npm');
    if (
      cli &&
      slice.channels.length === 1 &&
      !entries.some(
        (entry) =>
          entry?.sha === slice.sha &&
          ['nightly-android', 'nightly-desktop'].includes(entry.channel),
      )
    ) {
      const row = entries.find(
        (entry) =>
          entry?.sha === slice.sha &&
          entry.channel === cli.channel &&
          entry.version === cli.version,
      );
      const reason = [...APP_STATUS.values()].find((note) =>
        row?.notes?.includes(note),
      );
      if (reason) lines.push(reason, '');
    }
    if (slice.feat.length === 0 && slice.fix.length === 0) {
      lines.push(
        `This slice records workflow and maintenance changes. The [deploy ledger](${ledgerUrl}) keeps the full row.`,
        '',
      );
      continue;
    }
    if (slice.feat.length > 0) {
      lines.push('### Features', '');
      for (const line of slice.feat) lines.push(`- ${line}`);
      lines.push('');
    }
    if (slice.fix.length > 0) {
      lines.push('### Fixes', '');
      for (const line of slice.fix) lines.push(`- ${line}`);
      lines.push('');
    }
  }
  // git diff --check rejects a blank line at EOF. Slice separators stay.
  if (lines.at(-1) === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

function usage() {
  return [
    'usage: node scripts/deploy-ledger.mjs \\',
    '         --channel <nightly-android|nightly-npm|nightly-desktop|stable-desktop|stable-npm> \\',
    '         --version <version> --sha <40-hex> --gate-result <sentence> \\',
    '         --github-repo owner/name [--timestamp <ISO-UTC>] [--workflow-run-url <https-url>] [--package <npm-name>]',
    '         [--artifact-manifest <path>] [--artifact <descriptor>]... [--note <caveat>]... \\',
    '         [--app-status <nightly staging outcome>]',
    '         [--repo-root <path>] [--ledger-json <path>] [--ledger-md <path>] [--if-absent]',
    '',
    '--timestamp defaults to the current UTC moment (the workflow passes its own).',
    'Fails loud on any invalid field or duplicate ship; never commits or pushes.',
    '--if-absent: a ship the ledger already records (same channel, sha, version',
    'and package) exits 0 without writing, for a row two jobs of one run may both offer.',
  ].join('\n');
}

function parseArgs(argv) {
  const flags = new Map();
  const repeated = new Map();
  let ifAbsent = false;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--if-absent') {
      ifAbsent = true;
      continue;
    }
    const value = argv[i + 1];
    if (!flag.startsWith('--') || value === undefined) {
      throw new Error(`malformed argument pair: ${flag} ${String(value)}`);
    }
    if (flag === '--artifact' || flag === '--note') {
      if (!repeated.has(flag)) repeated.set(flag, []);
      repeated.get(flag).push(value);
      i += 1;
      continue;
    }
    flags.set(flag, value);
    i += 1;
  }
  return { flags, repeated, ifAbsent };
}

export function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(String(error.message));
    console.error(usage());
    return 1;
  }
  const { flags, repeated, ifAbsent } = parsed;
  const required = [
    '--channel',
    '--version',
    '--sha',
    '--gate-result',
    '--github-repo',
  ];
  const missing = required.filter((flag) => flags.get(flag) === undefined);
  if (missing.length > 0) {
    console.error(`missing required argument(s): ${missing.join(', ')}`);
    console.error(usage());
    return 1;
  }
  const repoRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    flags.get('--repo-root') ?? '..',
  );
  const ledgerJsonPath = resolve(
    repoRoot,
    flags.get('--ledger-json') ?? DEPLOY_LEDGER_JSON_PATH,
  );
  const ledgerMdPath = resolve(
    repoRoot,
    flags.get('--ledger-md') ?? DEPLOY_LEDGER_MD_PATH,
  );
  const githubRepo = flags.get('--github-repo');
  let entries;
  try {
    entries = JSON.parse(readFileSync(ledgerJsonPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') entries = [];
    else {
      console.error(`deploy ledger JSON is unreadable: ${error.message}`);
      return 1;
    }
  }
  if (!Array.isArray(entries)) {
    console.error('deploy ledger JSON must be an array (newest first)');
    return 1;
  }
  for (const existing of entries) assertValidEntry(existing);

  const sha = flags.get('--sha');
  const channel = flags.get('--channel');
  const reason = APP_STATUS.get(flags.get('--app-status'));
  if (channel === 'nightly-npm' && reason)
    repeated.set('--note', [...(repeated.get('--note') ?? []), reason]);
  const leader = sameShaBatchLeader(entries, channel, sha);
  const previousSha = previousShipSha(entries, channel, sha);
  const timestampUtc =
    flags.get('--timestamp') ??
    new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  let artifactBuiltAt = null;
  if (flags.get('--artifact-manifest') !== undefined) {
    try {
      const manifest = readArtifactManifest(flags.get('--artifact-manifest'));
      if (manifest.sha !== sha) {
        throw new Error('artifact manifest sha must equal --sha');
      }
      artifactBuiltAt = manifest.builtAt;
    } catch (error) {
      console.error(`::error::${error.message}`);
      return 1;
    }
  }
  const entry = {
    timestampUtc,
    channel,
    version: flags.get('--version'),
    ...(flags.get('--package') !== undefined
      ? { package: flags.get('--package') }
      : {}),
    sha,
    artifactBuiltAt,
    workflowRunUrl: flags.get('--workflow-run-url') ?? null,
    artifacts: repeated.get('--artifact') ?? [],
    gateResult: flags.get('--gate-result'),
    notes: repeated.get('--note')?.length ? repeated.get('--note') : null,
    changelog: null,
  };
  try {
    assertValidEntry(entry);
    // The Nightly's npm row is offered by the native record job and, after
    // it, by a fallback job (one commit per run when the cohort ships, the
    // row alone when it does not). Whichever lands second finds the identity
    // already on main and must leave the ledger untouched rather than fail.
    // Every other caller omits the flag and keeps the loud duplicate refusal.
    const recorded = ifAbsent
      ? entries.find(
          (existing) => entryIdentityKey(existing) === entryIdentityKey(entry),
        )
      : undefined;
    if (recorded) {
      process.stdout.write(
        `already recorded: ${recorded.channel} ${recorded.version} at ${shortSha(recorded.sha)}; ledger unchanged\n`,
      );
      return 0;
    }
    entry.changelog = leader
      ? sameShaCompanionChangelog(leader, sha)
      : deriveChangelogSlice({
          repoRoot,
          previousSha,
          sha,
          githubRepo,
        });
    entries = appendEntry(entries, entry);
  } catch (error) {
    console.error(`::error::${error.message}`);
    return 1;
  }
  writeFileSync(ledgerJsonPath, `${JSON.stringify(entries, null, 2)}\n`);
  writeFileSync(ledgerMdPath, renderLedgerMarkdown({ entries, githubRepo }));
  // Custom --ledger-json / --ledger-md paths belong to temp fixtures. The
  // What's new page is written only for the repository's own ledger, under
  // repoRoot, so a fixture cannot rewrite the real page.
  if (
    ledgerJsonPath === resolve(repoRoot, DEPLOY_LEDGER_JSON_PATH) &&
    ledgerMdPath === resolve(repoRoot, DEPLOY_LEDGER_MD_PATH)
  ) {
    const whatsNewPath = resolve(repoRoot, WHATS_NEW_MD_PATH);
    mkdirSync(dirname(whatsNewPath), { recursive: true });
    writeFileSync(
      whatsNewPath,
      renderWhatsNewMarkdown({ entries, githubRepo }),
    );
  }
  const row = `${entry.timestampUtc} | ${entry.channel} | ${entry.version} | ${shortSha(entry.sha)} | ${entry.changelog.commitCount ?? 0} commits in slice`;
  process.stdout.write(`${row}\n`);
  return 0;
}

// invokedDirectly realpaths both sides: an unresolved argv[1] under a symlinked workspace
// makes this compare false, the script imports as a module, and it exits 0
// having recorded nothing — the exact silent-unrecorded-ship gap this
// feature exists to close.
if (invokedDirectly(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
