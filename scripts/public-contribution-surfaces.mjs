/**
 * Public contribution surfaces are a small, user-facing contract spread over
 * GitHub forms, the PR handoff, contributor routing, ownership, and Pages.
 * Parse those sources here instead of relying on review memory or prose alone.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { BACKLOG_POLICY } from './backlog-priority-policy.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

export const OWNER = '@briananderson1222';
/** Labels only maintainers may apply after they classify the report. */
export const REPORTER_INELIGIBLE_LABELS = Object.freeze([
  ...BACKLOG_POLICY.classificationLabels,
]);
export const TRUST_ROOTS = Object.freeze([
  '.github/CODEOWNERS',
  '.github/ISSUE_TEMPLATE/',
  '.github/pull_request_template.md',
  '.github/workflows/',
  '.github/actionlint.yaml',
  '.github/labels.json',
  'scripts/actionlint-gate.mjs',
  'scripts/browser-journeys-report.mjs',
  'scripts/lib/ci-runners.mjs',
  'scripts/ci-workflow-governance.mjs',
  'scripts/dependency-advisory-policy.mjs',
  'scripts/native-advisory-gate.mjs',
  'scripts/release-advisory-window.mjs',
  'scripts/nightly-security-exception.mjs',
  'scripts/dependency-advisory-exceptions.json',
  'scripts/issue-lifecycle-reducer.mjs',
  'scripts/main-health-comment-policy.mjs',
  'scripts/main-health-schedules.mjs',
  'scripts/issue-availability.mjs',
  'scripts/source-availability-driver.mjs',
  'scripts/source-size-baseline.json',
  'scripts/lib/github-merged-issue-facts.mjs',
  'scripts/label-manifest.mjs',
  'scripts/generate-issue-lifecycle-reference.mjs',
  'scripts/codeql-sarif-policy.mjs',
  'scripts/codeql-sarif-normalize.mjs',
  'SECURITY.md',
  'docs/privacy-policy.md',
  'docs/guides/dependency-security.md',
  'src-server/services/privacy-inventory.ts',
  'src-server/services/usage-telemetry-inventory.ts',
  'src-desktop/gen/apple/PrivacyInfo.xcprivacy',
  'scripts/apply-android-release-signing.mjs',
  'scripts/check-ios-store-profile.mjs',
  'scripts/check-mobile-package.mjs',
  'scripts/release-artifacts.mjs',
  'scripts/lib/release-artifacts.mjs',
  'scripts/lib/native-release-config.mjs',
  'scripts/native-update-feed.mjs',
  'scripts/verify-android-apk-signature.mjs',
  'scripts/verify-android-aab-signature.mjs',
  'scripts/verify-release-checksums.sh',
  'schemas/release-artifact-manifest.schema.json',
  'src-desktop/tauri.conf.json',
  // Everybody who installs runs these from `main`, without a release between.
  'install.sh',
  'install.ps1',
]);

const REQUIRED_CONTACTS = new Map([
  [
    'Security Report',
    'https://github.com/kontourai/station/security/advisories/new',
  ],
  ['Get Support', 'https://kontourai.io/support/'],
  [
    'Contribution Guide',
    'https://github.com/kontourai/station/blob/main/CONTRIBUTING.md',
  ],
]);
const PRIVACY_WARNING = /do not include secrets[\s\S]*unredacted logs/i;
const ROUTES = [
  'Issue-first',
  'Safe-direct',
  'Discuss-first',
  'Support',
  'Security',
];

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readText(path, read) {
  try {
    const content = read(path, 'utf8');
    return typeof content === 'string' ? content : content.toString('utf8');
  } catch {
    return null;
  }
}

export function parseYamlDocument(path, read = readFileSync) {
  const source = readText(path, read);
  if (source === null) return { error: `missing ${path}` };
  try {
    const document = load(source);
    return isRecord(document)
      ? { document, source }
      : { error: `${path} must be a YAML mapping` };
  } catch (error) {
    return { error: `${path} is invalid YAML: ${error.message}` };
  }
}

function bodyEntries(form) {
  return Array.isArray(form.body) ? form.body.filter(isRecord) : [];
}

function fieldById(form, id) {
  return bodyEntries(form).find((entry) => entry.id === id);
}

function requiredField(form, id, findings, formName) {
  const field = fieldById(form, id);
  if (!field) {
    findings.push(`${formName} must include '${id}'.`);
    return;
  }
  if (field.validations?.required !== true) {
    findings.push(`${formName} field '${id}' must be required.`);
  }
}

function serializedForm(form) {
  try {
    return JSON.stringify(form);
  } catch {
    return '';
  }
}

