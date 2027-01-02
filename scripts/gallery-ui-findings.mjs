#!/usr/bin/env node
// Judges the gallery's product assertions (hit targets, horizontal overflow,
// blocking axe) that tests/screenshots.spec.ts records per screen in
// `gallery/capture.json` under `uiAudit`, against the shrink-only allowlist.
//
//   node scripts/gallery-ui-findings.mjs check  [--gallery=<dir>] [--allowlist=<file>] [--screens=a,b] [--summary=<file>]
//   node scripts/gallery-ui-findings.mjs report [--gallery=<dir>] [--allowlist=<file>] [--previous=<dir> --previous-label=<text>] [--summary=<file>]
//   node scripts/gallery-ui-findings.mjs prune  [--gallery=<dir>] [--allowlist=<file>]
//   node scripts/gallery-ui-findings.mjs growth --base=<git-ref> [--allowlist=<file>]
//   node scripts/gallery-ui-findings.mjs seed   [--gallery=<dir>] [--allowlist=<file>]
//   node scripts/gallery-ui-findings.mjs adopt  --screens=a,b [--gallery=<dir>] [--allowlist=<file>]
//
// `check` fails (exit 1) on any finding the allowlist does not name for that
// screen, and on a captured screen whose audit is missing or threw. A
// listed finding that no longer occurs never fails; it is reported so
// `prune` can remove it. The allowlist is keyed by screen name plus finding
// identity (no line numbers, counts, or measurements), so it changes only
// when a finding appears or goes away. `growth` fails when the allowlist
// names any (screen, identity) pair its base revision did not, for a screen
// the base already had: existing screens only shrink. A screen in the head
// screen map (tests/gallery-screen-sources.json, which the capture pins to
// SCREENS) but not the base's is new coverage, not a regression, and may
// arrive with its findings listed. Both maps are read as JSON data, never
// executed; see `allowlistGrowth` for unknown and removed screens.
// `adopt` lists the current findings of screens the allowlist does not yet
// name; `growth` still refuses them unless the screens are new. `seed`
// writes the first allowlist and refuses once one exists.
// `report` is the nightly's: it names every unlisted finding, and which are new
// since the gallery in `--previous`, but fails (exit 1) only when a rendered
// screen was not checked. The nightly switches to `check` when every current
// problem is fixed or listed with an owner.
// Exit 2 is a usage or input error, never a verdict.
//
// Self-contained (node built-ins only): the PR workflow runs the BASE
// revision's copy from a temp directory for `growth`, so a candidate cannot
// rewrite the rule that judges its own allowlist.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ALLOWLIST = 'tests/gallery-ui-findings.allowlist.json';
const SCREEN_MAP = 'tests/gallery-screen-sources.json';

class UsageError extends Error {}

export function parseArgs(argv) {
  // `check` is the default so `node scripts/gallery-ui-findings.mjs --screens=a`
  // reads naturally.
  const [mode, ...rest] =
    argv.length === 0 || argv[0].startsWith('--') ? ['check', ...argv] : argv;
  if (!Object.hasOwn(RUNNERS, mode))
    throw new UsageError(
      `first argument must be one of ${Object.keys(RUNNERS).join(', ')} (got ${mode ?? 'nothing'})`,
    );
  const options = { mode, gallery: 'gallery', allowlist: DEFAULT_ALLOWLIST };
  for (const arg of rest) {
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const value = eq === -1 ? '' : arg.slice(eq + 1);
    if (!value) throw new UsageError(`${flag} requires a value`);
    if (flag === '--gallery') options.gallery = value;
    else if (flag === '--allowlist') options.allowlist = value;
    else if (flag === '--summary') options.summary = value;
    else if (flag === '--base') options.base = value;
    else if (flag === '--previous') options.previous = value;
    else if (flag === '--previous-label') options.previousLabel = value;
    else if (flag === '--screens')
      options.screens = value
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
    else throw new UsageError(`unrecognized option ${flag}`);
  }
  if (mode === 'growth' && !options.base)
    throw new UsageError('growth requires --base=<git-ref>');
  if (mode === 'adopt' && !options.screens)
    throw new UsageError('adopt requires --screens=<names>');
  return options;
}

