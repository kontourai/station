/**
 * UI copy style ratchet: user-facing strings in `src-ui/src` may not gain
 * internal vocabulary, filler, issue numbers or the other wording patterns
 * `docs/guides/ui-copy.md` retires.
 *
 * It reads exactly the copy `scripts/ui-copy-length.mjs` reads (the shared
 * `collectUiCopy` extractor), plus single-word element text and copy-bearing
 * attributes (`Loading...`, a `Legacy` badge) and accessible names
 * (`aria-label`, `alt`, an `ariaLabel` prop, and `ariaLabel`/`'aria-label'`
 * object properties), which a screen reader speaks. Known gap: a single-word
 * literal outside those places (`const label = 'Legacy'`) is not read,
 * because there it is almost always an identifier. Comments, identifiers,
 * class names, `code`/`pre`/`kbd` text, log calls and test files are not
 * copy. Finding kinds, each counted per file:
 *
 * - `jargon:<word>`: a word from `JARGON` (whole word, any case).
 * - `issue-ref`: `station#1234`, `archive#1234`, or a bare `#123` to `#99999`.
 * - `filler`: a phrase from `FILLER`, or `!` ending a sentence.
 * - `not-just`: "not just" or "not only".
 * - `ascii-ellipsis`: `...` where `…` belongs.
 * - `emoji`: an Extended_Pictographic character. ©, ®, ™, arrows and
 *   geometric shapes are typography, not emoji.
 * - `em-dash`: a string containing " — ". DESIGN.md prefers a full stop.
 * - `load-variant`: a failed read worded other than "Couldn't load {thing}":
 *   "Could not load", "Couldn’t load" (curly), "Unable to load" or "Failed to
 *   load". One phrase per state (CONSISTENCY K); the retry is the Retry
 *   button, and a refresh that failed over held rows says "Couldn't refresh".
 * - `retry-filler`: "Try again in a moment", a sentence that tells the reader
 *   to do what the Retry control already offers. Say "Still starting" for a
 *   real wait, or nothing.
 * - `status-prefix`: a string that opens with "Error:" or "Warning:". The
 *   icon and tone carry severity; a toast, notice or card does not repeat it
 *   as a word.
 * - `http-status`: "HTTP 503" in rendered text. Say what happened to the
 *   person's work; the code belongs in a details disclosure or a log.
 * - `slug`: visible text (an element's text, a `title` or `label`) that is
 *   nothing but a kebab-case id ("built-in", "built-in-coding"), or holds one
 *   of three or more parts in a sentence ("Failure for built-in-coding"). Show
 *   the name the person gave it, not the id behind it. Placeholders and
 *   other attribute values are examples or identifiers, not shown names, and
 *   are not read.
 * - `title-case`: consecutive capitalized copy words, excluding named products.
 * - `retired-work-status`: a case-sensitive status label that the shared
 *   work vocabulary replaces.
 * - `title-dup`: a JSX element whose literal `title` equals its own
 *   non-empty literal visible text. The tooltip repeats what is already on
 *   screen. An icon-only control's `title` matching its `aria-label` is not
 *   counted: there the tooltip is the only hover hint. Truncated text that
 *   needs the tooltip is not detectable from source, so the baseline absorbs
 *   those.
 *
 * Each kind counts strings, not occurrences: a string with two jargon words
 * adds one to each word's count.
 *
 * Ratchet semantics match ui-copy-length: the gate fails only when a file's
 * count for a kind grows or a new file appears with findings. A shrinking
 * count passes and prints a hint to tighten the baseline with `--update`.
 * Fix a failure by rewriting the copy, not by widening the baseline.
 *
 *   node scripts/ui-copy-style.mjs            # check
 *   node scripts/ui-copy-style.mjs --update   # rewrite the baseline
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-api';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import {
  collectUiCopy,
  compareUiCopy,
  jsxTextRun,
  parseUiSource,
  uiCopyFiles,
} from './ui-copy-length.mjs';

const BASELINE_PATH = 'scripts/ui-copy-style-baseline.json';
const REMEDY =
  'Rewrite the copy in the user’s words; do not widen the baseline. See docs/guides/ui-copy.md.';

/**
 * Internal vocabulary that narrates the system instead of telling the user
 * what happened (SPEC copy rule 2, docs/guides/ui-copy.md). Each entry is a
 * finding key and the whole-word pattern that matches it in any case.
 * `binding` excludes key and keyboard bindings; `lease` is a whole word, so
 * "release" never matches. "Secret binding" is a product name (the secret
 * binding administration surface) that `binding` still counts; its existing
 * uses sit in the baseline rather than in an exception here.
 */