function validateContacts(config, findings) {
  if (config.blank_issues_enabled !== false) {
    findings.push('Issue-template config must disable blank issues.');
  }
  if (!Array.isArray(config.contact_links)) {
    findings.push('Issue-template config must define contact_links.');
    return;
  }
  const contacts = new Map();
  for (const entry of config.contact_links) {
    if (
      !isRecord(entry) ||
      typeof entry.name !== 'string' ||
      typeof entry.url !== 'string'
    ) {
      findings.push(
        'Every issue-template contact link must have string name and url fields.',
      );
      continue;
    }
    contacts.set(entry.name, entry.url);
  }
  for (const [name, url] of REQUIRED_CONTACTS) {
    if (contacts.get(name) !== url) {
      findings.push(
        `Issue-template contact '${name}' must target its canonical route.`,
      );
    }
  }
  if (contacts.size !== REQUIRED_CONTACTS.size) {
    findings.push(
      'Issue-template config must expose exactly security, support, and contribution contacts.',
    );
  }
}

function validateBugForm(form, findings) {
  const source = serializedForm(form);
  if (!PRIVACY_WARNING.test(source)) {
    findings.push(
      'Bug form must warn reporters not to include private or unredacted diagnostics.',
    );
  }
  for (const id of [
    'user-impact',
    'observed-behavior',
    'build-identity',
    'platform-install',
    'frequency',
    'recent-change',
    'redacted-diagnostic',
    'prior-issue',
  ]) {
    requiredField(form, id, findings, 'Bug form');
  }
}

const TROUBLESHOOT_LABEL = 'reported:troubleshoot';

/**
 * The Troubleshoot flow prefills this form by field id, so a renamed or
 * dropped id silently empties part of every agent-filed report.
 */
function validateTroubleshootForm(form, findings) {
  const source = serializedForm(form);
  if (!PRIVACY_WARNING.test(source)) {
    findings.push(
      'Troubleshoot form must warn reporters not to include private or unredacted diagnostics.',
    );
  }
  for (const id of [
    'user-impact',
    'diagnosis',
    'observed-behavior',
    'build-identity',
    'environment-details',
  ]) {
    requiredField(form, id, findings, 'Troubleshoot form');
  }
  for (const id of [
    'redacted-diagnostic',
    'prior-issue',
    'remedy-applied',
    'diagnosed-by',
  ]) {
    if (!fieldById(form, id))
      findings.push(`Troubleshoot form must include '${id}'.`);
  }
  if (
    !Array.isArray(form.labels) ||
    !form.labels.includes(TROUBLESHOOT_LABEL)
  ) {
    findings.push(`Troubleshoot form must apply '${TROUBLESHOOT_LABEL}'.`);
  }
}

function validateFormLabels(form, formName, findings) {
  if (!Array.isArray(form.labels)) {
    findings.push(`${formName} must define a labels array.`);
    return;
  }
  for (const label of form.labels) {
    const reporterIneligible = REPORTER_INELIGIBLE_LABELS.find(
      (forbidden) =>
        typeof label === 'string' &&
        forbidden.localeCompare(label, undefined, { sensitivity: 'accent' }) ===
          0,
    );
    if (typeof label !== 'string' || reporterIneligible) {
      findings.push(
        reporterIneligible
          ? `${formName} must not assign reporter-ineligible label '${reporterIneligible}'.`
          : `${formName} labels must be strings.`,
      );
      return;
    }
  }
}

function validateFeatureForm(form, findings) {
  const source = serializedForm(form);
  if (!PRIVACY_WARNING.test(source)) {
    findings.push(
      'Feature form must warn reporters not to include private or unredacted diagnostics.',
    );
  }
  for (const id of [
    'problem',
    'workaround',
    'core-or-extension',
    'non-goals',
    'alternatives',
  ]) {
    requiredField(form, id, findings, 'Feature form');
  }
  const solution = fieldById(form, 'proposed-solution');
  if (!solution) {
    findings.push('Feature form must include an optional proposed solution.');
  } else if (solution.validations?.required === true) {
    findings.push('Feature form proposed solution must remain optional.');
  }
  if (
    /\b(?:priority|priorities|prioritize|prioritise|triage|disposition)\b/i.test(
      source,
    )
  ) {
    findings.push(
      'Feature form must not assign priority or disposition fields.',
    );
  }
}

export function parseCodeowners(source) {
  const entries = [];
  const findings = [];
  for (const [index, rawLine] of source.split('\n').entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const fields = line.split(/\s+/);
    if (fields.length !== 2) {
      findings.push(
        `CODEOWNERS line ${index + 1} must contain one path and one owner.`,
      );
      continue;
    }
    entries.push({ line: index + 1, path: fields[0], owner: fields[1] });
  }
  return { entries, findings };
}