function parseAllowlist(text, source) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source} is not JSON: ${error.message}`);
  }
  if (
    parsed?.schemaVersion !== 1 ||
    typeof parsed.screens !== 'object' ||
    parsed.screens === null ||
    Object.values(parsed.screens).some(
      (ids) => !Array.isArray(ids) || ids.some((id) => typeof id !== 'string'),
    )
  )
    throw new UsageError(
      `${source} must be { schemaVersion: 1, screens: { <screen>: string[] } }`,
    );
  // A key listed twice would let the ceiling pair two renames against it.
  for (const [screen, ids] of Object.entries(parsed.screens)) {
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id))
        throw new UsageError(`${source} lists ${screen}: ${id} more than once`);
      seen.add(id);
    }
  }
  return parsed;
}

export function readAllowlist(path) {
  if (!existsSync(path)) throw new UsageError(`no allowlist at ${path}`);
  return parseAllowlist(readFileSync(path, 'utf8'), path);
}

function readCapture(gallery) {
  const path = join(gallery, 'capture.json');
  if (!existsSync(path)) throw new UsageError(`no capture manifest at ${path}`);
  const capture = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(capture?.screens))
    throw new UsageError(`${path} has no screens array`);
  return capture;
}

/** Why a captured screen cannot be judged, or null when its audit is usable. */
function unusableScreen(entry) {
  if (!entry.ok)
    return {
      identity: 'capture-failed',
      detail: entry.error ?? 'screen did not render',
    };
  const audit = entry.uiAudit;
  if (audit?.error) return { identity: 'audit-error', detail: audit.error };
  if (!Array.isArray(audit?.findings))
    return {
      identity: 'audit-missing',
      detail: 'capture.json carries no uiAudit for this screen',
    };
  return null;
}

function judgeScreen(name, entry, listedIdentities) {
  const unusable = unusableScreen(entry);
  if (unusable)
    return {
      failures: [{ screen: name, ...unusable }],
      resolved: [],
      count: 0,
    };
  const listed = new Set(listedIdentities);
  const seen = new Set(entry.uiAudit.findings.map(({ identity }) => identity));
  return {
    failures: entry.uiAudit.findings
      .filter(({ identity }) => !listed.has(identity))
      .map((finding) => ({ screen: name, ...finding })),
    resolved: [...listed]
      .filter((identity) => !seen.has(identity))
      .map((identity) => ({ screen: name, identity })),
    count: entry.uiAudit.findings.length,
  };
}

/**
 * The verdict, as data. `failures` are unlisted findings and unusable audits;
 * `resolved` are listed findings this capture no longer produces.
 */
export function judge(capture, allowlist, screens) {
  const captured = new Map(capture.screens.map((entry) => [entry.name, entry]));
  const unknown = (screens ?? []).filter((name) => !captured.has(name));
  if (unknown.length > 0)
    throw new UsageError(
      `--screens names screens this capture does not have: ${unknown.join(', ')}`,
    );
  const judged = screens ?? [...captured.keys()];
  const verdict = {
    judged: judged.length,
    findingCount: 0,
    failures: [],
    resolved: [],
  };
  for (const name of judged) {
    const screen = judgeScreen(
      name,
      captured.get(name),
      allowlist.screens[name] ?? [],
    );
    verdict.findingCount += screen.count;
    verdict.failures.push(...screen.failures);
    verdict.resolved.push(...screen.resolved);
  }
  // A full capture also retires entries for screens that no longer exist.
  if (!screens && capture.selection === null)
    for (const [name, identities] of Object.entries(allowlist.screens))
      if (!captured.has(name))
        verdict.resolved.push(
          ...identities.map((identity) => ({ screen: name, identity })),
        );
  return verdict;
}

export function formatVerdict(verdict, { partial }) {
  const lines = [];
  for (const failure of verdict.failures)
    lines.push(
      `FAIL ${failure.screen}: ${failure.identity}${failure.detail ? ` — ${failure.detail}` : ''}`,
    );
  for (const { screen, identity } of verdict.resolved)
    lines.push(
      `RESOLVED ${screen}: ${identity} (remove it: node scripts/gallery-ui-findings.mjs prune)`,
    );
  // A failure and a resolved entry of the same shape on one screen read as
  // an intended rename: replace the key, and the ceiling reports a REKEY.
  for (const failure of verdict.failures) {
    const renamed = verdict.resolved.find(
      ({ screen, identity }) =>
        screen === failure.screen &&
        withoutName(identity) === withoutName(failure.identity),
    );
    if (renamed)
      lines.push(
        `LIKELY REKEY ${failure.screen}: ${renamed.identity} → ${failure.identity} (if the copy change is intended, replace that key in the allowlist)`,
      );
  }
  lines.push(
    `${verdict.failures.length === 0 ? 'OK' : 'FAILED'}: ${verdict.judged} screen(s)${partial ? ' (partial capture)' : ''}, ` +
      `${verdict.findingCount} finding(s), ${verdict.failures.length} not allowlisted, ${verdict.resolved.length} allowlisted finding(s) resolved`,
  );
  return lines;
}

function sortedScreens(screens) {
  return Object.fromEntries(
    Object.entries(screens)
      .filter(([, ids]) => ids.length > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, ids]) => [name, [...new Set(ids)].sort()]),
  );
}

/**
 * The repository formatter's layout (Biome, 80 columns): an array stays on
 * one line when that line fits, so a written allowlist needs no reformat.
 */
function formatAllowlist(screens) {
  const entries = Object.entries(sortedScreens(screens));
  if (entries.length === 0)
    return '{\n  "schemaVersion": 1,\n  "screens": {}\n}\n';
  const lines = ['{', '  "schemaVersion": 1,', '  "screens": {'];
  entries.forEach(([name, ids], index) => {
    const comma = index < entries.length - 1 ? ',' : '';
    const key = `    ${JSON.stringify(name)}: [`;
    const inline = `${key}${ids.map((id) => JSON.stringify(id)).join(', ')}]${comma}`;
    if (inline.length <= 80) lines.push(inline);
    else
      lines.push(
        key,
        ...ids.map(
          (id, i) =>
            `      ${JSON.stringify(id)}${i < ids.length - 1 ? ',' : ''}`,
        ),
        `    ]${comma}`,
      );
  });
  lines.push('  }', '}');
  return `${lines.join('\n')}\n`;
}

function writeAllowlist(path, screens) {
  writeFileSync(path, formatAllowlist(screens));
}

function requireFullCleanCapture(capture) {
  if (capture.selection !== null)
    throw new UsageError(
      'this mode needs a full capture, not a --screens subset',
    );
  const bad = capture.screens.filter(
    (entry) => !entry.ok || !entry.uiAudit || entry.uiAudit.error,
  );
  if (bad.length > 0)
    throw new UsageError(
      `this mode needs every screen captured and audited; not usable: ${bad.map((entry) => entry.name).join(', ')}`,
    );
}

/**
 * The ceiling's verdict, as data.
 * - `unknown`: allowlisted screens the head screen map does not name.
 * - `removed`: base-map screens missing from the head map in a change that
 *   also adds screens. A rename is a removal plus an addition, and an
 *   addition may arrive with its findings listed, so the two may not share a
 *   change: removing a screen on its own (with its entries) is visible
 *   coverage loss in review, and passes.
 * - `newScreens`: screens in the head map, not in the base map, granted their
 *   listed findings when nothing was removed.
 * - `added`: every other listed pair the base allowlist did not have.
 */
export function allowlistGrowth(base, head, baseScreens, headScreens) {
  const added = [];
  const rekeys = [];
  const newScreens = [];
  const unknown = Object.keys(head.screens).filter(
    (screen) => !headScreens.has(screen),
  );
  const addedScreens = [...headScreens].filter(
    (name) => !baseScreens.has(name),
  );
  const removed =
    addedScreens.length > 0
      ? [...baseScreens].filter((name) => !headScreens.has(name))
      : [];
  for (const [screen, identities] of Object.entries(head.screens)) {
    if (!headScreens.has(screen)) continue;
    if (!baseScreens.has(screen) && removed.length === 0) {
      newScreens.push({ screen, identities });
      continue;
    }
    const before = base.screens[screen] ?? [];
    const kept = new Set(before);
    const fresh = identities.filter((identity) => !kept.has(identity));
    const gone = before.filter((identity) => !identities.includes(identity));
    // An intended copy change renames a finding: same rule, same anchor once
    // the trailing name segment is set aside. Each added key may consume one
    // removed key of its shape, and a consumed key is gone (the splice), so a
    // shape can never come out with more keys than the base had: that
    // one-to-one pairing is the count guard. Pairs report as REKEY (a
    // reviewed annotation, never silent); anything unpaired is growth.
    for (const identity of fresh) {
      const shape = withoutName(identity);
      const partner = gone.find((old) => withoutName(old) === shape);
      if (partner !== undefined) {
        gone.splice(gone.indexOf(partner), 1);
        rekeys.push({ screen, from: partner, to: identity });
      } else added.push({ screen, identity });
    }
  }
  return { added, newScreens, removed, unknown, rekeys };
}

/**
 * A finding identity with each anchor's trailing accessible-name segment
 * removed. A stable anchor ends `tag.class[type=…][name=…][Name]`; only that
 * last bracket goes, and only when it is not attribute-shaped (so a raw
 * fallback's `[href=…]` stays, and a lowercase-hyphen name is kept too, which
 * fails closed to growth). Overlap identities carry two anchors (` / `). Nameless keys
 * collide too often to be identities themselves (143 of 257 allowlist entries
 * shared one when measured), so they only pair a rename with what it
 * replaced.
 */
export function withoutName(identity) {
  return identity
    .split(' / ')
    .map((part) => {
      const match = /\[([^\]]*)\]$/.exec(part);
      // Attribute-shaped (`href=…`, `aria-pressed`, `type=…`) is part of the
      // anchor, as in a raw frame or shadow-root fallback; only a name goes.
      if (!match || /^[a-z][a-z-]*(=.*)?$/.test(match[1])) return part;
      return part.slice(0, match.index);
    })
    .join(' / ');
}

/** A file at `base`, or null when the path does not exist there. */
function showAtBase(base, path) {
  try {
    return execFileSync('git', ['show', `${base}:${path}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch (error) {
    const stderr = String(error.stderr ?? '');
    // The path not existing at a resolvable base is the bootstrap case; any
    // other git failure (unknown ref) is an input error, not a pass.
    if (/does not exist in|exists on disk, but not in/.test(stderr))
      return null;
    throw new UsageError(
      `cannot read ${path} at ${base}: ${stderr.trim() || error.message}`,
    );
  }
}