export const JARGON = Object.freeze({
  authority: /\bauthorit(?:y|ies|ative)\b/i,
  admitted: /\badmitted\b/i,
  projection: /\bprojections?\b/i,
  receipt: /\breceipts?\b/i,
  reconcile: /\breconcil(?:e|es|ed|ing|iation)\b/i,
  converge: /\bconverg(?:e|es|ed|ing|ence)\b/i,
  durable: /\bdurabl[ey]\b/i,
  're-anchor': /\bre-?anchor(?:s|ed|ing)?\b/i,
  legacy: /\blegacy\b/i,
  interim: /\binterim\b/i,
  canonical: /\bcanonical(?:ly)?\b/i,
  seam: /\bseams?\b/i,
  lease: /\bleas(?:e|es|ed)\b/i,
  custody: /\bcustody\b/i,
  enrolled: /\benrol(?:l|ls|led|ling|ment|ments|lment|lments)?\b/i,
  'terminal state': /\bterminal states?\b/i,
  binding: /(?<!\bkey\s|\bkeyboard\s|\bshortcut\s)\bbindings?\b/i,
});

/** Filler and hype (SPEC copy rule 6). `!` is matched separately. */
export const FILLER = Object.freeze([
  /\blet['’]s\b/i,
  /\bsimply\b/i,
  /\bseamless(?:ly)?\b/i,
  /\beffortless(?:ly)?\b/i,
  /\b(?:wh)?oops\b/i,
  /\bsupercharg(?:e|es|ed|ing)\b/i,
  // "Unlock" is a real verb for a vault or a device; only the hype phrases
  // count.
  /\bunlock (?:more|new|the full|the power)\b/i,
  /\bplease\b/i,
  // A sentence ending in `!`, not `!=` or `!important`.
  /[\p{L}\p{N})’'"]!+(?=\s|$|["')”’])/u,
]);