function validateCodeowners(source, root, exists, findings) {
  const parsed = parseCodeowners(source);
  findings.push(...parsed.findings);
  const expected = new Set(TRUST_ROOTS);
  const actual = new Set();
  for (const entry of parsed.entries) {
    actual.add(entry.path);
    if (
      entry.path === '/' ||
      entry.path.includes('*') ||
      entry.path.includes('?')
    ) {
      findings.push(
        `CODEOWNERS line ${entry.line} must not use a broad root or wildcard.`,
      );
    }
    if (entry.owner !== OWNER) {
      findings.push(
        `CODEOWNERS line ${entry.line} must be owned only by ${OWNER}.`,
      );
    }
    if (!expected.has(entry.path)) {
      findings.push(
        `CODEOWNERS path '${entry.path}' is not an approved narrow trust root.`,
      );
    }
    if (!exists(resolve(root, entry.path))) {
      findings.push(`CODEOWNERS path '${entry.path}' does not exist.`);
    }
  }
  for (const path of expected) {
    if (!actual.has(path))
      findings.push(`CODEOWNERS is missing trust root '${path}'.`);
  }
  if (actual.size !== parsed.entries.length) {
    findings.push('CODEOWNERS must not duplicate a trust-root entry.');
  }
}

/**
 * A module imported INTO an `actions/github-script` step is not an ordinary
 * script: it is evaluated in the same process as that step's authenticated
 * octokit, so it can do anything the job's token can. That is the same
 * privilege the workflow file itself carries, and `.github/workflows/` is a
 * trust root — so the module must be one too, or the ownership boundary ends
 * at the `import()` call.
 *
 * Derived rather than listed, because the registry above cannot notice an
 * omission: `validateCodeowners` only asserts CODEOWNERS and `TRUST_ROOTS`
 * agree with each other, which both do while a new privileged module is
 * missing from both (#1811 shipped exactly that).
 *
 * Deliberately NOT covered: `run: node scripts/x.mjs`. A subprocess holds no
 * token unless one is passed to it explicitly, and most of those scripts are
 * ordinary build steps. The privilege here comes from sharing the process.
 *
 * Two checks, because a path a gate cannot read is not a path it can approve:
 *
 * 1. Every `import()`/`require()` in a github-script body must name either a
 *    literal path under `${process.env.GITHUB_WORKSPACE}` — the shape both
 *    call sites use today — or a bare package specifier, which loads no
 *    repository file and so raises no ownership question. A computed
 *    specifier (a template segment, string concatenation) is REFUSED rather
 *    than skipped, because the registry cannot follow it; that refusal is the
 *    only thing standing between this gate and a module loaded under a name
 *    assembled at runtime.
 * 2. Any literal `scripts/**.mjs` named anywhere in the body must be a trust
 *    root, comments included.
 *
 * Together these also cover a path outside `scripts/` and a non-`.mjs`
 * extension, each of which the second check alone missed silently.
 * Over-strict is the correct direction for a trust gate: a false positive
 * costs one line in the registry, a false negative is unowned privileged code.
 *
 * Still NOT covered: a github-script step reached through a composite action
 * (`uses: ./.github/actions/...`), since this walks workflow steps only. No
 * composite action exists in this repository today.
 */
const GITHUB_SCRIPT_ACTION = 'actions/github-script@';
const SCRIPT_MODULE_REFERENCE =
  /(scripts\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\.mjs)/g;