function readBaseAllowlist(base, path) {
  const text = showAtBase(base, path);
  return text === null ? null : parseAllowlist(text, `${base}:${path}`);
}

/** Screen names from a screen map's JSON text, read as data only. */
function screenNames(text, source) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${source} is not JSON: ${error.message}`);
  }
  if (
    parsed?.schemaVersion !== 1 ||
    typeof parsed.screens !== 'object' ||
    parsed.screens === null
  )
    throw new UsageError(`${source} must be { schemaVersion: 1, screens: {} }`);
  return new Set(Object.keys(parsed.screens));
}

async function runGrowth(options) {
  const head = readAllowlist(options.allowlist);
  const base = readBaseAllowlist(options.base, options.allowlist);
  if (!base) {
    console.log(
      `${options.allowlist} does not exist at ${options.base}; this revision establishes the ceiling.`,
    );
    return 0;
  }
  // Both maps are read as data: this job never executes candidate code.
  const baseMap = showAtBase(options.base, SCREEN_MAP);
  if (baseMap === null)
    throw new UsageError(
      `${options.base} has ${options.allowlist} but no ${SCREEN_MAP}; the ceiling cannot tell new screens from existing ones`,
    );
  if (!existsSync(SCREEN_MAP))
    throw new UsageError(`no ${SCREEN_MAP} in this checkout`);
  const { added, newScreens, removed, unknown, rekeys } = allowlistGrowth(
    base,
    head,
    screenNames(baseMap, `${options.base}:${SCREEN_MAP}`),
    screenNames(readFileSync(SCREEN_MAP, 'utf8'), SCREEN_MAP),
  );
  // Accepted without a fix: printed in full so review sees what was listed.
  for (const { screen, identities } of newScreens) {
    console.log(
      `NEW SCREEN ${screen}: ${identities.length} finding(s) listed with new coverage`,
    );
    for (const identity of identities) console.log(`  + ${identity}`);
  }
  // Accepted as a rename of an existing finding: each is shown for review.
  for (const { screen, from, to } of rekeys)
    console.log(`REKEY ${screen}: ${from} → ${to}`);
  for (const screen of unknown)
    console.log(
      `UNKNOWN SCREEN ${screen}: listed in the allowlist but not in ${SCREEN_MAP}`,
    );
  for (const screen of removed)
    console.log(
      `REMOVED SCREEN ${screen}: removed in a change that also adds screens; a rename or replacement must land as a removal, then an addition`,
    );
  for (const { screen, identity } of added)
    console.log(`GROWTH ${screen}: ${identity}`);
  const failed = added.length + unknown.length + removed.length > 0;
  console.log(
    failed
      ? `FAILED: ${added.length} entr${added.length === 1 ? 'y' : 'ies'} added for existing screens, ${unknown.length} unknown screen(s), ${removed.length} removed screen(s) relative to ${options.base}. Fix the finding instead of listing it; only a new screen may arrive with its findings listed.`
      : `OK: ${options.allowlist} only shrinks for screens ${options.base} already had.`,
  );
  return failed ? 1 : 0;
}

function runSeed(options) {
  const capture = readCapture(options.gallery);
  if (existsSync(options.allowlist))
    throw new UsageError(
      `${options.allowlist} exists; seed writes only the first allowlist`,
    );
  requireFullCleanCapture(capture);
  writeAllowlist(
    options.allowlist,
    Object.fromEntries(
      capture.screens.map((entry) => [
        entry.name,
        entry.uiAudit.findings.map((finding) => finding.identity),
      ]),
    ),
  );
  console.log(
    `Seeded ${options.allowlist} from ${capture.screens.length} screens.`,
  );
  return 0;
}

function runPrune(options) {
  const capture = readCapture(options.gallery);
  const allowlist = readAllowlist(options.allowlist);
  requireFullCleanCapture(capture);
  const drop = new Set(
    judge(capture, allowlist, undefined).resolved.map(
      ({ screen, identity }) => `${screen}\n${identity}`,
    ),
  );
  writeAllowlist(
    options.allowlist,
    Object.fromEntries(
      Object.entries(allowlist.screens).map(([screen, ids]) => [
        screen,
        ids.filter((identity) => !drop.has(`${screen}\n${identity}`)),
      ]),
    ),
  );
  console.log(
    `Pruned ${drop.size} resolved entr${drop.size === 1 ? 'y' : 'ies'} from ${options.allowlist}.`,
  );
  return 0;
}

/**
 * One line per screen that passed only on its second capture, from the
 * capture's `secondCaptures` record. Informational: it never changes a
 * verdict, but a reader of the judge should see that the app was in an error
 * state there once.
 */
function transientLines(capture, screens) {
  const records = Array.isArray(capture.secondCaptures)
    ? capture.secondCaptures
    : [];
  // Its error surface is gone, but its photo lacks a file: not a pass.
  const incomplete = new Set(
    (Array.isArray(capture.lostFileCaptures)
      ? capture.lostFileCaptures
      : []
    ).map((record) => record?.screen),
  );
  return records
    .filter(
      (record) =>
        record?.second === 'passed' &&
        typeof record.screen === 'string' &&
        (!screens || screens.includes(record.screen)),
    )
    .map(
      (record) =>
        `TRANSIENT ${record.screen}: ${incomplete.has(record.screen) ? 'came up' : 'passed'} on a second capture after ${typeof record.identity === 'string' ? record.identity : 'an app error surface'}`,
    );
}

/**
 * One line per screen that came up without one of Station's own files, from the
 * capture's `lostFileCaptures`: what each capture lost, by exact path. A screen
 * whose second capture got every file is a note, so that one can see how often
 * it happens; a file the second capture lacks is a finding of that screen
 * (`lost-file:`), which the judge reports by itself.
 */
function lostFileLines(capture, screens) {
  const names = (files) =>
    files.map(({ path, error }) => `${path} (${error})`).join(', ');
  const outcomes = ({ files, secondFiles, second }) => {
    if (second === 'passed') return ['fine on the second capture'];
    if (second === 'budget-exhausted') return ['not captured again'];
    const later = Array.isArray(secondFiles) ? secondFiles : [];
    const before = new Set(files.map(({ path }) => path));
    const again = later.filter(({ path }) => before.has(path));
    const only = later.filter(({ path }) => !before.has(path));
    return [
      ...(second === 'failed' ? ['the second capture failed'] : []),
      ...(again.length > 0 ? [`lost on both captures: ${names(again)}`] : []),
      ...(only.length > 0
        ? [`lost only on the second capture: ${names(only)}`]
        : []),
    ];
  };
  const records = Array.isArray(capture.lostFileCaptures)
    ? capture.lostFileCaptures
    : [];
  return records
    .filter(
      ({ screen, files }) =>
        typeof screen === 'string' &&
        Array.isArray(files) &&
        (!screens || screens.includes(screen)),
    )
    .map(
      (record) =>
        `LOST FILE ${record.screen}: ${[
          ...(record.files.length > 0
            ? [`first capture without ${names(record.files)}`]
            : []),
          ...outcomes(record),
        ].join('; ')}`,
    );
}

function runCheck(options) {
  const capture = readCapture(options.gallery);
  const verdict = judge(
    capture,
    readAllowlist(options.allowlist),
    options.screens,
  );
  const lines = [
    ...transientLines(capture, options.screens),
    ...lostFileLines(capture, options.screens),
    ...formatVerdict(verdict, {
      partial: Boolean(options.screens) || capture.selection !== null,
    }),
  ];
  console.log(lines.join('\n'));
  if (options.summary)
    appendFileSync(
      options.summary,
      `\n### Gallery product assertions\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`,
    );
  return verdict.failures.length === 0 ? 0 : 1;
}