// Three to five digits: a six-digit `#000000` is a color, not an issue.
const ISSUE_REF = /\b(?:station|archive)#\d+\b|(?<![\w&/])#\d{3,5}\b/i;
const NOT_JUST = /\bnot (?:just|only)\b/i;
const ASCII_ELLIPSIS = /\.\.\./;
// Typographic marks, arrows and geometric shapes (a `▶` disclosure caret)
// are Extended_Pictographic but not emoji.
const EMOJI = /(?![©®™←-⇿■-◿])\p{Extended_Pictographic}/u;
const EM_DASH = / — /;
// The one phrase is "Couldn't load" (straight apostrophe); these are the
// variants it replaces.
const LOAD_VARIANT =
  /\b(?:could not|unable to|failed to) load\b|\bcouldn\u2019t load\b|\bcould not be loaded\b|\bcouldn(?:'|\u2019)t be loaded\b/i;
const RETRY_FILLER = /\btry again in a moment\b/i;
const STATUS_PREFIX = /^(?:Error|Warning):(?:\s|$)/;
const HTTP_STATUS = /\bHTTP \d{3}\b/;
// A whole string that is an id ("built-in", "built-in-coding"), or three or
// more kebab parts inside a sentence ("Failure for built-in-coding"). Two parts
// inside a sentence are ordinary compounds ("read-only"), so they pass.
const SLUG_ALONE = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const SLUG_IN_TEXT =
  /(?<![\w./@:-])[a-z0-9]+(?:-[a-z0-9]+){2,}(?![\w/@:-]|\.\w)/;
const SLUG = {
  test: (text) => SLUG_ALONE.test(text) || SLUG_IN_TEXT.test(text),
};
const RETIRED_WORK_STATUS =
  /^(?:Running|Needs attention|Stopped|Done)(?:$| ·|:| \(\d+\)$)/;
// These owners render work lifecycle. Setup, health and automation labels
// have their own vocabulary, including Needs attention and Done.
const WORK_STATUS_PATH =
  /^src-ui\/src\/(?:components\/(?:status|inbox-row|chat|chat-dock(?!\/TerminalRunNotes\.tsx$)|flow|scheduler)\/|components\/(?:ProjectTaskBoard\.tsx|TaskPlanProgress\.tsx|room\/RoomAgentActivity\.tsx|home\/HomeCoordinatorCard\.tsx|project-sidebar\/ProjectSidebarRow\.tsx)$|views\/(?:home\/work-status\.ts|project-page\/(?:taskStatusPresentation\.ts|ProjectRoomCoordinator\.tsx))$|views\/(?:personal-board\/board-templates\.ts|schedule\/AutomationRunsSection\.tsx|project-page\/Project(?:OverviewSection|TasksSection)\.tsx)$|workspace-panes\/AgentsWorkspacePane\.tsx$|utils\/child-work-display\.ts$)/;
const DONE_ACTION = /^(?:text:(?:button|Button))$/;
const VISIBLE_NAME_KEY =
  /^(?:text:|attr:(?:title|label)$|prop:(?:title|label)$)/;

const THIRD_PARTY_NAMES = [
  'Anthropic',
  'Apple',
  'ChatGPT',
  'Claude',
  'Claude Code',
  'Claude Opus',
  'Codex',
  'Docker',
  'Gemini',
  'Gemini Pro',
  'Git',
  'GitHub',
  'GitHub Actions',
  'GitHub Copilot',
  'GitLab',
  'Google Drive',
  'iOS',
  'Kiro',
  'Kontour',
  'Linux',
  'Live Activities',
  'macOS',
  'Ollama',
  'OpenAI',
  'OpenCode',
  'Sign in with Apple',
  'Visual Studio',
  'Visual Studio Code',
  'Wi-Fi',
  'Windows',
  'Android',
];
function glossaryNames() {
  const glossary = readFileSync(
    new URL('../docs/glossary.md', import.meta.url),
    'utf8',
  );
  const labels = glossary
    .split(/^## User-facing labels\s*$/m)[1]
    ?.split(/^## /m)[0];
  const runningText = labels?.match(
    /^\| Casing in running text \| ([^|]+)/m,
  )?.[1];
  const roles = labels?.match(/Project roles keep their names: ([^|\n]+)/)?.[1];
  if (!labels || !runningText || !roles)
    throw new Error(
      'Missing UI labels, running-text casing or Project roles in the glossary',
    );
  const boldTerms = (text) =>
    [...text.matchAll(/\*\*([^*]+)\*\*/g)].map((match) => match[1]);
  const runningNames = boldTerms(runningText);
  const pluralNames = runningNames
    .filter((name) => new RegExp(String.raw`\b${name}s\b`).test(labels))
    .map((name) => `${name}s`);
  const roleNames = roles.split(',').map((role) => role.trim());
  const namedLabels = new Set(['Basis', 'Do Not Track']);
  return [
    ...runningNames,
    ...pluralNames,
    ...roleNames,
    ...roleNames.map((role) => `${role}s`),
    ...boldTerms(labels).filter((term) => namedLabels.has(term)),
  ];
}

const names = [...new Set([...glossaryNames(), ...THIRD_PARTY_NAMES])]
  .sort((a, b) => b.length - a.length)
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const PROPER_NAME = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:${names.join('|')})(?![\p{L}\p{N}])`,
  'gu',
);
const KEY_NAMES =
  /\b(?:(?:Ctrl|Control|Cmd|Command|Alt|Option|Shift|Meta)[+/])+(?:[A-Z0-9]|Enter|Esc|Escape|Return|Tab|Space|Arrow(?:Left|Right|Up|Down))\b|[⌘⌥⇧⌃]+[A-Z0-9←→↑↓]|\b(?:Enter|Esc|Escape|Shift|Return|Tab|Space|Ctrl|Cmd|Alt|Option|Arrow(?:Left|Right|Up|Down)|(?:Left|Right|Up|Down) Arrow)\b/g;
const TITLE_WORD = String.raw`\p{Lu}\p{Ll}+(?:['’]\p{Ll}+)?(?![\p{L}\p{N}])`;
const TITLE_CASE = new RegExp(
  String.raw`(?:(?<![\p{L}\p{N}])${TITLE_WORD}(?:\s+(?:a|an|and|as|at|by|for|from|in|of|on|or|the|to|with|\x00))*[\s/&-]+|(?:^|[.!?…›]\s*)(?:\x00\s+)+)${TITLE_WORD}`,
  'u',
);

/** Style findings for one piece of copy, one per kind it matches. */
export function styleKinds(text) {
  const kinds = [];
  for (const [word, pattern] of Object.entries(JARGON))
    if (pattern.test(text)) kinds.push(`jargon:${word}`);
  if (ISSUE_REF.test(text)) kinds.push('issue-ref');
  if (FILLER.some((pattern) => pattern.test(text))) kinds.push('filler');
  if (NOT_JUST.test(text)) kinds.push('not-just');
  if (ASCII_ELLIPSIS.test(text)) kinds.push('ascii-ellipsis');
  if (EMOJI.test(text)) kinds.push('emoji');
  if (EM_DASH.test(text)) kinds.push('em-dash');
  if (TITLE_CASE.test(text.replace(KEY_NAMES, ' ').replace(PROPER_NAME, '\0')))
    kinds.push('title-case');
  if (LOAD_VARIANT.test(text)) kinds.push('load-variant');
  if (RETRY_FILLER.test(text)) kinds.push('retry-filler');
  if (STATUS_PREFIX.test(text)) kinds.push('status-prefix');
  if (HTTP_STATUS.test(text)) kinds.push('http-status');
  return kinds;
}

const normalizeText = (text) => text.replace(/\s+/g, ' ').trim();

/** The literal text of a string-valued JSX attribute, if it has one. */
function literalAttribute(opening, ast, name) {
  for (const attribute of opening.attributes.properties) {
    if (
      !ts.isJsxAttribute(attribute) ||
      attribute.name.getText(ast) !== name ||
      !attribute.initializer
    )
      continue;
    const initializer = attribute.initializer;
    const expression = ts.isJsxExpression(initializer)
      ? initializer.expression
      : initializer;
    if (
      expression &&
      (ts.isStringLiteral(expression) ||
        ts.isNoSubstitutionTemplateLiteral(expression))
    )
      return normalizeText(expression.text);
  }
  return undefined;
}

/**
 * Elements whose literal `title` repeats their own non-empty literal visible
 * text. Only literal values compare: an interpolated title may say more than
 * the text it sits on. `aria-label` is deliberately not compared: on an
 * icon-only button the tooltip is the only hover hint for its name.
 */
export function titleDuplicates(
  file,
  source,
  ast = parseUiSource(file, source),
) {
  const found = [];
  function visit(node) {
    const opening = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : undefined;
    if (opening && ts.isJsxElement(node)) {
      const title = literalAttribute(opening, ast, 'title');
      if (title && title === normalizeText(jsxTextRun(node, ast)))
        found.push(title);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return found;
}

/** Every style finding in one source file: `{ kind, text }`. */
export function inspectUiCopyStyle(file, source) {
  const findings = [];
  const ast = parseUiSource(file, source);
  for (const { key, text } of collectUiCopy(file, source, {
    words: true,
    accessibleNames: true,
    ast,
  })) {
    for (const kind of styleKinds(text)) findings.push({ kind, text });
    if (
      WORK_STATUS_PATH.test(file) &&
      !key.startsWith('literal:') &&
      RETIRED_WORK_STATUS.test(text) &&
      !(text === 'Done' && DONE_ACTION.test(key))
    )
      findings.push({ kind: 'retired-work-status', text });
    if (VISIBLE_NAME_KEY.test(key) && SLUG.test(text))
      findings.push({ kind: 'slug', text });
  }
  for (const text of titleDuplicates(file, source, ast))
    findings.push({ kind: 'title-dup', text });
  return findings;
}

/**
 * What a rewritten baseline would add over the one on disk: any per-file,
 * per-kind count that grows, or a file that appears. `--update` may tighten a
 * baseline; it may not quietly accept new findings.
 */
export function baselineGrowth(counts, previous) {
  return compareUiCopy(counts, previous, 'UI copy style').added;
}

/** Per-file kind counts, plus the texts behind each count for messages. */
export function uiCopyStyleInventory(root = process.cwd()) {
  const counts = {};
  const texts = {};
  for (const file of uiCopyFiles(root, [
    'packages/basis-pane/src',
    'packages/board-pane/src',
    'packages/connect/src',
    'packages/sdk/src',
  ])) {
    const source = readFileSync(resolve(root, file), 'utf8');
    for (const { kind, text } of inspectUiCopyStyle(file, source)) {
      if (file.startsWith('packages/') && kind !== 'title-case') continue;
      counts[file] ??= {};
      texts[file] ??= {};
      counts[file][kind] = (counts[file][kind] ?? 0) + 1;
      texts[file][kind] ??= [];
      texts[file][kind].push(text);
    }
  }
  return { counts, texts };
}

const truncate = (text, max = 120) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

function main() {
  const { counts, texts } = uiCopyStyleInventory();
  if (process.argv.includes('--update')) {
    const previous = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')).files;
    const growth = baselineGrowth(counts, previous);
    if (growth.length > 0 && !process.argv.includes('--allow-growth')) {
      for (const g of growth)
        console.error(`${g.file}: ${g.key} (+${g.added})`);
      console.error(
        'Refusing to write a baseline that grows. Rewrite the copy, or pass --allow-growth for a deliberate, reviewed absorb.',
      );
      process.exitCode = 1;
      return;
    }
    const total = Object.values(counts)
      .flatMap((byKind) => Object.values(byKind))
      .reduce((sum, count) => sum + count, 0);
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify({ version: 1, files: counts }, null, 2)}\n`,
    );
    console.log(
      `UI copy style: baseline rewritten, ${total} finding(s) in ${Object.keys(counts).length} file(s).`,
    );
    return;
  }
  const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  if (baseline.version !== 1)
    throw new Error('Unsupported UI copy style baseline version');
  const { added, reduced } = compareUiCopy(
    counts,
    baseline.files,
    'UI copy style',
  );
  for (const finding of added) {
    console.error(
      `${finding.file}: ${finding.key} (+${finding.added}). One of:`,
    );
    for (const text of texts[finding.file][finding.key])
      console.error(`  "${truncate(text)}"`);
    console.error(`  ${REMEDY}`);
  }
  if (reduced.length)
    console.log(
      `${reduced.length} file/kind count(s) are below the baseline; tighten it with \`node scripts/ui-copy-style.mjs --update\`.`,
    );
  console.log(`UI copy style: ${added.length} new style finding(s).`);
  if (added.length) process.exitCode = 1;
}

function hasRetiredAgentModelCopy(root = process.cwd()) {
  const retired = /\b(?:Engine (?:&|&amp;) model|Run setup|Current Agent)\b/;
  const files = execFileSyncBounded(
    'git',
    ['ls-files', '-co', '--exclude-standard', '-z', '--', 'src-ui'],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  ).split('\0');
  let found = false;
  for (const file of new Set(files)) {
    if (!/\.(?:[cm]?[jt]sx?|css|html|json|md|svg)$/.test(file)) continue;
    const path = resolve(root, file);
    if (!existsSync(path)) continue;
    const match = readFileSync(path, 'utf8').match(retired)?.[0];
    if (!match) continue;
    const replacement =
      match === 'Run setup' ? 'Run settings' : 'Agent & model';
    console.error(
      `${file}: retired agent and model copy "${match}". Use "${replacement}".`,
    );
    found = true;
  }
  return found;
}

if (invokedDirectly(import.meta.url)) {
  if (hasRetiredAgentModelCopy()) process.exitCode = 1;
  else main();
}