const MODULE_LOAD_CALL = /\b(?:import|require)\s*\(([^)]*)\)/g;
/** A quoted literal with no interpolation and no escapes. */
const LITERAL_SPECIFIER = /^(['"`])([^'"`$\\]*)\1$/;
const WORKSPACE_MODULE_PATH =
  /^`\$\{process\.env\.GITHUB_WORKSPACE\}\/([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)`$/;

function validateWorkflowImportedModules(root, read, list, findings) {
  const directory = resolve(root, '.github/workflows');
  let entries;
  try {
    entries = list(directory);
  } catch {
    findings.push('Missing .github/workflows.');
    return;
  }
  const trusted = new Set(TRUST_ROOTS);
  for (const entry of [...entries].map(String).sort()) {
    if (!entry.endsWith('.yml') && !entry.endsWith('.yaml')) continue;
    const parsed = parseYamlDocument(resolve(directory, entry), read);
    if (parsed.error) {
      findings.push(`.github/workflows/${entry}: ${parsed.error}`);
      continue;
    }
    const jobs = isRecord(parsed.document?.jobs) ? parsed.document.jobs : {};
    for (const job of Object.values(jobs)) {
      const steps = Array.isArray(job?.steps) ? job.steps : [];
      for (const step of steps) {
        if (!String(step?.uses ?? '').startsWith(GITHUB_SCRIPT_ACTION))
          continue;
        const script = String(step?.with?.script ?? '');
        const modules = new Set();
        for (const [, specifier] of script.matchAll(MODULE_LOAD_CALL)) {
          const argument = specifier.trim();
          const workspace = WORKSPACE_MODULE_PATH.exec(argument);
          if (workspace) {
            modules.add(workspace[1]);
            continue;
          }
          // A bare literal (`node:fs`, a package name) loads no repository
          // file, so it carries no ownership question — that is dependency
          // review's ground, not CODEOWNERS'. Anything else is either a
          // repo-relative path in a shape this gate cannot resolve to a file,
          // or a specifier computed at runtime.
          const literal = LITERAL_SPECIFIER.exec(argument);
          if (literal && !/^[./]/.test(literal[2])) continue;
          findings.push(
            `.github/workflows/${entry} loads a module inside a github-script step from a specifier this gate cannot resolve (${argument || 'empty'}); use a literal path under GITHUB_WORKSPACE so its ownership can be checked.`,
          );
        }
        for (const [, module] of script.matchAll(SCRIPT_MODULE_REFERENCE))
          modules.add(module);
        for (const module of [...modules].sort()) {
          if (trusted.has(module)) continue;
          findings.push(
            `.github/workflows/${entry} runs '${module}' inside a github-script step, so it must be an approved narrow trust root.`,
          );
        }
      }
    }
  }
}

function validatePrTemplate(source, findings) {
  for (const heading of [
    '## User outcome',
    '## Issue and closure condition',
    '## Documentation impact',
    '### Exact commands and receipts',
    '### NOT_VERIFIED',
    '## Personal or manual verification',
    '## Risk and rollback',
    '## AI-assisted work',
  ]) {
    if (!source.includes(heading))
      findings.push(`PR template is missing '${heading}'.`);
  }
  for (const phrase of [
    '| Claim or surface | Owner | Reason |',
    'Material areas affected',
    'Personal inspection performed',
    '### Agent sessions',
    '<!-- agent-sessions:v1 -->',
    '<!-- /agent-sessions:v1 -->',
    'Affected public docs and generated sources (exact repository-relative paths):',
    'No documentation impact (explicit reason; do not write "none", "N/A", or leave this blank):',
    'Intentional NOT_VERIFIED platform/UI claims retained or introduced (claim and reason, if applicable):',
  ]) {
    if (!source.includes(phrase))
      findings.push(`PR template is missing '${phrase}'.`);
  }
  if (/\bprompts?\b/i.test(source)) {
    findings.push('PR template must not ask contributors to disclose prompts.');
  }
}

function validateContributing(source, findings) {
  for (const route of ROUTES) {
    if (!source.includes(`| ${route} |`))
      findings.push(`CONTRIBUTING must route '${route}'.`);
  }
  for (const phrase of [
    '`main`',
    'exact commands and receipts',
    'AI tool',
    '`Agent-Session:` trailer',
    'NOT_VERIFIED',
    'form rendering',
    'CODEOWNERS ruleset enforcement',
    'external-fork\ndrill',
    'hosted Pages deployment',
  ]) {
    if (!source.includes(phrase))
      findings.push(`CONTRIBUTING must state '${phrase}'.`);
  }
  if (!/external-fork[\s\S]*NOT_VERIFIED/i.test(source)) {
    findings.push(
      'CONTRIBUTING must state the external-fork boundary as NOT_VERIFIED.',
    );
  }
  if (!source.includes('https://kontourai.io/support/')) {
    findings.push(
      'CONTRIBUTING must route support to https://kontourai.io/support/.',
    );
  }
  if (
    !source.includes(
      'https://github.com/kontourai/station/issues/new/choose',
    ) ||
    !source.includes('discussion/architecture proposal')
  ) {
    findings.push(
      'CONTRIBUTING must route discuss-first through the issue chooser.',
    );
  }
  if (source.includes('github.com/kontourai/station/discussions')) {
    findings.push(
      'CONTRIBUTING must not claim GitHub Discussions is available.',
    );
  }
  if (
    /\b(?:priority|priorities|triage|disposition|lifecycle labels?)\b/i.test(
      source,
    )
  ) {
    findings.push('CONTRIBUTING must not prescribe lifecycle labels.');
  }
}

function validatePublicGuide(source, manifest, findings) {
  const matching = Array.isArray(manifest.documents)
    ? manifest.documents.filter(
        (document) =>
          document?.source === 'user/contributing.md' &&
          document?.section === 'Contribute',
      )
    : [];
  if (matching.length !== 1) {
    findings.push(
      'Public docs manifest must admit user/contributing.md exactly once under Contribute.',
    );
  }
  if (
    source.includes('```') ||
    /live (?:issue |delivery |release )?state/i.test(source)
  ) {
    findings.push(
      'Public contribution guide must not duplicate commands or live delivery state.',
    );
  }
  if (!/external-fork[\s\S]*NOT_VERIFIED/i.test(source)) {
    findings.push(
      'Public contribution guide must preserve the external-fork NOT_VERIFIED boundary.',
    );
  }
  if (!source.includes('https://kontourai.io/support/')) {
    findings.push(
      'Public contribution guide must route support to kontourai.io/support/.',
    );
  }
  if (
    !source.includes(
      'https://github.com/kontourai/station/issues/new/choose',
    ) ||
    !source.includes('discussion/architecture proposal')
  ) {
    findings.push(
      'Public contribution guide must route discuss-first through the issue chooser.',
    );
  }
  if (source.includes('github.com/kontourai/station/discussions')) {
    findings.push(
      'Public contribution guide must not claim GitHub Discussions is available.',
    );
  }
}

export function collectPublicContributionSurfaceFindings({
  root = process.cwd(),
  read = readFileSync,
  exists = existsSync,
  list = readdirSync,
} = {}) {
  const findings = [];
  const path = (relative) => resolve(root, relative);
  const config = parseYamlDocument(
    path('.github/ISSUE_TEMPLATE/config.yml'),
    read,
  );
  const bug = parseYamlDocument(
    path('.github/ISSUE_TEMPLATE/bug-report.yml'),
    read,
  );
  const feature = parseYamlDocument(
    path('.github/ISSUE_TEMPLATE/feature-request.yml'),
    read,
  );
  const troubleshoot = parseYamlDocument(
    path('.github/ISSUE_TEMPLATE/troubleshoot-report.yml'),
    read,
  );
  for (const [name, parsed] of [
    ['Issue-template config', config],
    ['Bug form', bug],
    ['Feature form', feature],
    ['Troubleshoot form', troubleshoot],
  ]) {
    if (parsed.error) findings.push(`${name}: ${parsed.error}`);
  }
  if (config.document) validateContacts(config.document, findings);
  if (bug.document) {
    validateBugForm(bug.document, findings);
    validateFormLabels(bug.document, 'Bug form', findings);
  }
  if (feature.document) {
    validateFeatureForm(feature.document, findings);
    validateFormLabels(feature.document, 'Feature form', findings);
  }
  if (troubleshoot.document) {
    validateTroubleshootForm(troubleshoot.document, findings);
    validateFormLabels(troubleshoot.document, 'Troubleshoot form', findings);
  }

  const prTemplate = readText(path('.github/pull_request_template.md'), read);
  if (prTemplate === null)
    findings.push('Missing .github/pull_request_template.md.');
  else validatePrTemplate(prTemplate, findings);

  const contributing = readText(path('CONTRIBUTING.md'), read);
  if (contributing === null) findings.push('Missing CONTRIBUTING.md.');
  else validateContributing(contributing, findings);

  const codeowners = readText(path('.github/CODEOWNERS'), read);
  if (codeowners === null) findings.push('Missing .github/CODEOWNERS.');
  else validateCodeowners(codeowners, root, exists, findings);
  validateWorkflowImportedModules(root, read, list, findings);

  const guide = readText(path('docs/user/contributing.md'), read);
  const manifestSource = readText(path('docs/pages/public-docs.json'), read);
  if (guide === null) findings.push('Missing docs/user/contributing.md.');
  if (manifestSource === null)
    findings.push('Missing docs/pages/public-docs.json.');
  if (guide !== null && manifestSource !== null) {
    try {
      validatePublicGuide(guide, JSON.parse(manifestSource), findings);
    } catch {
      findings.push('docs/pages/public-docs.json must be valid JSON.');
    }
  }
  return findings;
}

function main() {
  const findings = collectPublicContributionSurfaceFindings();
  if (findings.length) {
    console.error('FAIL: public contribution surfaces');
    for (const finding of findings) console.error(`- ${finding}`);
    process.exitCode = 1;
    return;
  }
  console.log('Public contribution surfaces are structurally valid.');
}

if (invokedDirectly(import.meta.url)) main();