const NOT_RENDERED = 'capture-failed';
const NOT_CHECKED = new Set(['audit-error', 'audit-missing']);
const problemKey = ({ screen, identity }) => `${screen}\n${identity}`;
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** One line per finding identity, naming the screens that have it. */
function byIdentity(findings) {
  const groups = new Map();
  for (const { screen, identity } of findings)
    groups.set(identity, [...(groups.get(identity) ?? []), screen]);
  return [...groups]
    .sort(([, a], [, b]) => b.length - a.length)
    .map(
      ([identity, screens]) =>
        `- \`${identity}\` on ${count(screens.length, 'screen')}: ${screens.join(', ')}`,
    );
}

/**
 * The nightly's report, as data. `fresh` is null without an earlier gallery.
 * Both galleries are judged by today's rules and allowlist, so a rule change
 * does not read as new problems.
 */
export function reportFindings(capture, previous, allowlist) {
  const { failures } = judge(capture, allowlist);
  const problems = failures.filter(
    ({ identity }) => identity !== NOT_RENDERED && !NOT_CHECKED.has(identity),
  );
  const before = previous ? judge(previous, allowlist).failures : [];
  const known = new Set(before.map(problemKey));
  const now = new Set(problems.map(problemKey));
  // Gone only when the screen was checked again, not when it did not render.
  const unseen = new Set(
    failures
      .filter((failure) => !problems.includes(failure))
      .map(({ screen }) => screen),
  );
  return {
    checked: capture.screens.length - unseen.size,
    problems,
    fresh: previous
      ? problems.filter((problem) => !known.has(problemKey(problem)))
      : null,
    gone: before.filter(
      (problem) =>
        problem.identity !== NOT_RENDERED &&
        !NOT_CHECKED.has(problem.identity) &&
        !unseen.has(problem.screen) &&
        !now.has(problemKey(problem)),
    ).length,
    notRendered: failures.filter(({ identity }) => identity === NOT_RENDERED),
    notChecked: failures.filter(({ identity }) => NOT_CHECKED.has(identity)),
  };
}

function runReport(options) {
  const capture = readCapture(options.gallery);
  const lost = lostFileLines(capture);
  const report = reportFindings(
    capture,
    options.previous ? readCapture(options.previous) : null,
    readAllowlist(options.allowlist),
  );
  const { problems, fresh, notRendered, notChecked } = report;
  const label = options.previousLabel ?? 'the last nightly';
  const screens = new Set(problems.map(({ screen }) => screen)).size;
  const total = `${count(problems.length, 'product problem')} on ${count(screens, 'screen')}`;
  const change = fresh
    ? `${fresh.length} new since ${label}, ${report.gone} gone`
    : 'no earlier nightly to compare with';
  const lines = [
    `## Gallery: ${total} (${change})`,
    '',
    `Touch targets, overflow and accessibility on ${count(report.checked, 'checked screen')}. Report only: these problems do not fail the nightly.`,
  ];
  if (notChecked.length > 0)
    lines.push(
      '',
      `### NOT CHECKED: ${count(notChecked.length, 'screen')}`,
      '',
      'The checks did not run on these rendered screens, so this fails.',
      '',
      ...notChecked.map(
        ({ screen, detail }) => `- ${screen}: ${String(detail).split('\n')[0]}`,
      ),
    );
  if (lost.length > 0)
    lines.push(
      '',
      `### Station's own files that did not load: ${count(lost.length, 'screen')}`,
      '',
      ...lost.map((line) => `- ${line.replace('LOST FILE ', '')}`),
    );
  const allNew = fresh !== null && fresh.length === problems.length;
  if (fresh?.length)
    lines.push(
      '',
      `### New since ${label}${allNew ? ' (every current problem)' : ''}`,
      '',
      ...byIdentity(fresh),
    );
  if (problems.length > 0 && !allNew)
    lines.push('', '### All current problems', '', ...byIdentity(problems));
  if (notRendered.length > 0)
    lines.push(
      '',
      `Not checked because they failed to render: ${notRendered.map(({ screen }) => screen).join(', ')}`,
    );
  console.log(lines.join('\n'));
  if (options.summary)
    appendFileSync(options.summary, `\n${lines.join('\n')}\n`);
  // Annotations: shown on the run page without opening a log.
  if (problems.length > 0) {
    const named = fresh?.length ? fresh : problems;
    console.log(
      `::warning title=Gallery product problems::${total} (${change}). ${fresh?.length ? 'New: ' : ''}${named
        .slice(0, 10)
        .map(({ screen, identity }) => `${screen}: ${identity}`)
        .join(
          '; ',
        )}${named.length > 10 ? `; and ${named.length - 10} more in the summary` : ''}`,
    );
  }
  if (notChecked.length === 0) return 0;
  console.log(
    `::error title=Gallery product checks did not run::The touch-target, overflow and accessibility checks did not run on ${count(notChecked.length, 'screen')}: ${notChecked.map(({ screen }) => screen).join(', ')}`,
  );
  return 1;
}

function runAdopt(options) {
  const capture = readCapture(options.gallery);
  const allowlist = readAllowlist(options.allowlist);
  const captured = new Map(capture.screens.map((entry) => [entry.name, entry]));
  const adopted = {};
  for (const name of options.screens) {
    if (Object.hasOwn(allowlist.screens, name))
      throw new UsageError(
        `${name} is already in ${options.allowlist}; adopt only lists a screen the allowlist does not name`,
      );
    const entry = captured.get(name);
    const unusable = entry ? unusableScreen(entry) : null;
    if (!entry || unusable)
      throw new UsageError(
        `${name} was not captured and audited in this gallery${unusable ? ` (${unusable.identity})` : ''}`,
      );
    adopted[name] = entry.uiAudit.findings.map(({ identity }) => identity);
  }
  writeAllowlist(options.allowlist, { ...allowlist.screens, ...adopted });
  for (const [name, identities] of Object.entries(adopted))
    console.log(`Adopted ${name}: ${identities.length} finding(s).`);
  console.log(
    'The allowlist-ceiling check accepts these only for screens new to the base revision.',
  );
  return 0;
}

const RUNNERS = {
  check: runCheck,
  report: runReport,
  prune: runPrune,
  growth: runGrowth,
  seed: runSeed,
  adopt: runAdopt,
};

export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv);
    return await RUNNERS[options.mode](options);
  } catch (error) {
    console.error(
      `gallery-ui-findings: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
}

let isMain = false;
try {
  isMain =
    realpathSync(resolve(process.argv[1] ?? '')) ===
    realpathSync(fileURLToPath(import.meta.url));
} catch {
  // A missing entry path cannot be this module's executable invocation.
}
if (isMain)
  main().then((code) => {
    process.exitCode = code;
  });
