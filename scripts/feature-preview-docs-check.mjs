import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-api';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from './lib/bounded-capture.mjs';
import { mergeBaseWith } from './lib/git-ref.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { toPosixPath } from './lib/posix-path.mjs';

const registryPath =
  'src-server/services/feature-previews/feature-preview-registry.ts';
const settingsPath = 'docs/user/settings.md';
const previewId = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return [
        'node_modules',
        '__tests__',
        '__test-utils__',
        'fixtures',
      ].includes(entry.name)
        ? []
        : sourceFiles(path);
    }
    return entry.isFile() &&
      /\.(?:[cm]?ts|tsx)$/.test(entry.name) &&
      !/\.(?:test|spec)\./.test(entry.name)
      ? [path]
      : [];
  });
}

function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function propertyName(node) {
  if (ts.isComputedPropertyName(node)) {
    return ts.isStringLiteral(node.expression)
      ? node.expression.text
      : undefined;
  }
  return ts.isIdentifier(node) || ts.isStringLiteral(node)
    ? node.text
    : undefined;
}

function recordPreviewLabel(previews, id, definition, checker, fail) {
  const label = definition.properties.find(
    (item) => item.name && propertyName(item.name) === 'label',
  );
  const type =
    label && ts.isPropertyAssignment(label)
      ? checker.getTypeAtLocation(label.initializer)
      : undefined;
  const name = type?.isStringLiteral() ? type.value : undefined;
  const previous = previews.get(id);
  if (previous !== undefined && name !== undefined && previous !== name)
    fail(`has conflicting labels for '${id}'`);
  previews.set(id, name ?? previous);
}

function boundPreviews(root) {
  const files = sourceFiles(join(root, 'src-server')).sort();
  const owner = resolve(root, registryPath);
  // Only server source participates in symbol resolution. This is a source
  // consistency check, independent of installed provider types and full tsc.
  const program = ts.createProgram(files, {
    noResolve: true,
    noLib: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  const checker = program.getTypeChecker();
  const registry = program.getSourceFile(owner);
  const declaration = registry?.statements.find(
    (node) =>
      ts.isClassDeclaration(node) &&
      node.name?.text === 'FeaturePreviewRegistry',
  );
  const bind = declaration?.members.find(
    (node) =>
      ts.isMethodDeclaration(node) && propertyName(node.name) === 'bind',
  );
  if (!bind)
    throw new Error(
      `Cannot resolve FeaturePreviewRegistry.bind in ${registryPath}`,
    );
  // The registry may offer a consumer itself by passing an inline definition
  // to rememberConsumer; bind's own forwarding call passes a variable.
  const remember = declaration?.members.find(
    (node) =>
      ts.isMethodDeclaration(node) &&
      propertyName(node.name) === 'rememberConsumer',
  );
  const previews = new Map();
  for (const file of program.getSourceFiles()) {
    const location = (node) => {
      const { line, character } = file.getLineAndCharacterOfPosition(
        node.getStart(file),
      );
      return `${toPosixPath(relative(root, file.fileName))}:${line + 1}:${character + 1}`;
    };
    for (const diagnostic of file.parseDiagnostics) {
      throw new Error(
        `${toPosixPath(relative(root, file.fileName))}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`,
      );
    }
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const expression = unwrap(node.expression);
        const name = ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : ts.isElementAccessExpression(expression) &&
              ts.isStringLiteral(expression.argumentExpression)
            ? expression.argumentExpression.text
            : undefined;
        const offered =
          name === 'bind'
            ? bind
            : name === 'rememberConsumer' &&
                remember &&
                node.arguments[0] &&
                ts.isObjectLiteralExpression(unwrap(node.arguments[0]))
              ? remember
              : undefined;
        if (offered) {
          const receiver = checker.getTypeAtLocation(expression.expression);
          const declarations = receiver.getProperty(name)?.declarations ?? [];
          if (declarations.includes(offered)) {
            const fail = (message) => {
              throw new Error(`${location(node)}: preview bind ${message}`);
            };
            const definition = node.arguments[0] && unwrap(node.arguments[0]);
            if (!definition || !ts.isObjectLiteralExpression(definition)) {
              fail('must use an inline object with a string literal id');
            }
            if (definition.properties.some(ts.isSpreadAssignment)) {
              fail('cannot use spreads that could hide or override its id');
            }
            if (
              definition.properties.some(
                (property) =>
                  property.name && propertyName(property.name) === undefined,
              )
            ) {
              fail(
                'cannot use computed properties that could hide or override its id',
              );
            }
            const properties = definition.properties.filter(
              (property) =>
                property.name && propertyName(property.name) === 'id',
            );
            const property = properties[0];
            if (
              properties.length !== 1 ||
              !property ||
              !ts.isPropertyAssignment(property) ||
              !ts.isStringLiteral(unwrap(property.initializer))
            ) {
              fail('id must be exactly one string literal property');
            }
            const id = unwrap(property.initializer).text;
            if (!previewId.test(id))
              fail(`id '${id}' must be stable kebab-case`);
            recordPreviewLabel(previews, id, definition, checker, fail);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return previews;
}

function documentedPreviews(root) {
  const markdown = readFileSync(join(root, settingsPath), 'utf8');
  const section = markdown.match(
    /^## Feature previews\s*\r?\n([\s\S]*?)(?=^#{1,2} |$(?![\s\S]))/m,
  )?.[1];
  if (section === undefined)
    throw new Error(`${settingsPath}: missing Feature previews section`);
  const lines = section.split(/\r?\n/);
  const header = lines.findIndex((line) => /^\| ID \| Name \|/.test(line));
  if (
    header < 0 ||
    !/^\|(?:\s*:?-+:?\s*\|){4}\s*$/.test(lines[header + 1] ?? '')
  ) {
    throw new Error(
      `${settingsPath}: missing four-column offered previews table (ID, Name, what it does, cost/risk)`,
    );
  }
  const previews = new Map();
  for (const line of lines.slice(header + 2)) {
    if (!line.trim().startsWith('|')) break;
    const cells = line
      .trim()
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    const id = cells[0]?.match(/^`([^`]+)`$/)?.[1];
    if (
      cells.length !== 4 ||
      !id ||
      !previewId.test(id) ||
      cells.some((cell) => !cell)
    ) {
      throw new Error(`${settingsPath}: invalid offered preview row: ${line}`);
    }
    if (previews.has(id))
      throw new Error(`${settingsPath}: duplicate preview row '${id}'`);
    previews.set(id, cells[1].replaceAll('\\|', '|'));
  }
  return previews;
}

// Lifecycle records: one file per offered preview, so parallel promotion PRs
// delete distinct files instead of conflicting on one shared manifest.
const lifecyclePath = 'config/feature-previews';
// Previews offered before the lifecycle existed start their first window here.
const lifecycleAdoptedAt = '2026-12-11';
const maxWindowDays = 60;
const maxExtensions = 2;
// At most this many previews may be offered. Above the cap the count may
// only shrink: a change that adds a preview retires another in the same
// change, so the backlog falls to the cap and stays there.
const previewCap = 15;
const budgetBaseRef = 'origin/main';
const upcomingWarningDays = 14;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const ownerPattern = /^@[A-Za-z0-9-]+(?:\/[A-Za-z0-9._-]+)?$/;
const outcomes =
  'promote it (remove the flag), remove it, or extend reviewBy with a written reason in its extensions';

function dayNumber(value) {
  if (typeof value !== 'string' || !isoDate.test(value)) return undefined;
  const time = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value)
    return undefined;
  return time / 86_400_000;
}

function lifecycleRecords(root) {
  const directory = join(root, lifecyclePath);
  let names;
  try {
    names = readdirSync(directory);
  } catch (error) {
    if (error?.code === 'ENOENT') return new Map();
    throw error;
  }
  const records = new Map();
  for (const name of names.sort()) {
    const path = `${lifecyclePath}/${name}`;
    const id = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !previewId.test(id))
      throw new Error(`${path}: lifecycle files must be <preview-id>.json`);
    let record;
    try {
      record = JSON.parse(readFileSync(join(directory, name), 'utf8'));
    } catch (error) {
      throw new Error(`${path}: invalid JSON: ${error.message}`);
    }
    records.set(id, { path, record });
  }
  return records;
}

/**
 * Lifecycle records at `base`. One record per bound preview is enforced at
 * HEAD, so the record count is the offered-preview count at both ends.
 */
function baseRecordCount(root, base) {
  const listing = execFileSyncBounded(
    'git',
    ['ls-tree', '--name-only', '-z', base, '--', `${lifecyclePath}/`],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
  return listing.split('\0').filter((path) => path.endsWith('.json')).length;
}

/**
 * The preview budget. Within the cap anything goes; above it the count may
 * not grow past its count at the merge base with origin/main, never the
 * tip: against the tip, a retirement main landed after this branch was cut
 * would read as an addition here.
 */
function budgetCheck(root, count, baseOption) {
  if (count <= previewCap) return { problems: [] };
  const base =
    baseOption ??
    mergeBaseWith(budgetBaseRef, (args) =>
      execFileSyncBounded('git', args, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
      }).trim(),
    );
  if (!base)
    return {
      problems: [
        `${count} previews are offered, over the cap of ${previewCap}, and the merge base with ${budgetBaseRef} cannot be found to compare against. Fetch it with full history or pass --base=<ref>.`,
      ],
    };
  let baseCount;
  try {
    baseCount = baseRecordCount(root, base);
  } catch (error) {
    return {
      problems: [`Cannot read ${lifecyclePath} at ${base}: ${error.message}`],
    };
  }
  if (count <= baseCount) return { problems: [], base, baseCount };
  return {
    problems: [
      `${count} previews are offered, ${count - baseCount} more than at ${base} (${baseCount}), over the cap of ${previewCap}. Until at most ${previewCap} are offered, a change that adds a preview must retire one in the same change: promote or remove another preview, or ship this capability without a preview (docs/guides/feature-previews.md#preview-budget).`,
    ],
  };
}

function lifecycleProblems(id, path, record, today) {
  const problems = [];
  const fail = (message) => problems.push(`${path}: ${message}`);
  if (!record || typeof record !== 'object' || Array.isArray(record))
    return [`${path}: must be a JSON object`];
  const allowed = [
    'owner',
    'introducedAt',
    'reviewBy',
    'promotionCriteria',
    'extensions',
  ];
  for (const key of Object.keys(record))
    if (!allowed.includes(key)) fail(`unknown field '${key}'`);
  if (typeof record.owner !== 'string' || !ownerPattern.test(record.owner))
    fail("owner must be a GitHub handle or team such as '@octocat'");
  const introduced = dayNumber(record.introducedAt);
  const reviewBy = dayNumber(record.reviewBy);
  if (introduced === undefined) fail('introducedAt must be a YYYY-MM-DD date');
  if (reviewBy === undefined) fail('reviewBy must be a YYYY-MM-DD date');
  if (
    typeof record.promotionCriteria !== 'string' ||
    !record.promotionCriteria.trim() ||
    /[\r\n]/.test(record.promotionCriteria) ||
    record.promotionCriteria.length > 300
  )
    fail(
      'promotionCriteria must be one non-empty line of at most 300 characters',
    );
  if (!Array.isArray(record.extensions)) {
    fail('extensions must be an array (empty until the first extension)');
    return problems;
  }
  if (record.extensions.length > maxExtensions)
    fail(
      `has ${record.extensions.length} extensions; at most ${maxExtensions} are allowed, so promote or remove it`,
    );
  if (introduced === undefined || reviewBy === undefined) return problems;
  const windowStart = Math.max(introduced, dayNumber(lifecycleAdoptedAt));
  const windowEnd =
    record.extensions.length > 0
      ? dayNumber(record.extensions[0]?.from)
      : reviewBy;
  if (windowEnd !== undefined && windowEnd - windowStart > maxWindowDays)
    fail(
      `first review window ends more than ${maxWindowDays} days after ${record.introducedAt > lifecycleAdoptedAt ? 'introducedAt' : `the lifecycle adoption date ${lifecycleAdoptedAt}`}`,
    );
  if (windowEnd !== undefined && windowEnd < introduced)
    fail('reviewBy cannot precede introducedAt');
  record.extensions.forEach((extension, index) => {
    const label = `extensions[${index}]`;
    if (!extension || typeof extension !== 'object') {
      fail(`${label} must be an object`);
      return;
    }
    for (const key of Object.keys(extension))
      if (!['grantedAt', 'from', 'to', 'reason'].includes(key))
        fail(`${label} has unknown field '${key}'`);
    const granted = dayNumber(extension.grantedAt);
    const from = dayNumber(extension.from);
    const to = dayNumber(extension.to);
    if (granted === undefined || from === undefined || to === undefined) {
      fail(`${label} needs grantedAt, from and to as YYYY-MM-DD dates`);
      return;
    }
    if (
      typeof extension.reason !== 'string' ||
      extension.reason.trim().length < 20
    )
      fail(`${label} needs a written reason of at least 20 characters`);
    if (to <= from) fail(`${label} must move reviewBy later`);
    if (to - granted > maxWindowDays)
      fail(`${label} extends more than ${maxWindowDays} days past grantedAt`);
    const next = record.extensions[index + 1];
    const expectedTo = next ? dayNumber(next.from) : reviewBy;
    if (expectedTo !== undefined && to !== expectedTo)
      fail(
        `${label}.to must equal ${next ? `extensions[${index + 1}].from` : 'reviewBy'}`,
      );
  });
  if (problems.length === 0 && reviewBy < today)
    problems.push(
      `Feature preview '${id}' passed its reviewBy date ${record.reviewBy} (${path}); ${outcomes}.`,
    );
  return problems;
}

function lifecycleCheck(root, bound, today) {
  const records = lifecycleRecords(root);
  const problems = [];
  for (const id of bound)
    if (!records.has(id))
      problems.push(
        `Missing lifecycle record ${lifecyclePath}/${id}.json for bound preview '${id}' (owner, introducedAt, reviewBy, promotionCriteria, extensions)`,
      );
  for (const [id, { path, record }] of records) {
    if (!bound.has(id)) {
      problems.push(
        `Stale lifecycle record ${path}: no registry bind in src-server`,
      );
      continue;
    }
    problems.push(...lifecycleProblems(id, path, record, today));
  }
  return problems;
}

const inventoryKinds = [
  ['lifecycle record', /^config\/feature-previews\//],
  ['user docs row', /^docs\/user\/settings\.md$/],
  ['other docs', /^docs\/|\.md$/],
  [
    'test',
    /(?:^|\/)(?:__tests__|__test-utils__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|^tests\//,
  ],
  ['registry', /^src-server\/services\/feature-previews\//],
  ['Station Control tool', /^src-server\/tools\//],
  ['server route', /^src-server\/routes\//],
  ['server runtime and services', /^src-server\//],
  ['UI', /^src-ui\//],
  ['CLI', /^packages\/cli\//],
  ['other packages', /^packages\//],
  ['other', /./],
];

function inventory(root, id) {
  if (!previewId.test(id))
    throw new Error(`'${id}' is not a kebab-case preview id`);
  const result = spawnSyncBounded(
    'git',
    [
      'grep',
      '-n',
      '-I',
      '-F',
      '-e',
      `'${id}'`,
      '-e',
      `"${id}"`,
      '-e',
      `\`${id}\``,
      '--',
      '.',
      ':!pnpm-lock.yaml',
      ':!docs/learn/review-ledger/**',
    ],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`git grep failed: ${result.stderr}`);
  const groups = new Map(inventoryKinds.map(([kind]) => [kind, []]));
  for (const line of result.stdout.split('\n').filter(Boolean)) {
    const path = line.slice(0, line.indexOf(':'));
    const kind = inventoryKinds.find(([, pattern]) => pattern.test(path))[0];
    groups
      .get(kind)
      .push(line.length > 220 ? `${line.slice(0, 217)}...` : line);
  }
  const lifecycle = lifecycleRecords(root).get(id);
  const out = [`Feature preview inventory for '${id}' (read-only)`];
  out.push(
    lifecycle
      ? `Lifecycle: ${JSON.stringify(lifecycle.record)}`
      : `Lifecycle: no ${lifecyclePath}/${id}.json`,
  );
  let total = 0;
  for (const [kind, lines] of groups) {
    if (!lines.length) continue;
    total += lines.length;
    out.push('', `${kind} (${lines.length})`, ...lines.map((l) => `  ${l}`));
  }
  if (total === 0) out.push('', 'No quoted references found.');
  out.push(
    '',
    'Unquoted or computed references are not found; promotion still reviews each consumer.',
  );
  return out.join('\n');
}

const retiredListPath = 'config/retired-feature-previews.json';
const graduatedCatalogPath = 'src-server/routes/system/feature-previews.ts';
const retiredLiftPath =
  'src-server/services/feature-previews/retired-preview-choices.ts';
const retiredScanRoots = [
  'src-server',
  'src-ui',
  'packages',
  'src-shared',
  'tests',
];
const constantRoots = ['packages', 'src-ui/src', 'src-shared', 'src-server'];
const retiredSkipDirectories = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  'target',
  '.vite',
]);

/**
 * Exact files that may read a retired preview, each with why. Keep it small
 * (owner rule 15): collapse a read to plain code instead of adding a file.
 */
const retiredReadAllowlist = new Map([
  [
    graduatedCatalogPath,
    'the graduated catalog itself, which lists the entries clients read',
  ],
  [
    retiredLiftPath,
    'the retired-choice lift table, which reads old saved choices',
  ],
  [
    'src-server/services/feature-previews/__tests__/retired-preview-choices.test.ts',
    'saves old preview choices the way an older build did, to test the lift',
  ],
  [
    'src-server/runtime/bootstrap/__tests__/station-runtime-feature-previews.test.ts',
    "saves old preview choices the way an older build did, to test the runtime's lift",
  ],
  [
    'src-server/routes/plugins/__tests__/plugin-rollouts.test.ts',
    'saves an older build’s Plugin updates choice, to test that graduation',
  ],
]);

/** Calls whose argument names a preview whose state is read or changed. */
const previewReadCalls = new Set([
  'has',
  'graduatedOn',
  'servedOn',
  'isEnabled',
  'previewOn',
  'featurePreviewEnabled',
  'useGraduatedFeature',
  'FeaturePreviewDisabledError',
]);
const previewWriteCalls = new Set(['setEnabled', 'bind']);
/** Calls that register a graduated catalog entry, with the argument holding it. */
const catalogRegistrations = new Map([
  ['keepGraduated', 0],
  ['keepRetiredPreviewSetting', 1],
]);

const retiredGuide = 'docs/guides/feature-previews.md#retired-previews';
const capabilityFlagsPath =
  'src-server/capabilities/station-capability-flags.ts';

/**
 * The setting each retired preview became, from `RETIRED_PREVIEW_SETTINGS`
 * in the lift table (its `previewId` and every id it `absorbs`). It only
 * sharpens a failure's advice, so a table this cannot read yields none.
 */
function retiredSettingKeys(root) {
  const keys = new Map();
  let text;
  try {
    text = readFileSync(join(root, retiredLiftPath), 'utf8');
  } catch {
    return keys;
  }
  const source = parseSource(retiredLiftPath, text);
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const field = (name) =>
        node.properties.find(
          (property) =>
            ts.isPropertyAssignment(property) &&
            property.name &&
            propertyName(property.name) === name,
        )?.initializer;
      const previewId = field('previewId');
      const settingKey = field('settingKey');
      if (
        previewId &&
        settingKey &&
        ts.isStringLiteral(previewId) &&
        ts.isStringLiteral(settingKey)
      ) {
        keys.set(previewId.text, settingKey.text);
        const absorbs = field('absorbs');
        if (absorbs && ts.isArrayLiteralExpression(absorbs))
          for (const element of absorbs.elements)
            if (ts.isStringLiteral(element))
              keys.set(element.text, settingKey.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return keys;
}

/** What a reader of a retired preview should read instead. */
function retiredReplacement(id, settingKeys) {
  const key = settingKeys.get(id);
  if (key)
    return `It became the \`${key}\` setting: read the setting instead (booleanSettingSwitch(config, '${key}') on the server). See ${retiredGuide}.`;
  return `If it became a setting, read the setting (booleanSettingSwitch(config, '<key>')). If only some hosts serve it, read a capability flag from ${capabilityFlagsPath}. If it is on everywhere, delete the check and keep the feature. See ${retiredGuide}.`;
}

function retiredPreviews(root) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(root, retiredListPath), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw new Error(`${retiredListPath} is not valid JSON: ${error.message}`);
  }
  if (!Array.isArray(parsed?.previews))
    throw new Error(
      `${retiredListPath} must list previews: [{ id, selector? }]`,
    );
  const ids = new Set();
  const selectors = new Map();
  for (const entry of parsed.previews) {
    if (typeof entry?.id !== 'string' || !previewId.test(entry.id))
      throw new Error(
        `${retiredListPath} has an entry without a kebab-case id`,
      );
    ids.add(entry.id);
    if (entry.selector !== undefined) {
      if (
        typeof entry.selector !== 'string' ||
        !/^[a-z][A-Za-z0-9]*$/.test(entry.selector)
      )
        throw new Error(
          `${retiredListPath}: '${entry.id}' selector must be a camelCase name`,
        );
      selectors.set(entry.selector, entry.id);
    }
  }
  return { ids, selectors };
}

function retiredScanFiles(directory, { tests = true } = {}) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return retiredSkipDirectories.has(entry.name) ||
        (!tests &&
          ['__tests__', '__test-utils__', 'fixtures'].includes(entry.name))
        ? []
        : retiredScanFiles(path, { tests });
    return entry.isFile() &&
      /\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts') &&
      (tests || !/\.(?:test|spec)\./.test(entry.name))
      ? [path]
      : [];
  });
}

function parseSource(path, text = readFileSync(path, 'utf8')) {
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    /x$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  if (source.parseDiagnostics.length)
    throw new Error(
      `${path}: ${ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, '\n')}`,
    );
  return source;
}

/**
 * Exported string constants (`export const X = 'id'`) and frozen or literal
 * objects of them (`export const X = Object.freeze({ id: 'id' })`), by name.
 * A name declared twice with different values is ambiguous and resolves to
 * nothing, so a lookup of it fails closed.
 */
/** A file's top-level string constants and frozen or literal objects of them. */
function topLevelConstants(source, { exportedOnly }) {
  const found = [];
  for (const statement of source.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !(statement.declarationList.flags & ts.NodeFlags.Const) ||
      (exportedOnly &&
        !statement.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        ))
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer)
        continue;
      let value = unwrap(declaration.initializer);
      if (
        ts.isCallExpression(value) &&
        value.expression.getText(source) === 'Object.freeze' &&
        value.arguments[0]
      )
        value = unwrap(value.arguments[0]);
      if (
        ts.isStringLiteral(value) ||
        ts.isNoSubstitutionTemplateLiteral(value)
      )
        found.push([declaration.name.text, value.text]);
      else if (ts.isObjectLiteralExpression(value)) {
        const fields = {};
        for (const property of value.properties) {
          const key = property.name && propertyName(property.name);
          const initializer =
            ts.isPropertyAssignment(property) && unwrap(property.initializer);
          if (
            key &&
            initializer &&
            (ts.isStringLiteral(initializer) ||
              ts.isNoSubstitutionTemplateLiteral(initializer))
          )
            fields[key] = initializer.text;
        }
        found.push([declaration.name.text, fields]);
      }
    }
  }
  return found;
}

function exportedConstants(root) {
  const constants = new Map();
  const add = (name, value) => {
    const known = constants.get(name);
    constants.set(
      name,
      known === undefined || JSON.stringify(known) === JSON.stringify(value)
        ? value
        : null,
    );
  };
  for (const scanRoot of constantRoots) {
    for (const path of retiredScanFiles(join(root, scanRoot), {
      tests: false,
    })) {
      const text = readFileSync(path, 'utf8');
      if (!text.includes('export const')) continue;
      for (const [name, value] of topLevelConstants(parseSource(path, text), {
        exportedOnly: true,
      }))
        add(name, value);
    }
  }
  return constants;
}

/** The string an id expression names: a literal, a constant or `CONSTANT.field`. */
function resolveIdExpression(expression, constants) {
  const node = unwrap(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return { id: node.text };
  if (ts.isIdentifier(node)) {
    const value = constants.get(node.text);
    return typeof value === 'string' ? { id: value } : { name: node.text };
  }
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const value = constants.get(node.expression.text);
    const field =
      value && typeof value === 'object' ? value[node.name.text] : undefined;
    return typeof field === 'string'
      ? { id: field }
      : { name: `${node.expression.text}.${node.name.text}` };
  }
  return { name: node.getText() };
}

function calleeName(call) {
  const callee = unwrap(call.expression);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isIdentifier(callee) ? callee.text : undefined;
}

function idProperty(object) {
  return object.properties.find(
    (item) => item.name && propertyName(item.name) === 'id',
  );
}

/** A catalog entry's id expression; shorthand and others fail to resolve. */
function idInitializer(property) {
  if (ts.isPropertyAssignment(property)) return property.initializer;
  return ts.isShorthandPropertyAssignment(property) ? property.name : property;
}

/**
 * The retired ids the server still lists in its feature preview catalog:
 * `GRADUATED_PREVIEWS` entries (`everywhere` unless `personalHost`), the
 * catalog's other `graduated` entries, and every `keepGraduated` or
 * `keepRetiredPreviewSetting` registration. Each id is resolved through
 * literals and exported constants; one that cannot be resolved fails
 * closed rather than passing unseen.
 */
function servedCatalog(root, constants) {
  const served = new Map();
  const problems = [];
  const record = (file, source, node, expression, how) => {
    const resolved = resolveIdExpression(expression, constants);
    if (resolved.id === undefined) {
      const { line } = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      );
      problems.push(
        `${file}:${line + 1} lists a catalog entry whose id '${resolved.name}' cannot be resolved to a string, so the check cannot tell which preview it serves. Name the id with a string literal or an exported string constant. See ${retiredGuide}.`,
      );
      return;
    }
    // An entry served somewhere is not on everywhere.
    if (served.get(resolved.id) !== 'served') served.set(resolved.id, how);
  };
  for (const path of retiredScanFiles(join(root, 'src-server'), {
    tests: false,
  })) {
    const file = toPosixPath(relative(root, path));
    // The lift module defines keepRetiredPreviewSetting; it registers nothing.
    if (file === retiredLiftPath) continue;
    const text = readFileSync(path, 'utf8');
    const catalog = file === graduatedCatalogPath;
    if (
      !catalog &&
      ![...catalogRegistrations.keys()].some((name) => text.includes(name))
    )
      continue;
    const source = parseSource(path, text);
    const visit = (node) => {
      if (
        catalog &&
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'GRADUATED_PREVIEWS' &&
        node.initializer
      ) {
        const list = unwrap(node.initializer);
        for (const element of ts.isArrayLiteralExpression(list)
          ? list.elements
          : []) {
          const entry = unwrap(element);
          const id = ts.isObjectLiteralExpression(entry) && idProperty(entry);
          if (!id) continue;
          const personal = entry.properties.some(
            (item) => item.name && propertyName(item.name) === 'personalHost',
          );
          record(
            file,
            source,
            id,
            idInitializer(id),
            personal ? 'served' : 'everywhere',
          );
        }
        return;
      }
      if (catalog && ts.isObjectLiteralExpression(node)) {
        const id = idProperty(node);
        if (
          id &&
          node.properties.some(
            (item) => item.name && propertyName(item.name) === 'graduated',
          )
        )
          record(file, source, id, idInitializer(id), 'served');
      }
      if (
        ts.isCallExpression(node) &&
        catalogRegistrations.has(calleeName(node) ?? '')
      ) {
        const argument =
          node.arguments[catalogRegistrations.get(calleeName(node))];
        const entry = argument && unwrap(argument);
        const id =
          entry && ts.isObjectLiteralExpression(entry) && idProperty(entry);
        if (id) record(file, source, id, idInitializer(id), 'served');
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { served, problems };
}

/** Whether a call is the subject of a test's `expect(…)`. */
function insideExpect(call) {
  let node = call;
  while (
    ts.isAwaitExpression(node.parent) ||
    ts.isParenthesizedExpression(node.parent)
  )
    node = node.parent;
  const parent = node.parent;
  return (
    ts.isCallExpression(parent) &&
    parent.arguments.includes(node) &&
    ts.isIdentifier(parent.expression) &&
    parent.expression.text === 'expect'
  );
}

/** How an id expression reads or changes preview state, or undefined. */
function previewUseKind(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current.parent) ||
    ts.isAsExpression(current.parent) ||
    ts.isSatisfiesExpression(current.parent) ||
    ts.isNonNullExpression(current.parent)
  )
    current = current.parent;
  const parent = current.parent;
  for (let up = parent; up && !ts.isSourceFile(up); up = up.parent) {
    if (
      ts.isCallExpression(up) &&
      catalogRegistrations.has(calleeName(up) ?? '')
    )
      return undefined;
    if (ts.isFunctionLike(up)) break;
  }
  if (
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.arguments?.includes(current)
  ) {
    const name = calleeName(parent) ?? '';
    // `expect(registry.setEnabled(retired)).rejects…` proves the refusal.
    if (previewWriteCalls.has(name) && insideExpect(parent)) return undefined;
    if (previewWriteCalls.has(name)) return { write: true, kind: `${name}(…)` };
    if (previewReadCalls.has(name)) return { kind: `${name}(…)` };
  }
  if (
    ts.isBinaryExpression(parent) &&
    [
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ].includes(parent.operatorToken.kind)
  ) {
    const other = unwrap(parent.left === current ? parent.right : parent.left);
    if (
      ts.isPropertyAccessExpression(other) &&
      ['id', 'previewId', 'conditional'].includes(other.name.text)
    )
      return { kind: `.${other.name.text} comparison` };
    // A destructured entry: `({ id }) => id === …`.
    if (ts.isIdentifier(other) && ['id', 'previewId'].includes(other.text))
      return { kind: `${other.text} comparison` };
  }
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === current &&
    ts.isIdentifier(parent.name) &&
    parent.name.text === 'id' &&
    ts.isObjectLiteralExpression(parent.parent)
  ) {
    const call = parent.parent.parent;
    // `registry.bind({ id, label, description })`, the registry's own shape.
    if (
      ts.isCallExpression(call) &&
      call.arguments.includes(parent.parent) &&
      previewWriteCalls.has(calleeName(call) ?? '')
    )
      return insideExpect(call)
        ? undefined
        : { write: true, kind: `${calleeName(call)}({ id })` };
    const keys = parent.parent.properties
      .map((property) => property.name && propertyName(property.name))
      .filter(Boolean);
    // A catalog entry as a client reads it: a fixture or a mocked answer.
    if (
      keys.some((key) => ['enabled', 'graduated', 'personalHost'].includes(key))
    )
      return { kind: 'catalog entry { id: … }' };
  }
  // A Settings catalog row or a destination shown only while the preview
  // reads as on.
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === current &&
    ts.isIdentifier(parent.name) &&
    ['conditional', 'previewFlag'].includes(parent.name.text)
  )
    return { kind: `${parent.name.text} gate` };
  if (
    ts.isArrayLiteralExpression(parent) &&
    ts.isNewExpression(parent.parent) &&
    ts.isIdentifier(parent.parent.expression) &&
    parent.parent.expression.text === 'Set'
  )
    return { kind: 'flag set' };
  return undefined;
}

/**
 * In a test, the id nodes of an older build's saved choice: one registry
 * variable that both binds a retired id and sets it within one function, as
 * the owner-home tests do to write `<home>/config/feature-previews.json` the
 * way a build from before the retirement did. That registry binds the id, so
 * the write is coherent; the real registry is never touched.
 */
function olderBuildFixtureIds(source, scope, retiredIds) {
  const calls = new Map();
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      previewWriteCalls.has(node.expression.name.text)
    ) {
      const method = node.expression.name.text;
      const first = node.arguments[0] && unwrap(node.arguments[0]);
      const idNode =
        method === 'bind' && first && ts.isObjectLiteralExpression(first)
          ? first.properties.find(
              (property) =>
                ts.isPropertyAssignment(property) &&
                property.name &&
                propertyName(property.name) === 'id',
            )?.initializer
          : method === 'setEnabled'
            ? first
            : undefined;
      const id = idNode && resolveIdExpression(idNode, scope).id;
      if (id !== undefined && retiredIds.has(id)) {
        let owner = node.parent;
        while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner))
          owner = owner.parent;
        const key = `${owner?.pos}:${node.expression.expression.text}:${id}`;
        const entry = calls.get(key) ?? { methods: new Set(), nodes: [] };
        entry.methods.add(method);
        entry.nodes.push(idNode);
        calls.set(key, entry);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const exempt = new Set();
  for (const { methods, nodes } of calls.values())
    if (methods.has('bind') && methods.has('setEnabled'))
      for (const node of nodes) exempt.add(node.getStart(source));
  return exempt;
}

const testFilePattern =
  /(?:^|\/)(?:__tests__|tests)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * Source that still reads a retired preview (2026-12-24), the class of the
 * breaks a text-clean merge of main hid. It fails on a
 * `featurePreviews.<selector>` of a retired preview, on `setEnabled` or
 * `bind` of a retired id, on a read of a retired id the catalog no longer
 * lists (it silently reads as off), and on a catalog entry that lists a
 * retired id as on everywhere (owner rule 15: collapse its reads to plain
 * code and drop it). A retired id is matched where it reads preview state,
 * not wherever the same words appear: several ids are also agent slugs,
 * pane ids or settings catalog ids. Setting-backed and "does this host serve
 * it" entries stay legitimate.
 */
function retiredPreviewReads(root) {
  const retired = retiredPreviews(root);
  if (!retired) return [];
  const constants = exportedConstants(root);
  const { served, problems } = servedCatalog(root, constants);
  const settingKeys = retiredSettingKeys(root);
  for (const [id, how] of served)
    if (how === 'everywhere' && retired.ids.has(id))
      problems.push(
        `${graduatedCatalogPath} lists the retired preview '${id}' as on everywhere. Delete the entry, and delete every check that reads it so the feature stays on (owner rule 15). See ${retiredGuide}.`,
      );
  const names = [
    ...retired.ids,
    ...retired.selectors.keys(),
    ...[...constants]
      .filter(([, value]) =>
        typeof value === 'string'
          ? retired.ids.has(value)
          : Object.values(value ?? {}).some((field) => retired.ids.has(field)),
      )
      .map(([name]) => name),
  ];
  for (const scanRoot of retiredScanRoots) {
    for (const path of retiredScanFiles(join(root, scanRoot)).sort()) {
      const file = toPosixPath(relative(root, path));
      if (retiredReadAllowlist.has(file)) continue;
      const text = readFileSync(path, 'utf8');
      if (!names.some((name) => text.includes(name))) continue;
      const source = parseSource(path, text);
      // A file's own constants (`const surface = { id: … }`) shadow exports.
      const scope = new Map([
        ...constants,
        ...topLevelConstants(source, { exportedOnly: false }),
      ]);
      const olderBuild = testFilePattern.test(file)
        ? olderBuildFixtureIds(source, scope, retired.ids)
        : new Set();
      const at = (node) =>
        `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
      const visit = (node) => {
        const candidate =
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          (ts.isIdentifier(node) &&
            !ts.isPropertyAccessExpression(node.parent)) ||
          (ts.isPropertyAccessExpression(node) &&
            ts.isIdentifier(node.expression));
        if (candidate) {
          const id = resolveIdExpression(node, scope).id;
          const use =
            id !== undefined && retired.ids.has(id) && previewUseKind(node);
          if (
            use &&
            (use.write || served.get(id) !== 'served') &&
            !(use.write && olderBuild.has(node.getStart(source)))
          )
            problems.push(
              use.write
                ? `${at(node)} changes the retired preview '${id}' (${use.kind}), which the registry no longer binds. ${retiredReplacement(id, settingKeys)}`
                : `${at(node)} reads the retired preview '${id}' (${use.kind}), which the catalog no longer lists, so it reads as off. ${retiredReplacement(id, settingKeys)}`,
            );
        }
        if (
          ts.isPropertyAccessExpression(node) &&
          retired.selectors.has(node.name.text) &&
          /(?:^|\.)featurePreviews\??$/.test(
            node.expression.getText(source).replace(/\s/g, ''),
          )
        )
          problems.push(
            `${at(node)} reads featurePreviews.${node.name.text}, the selector of the retired preview '${retired.selectors.get(node.name.text)}', which the registry no longer has. ${retiredReplacement(retired.selectors.get(node.name.text), settingKeys)}`,
          );
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }
  return problems;
}

function parseArgs(argv) {
  const usage =
    'Usage: feature-preview-docs-check.mjs [--today=YYYY-MM-DD] [--base=<ref>] [--inventory=<preview-id>] [repository-root]';
  const options = {};
  const positional = [];
  for (const arg of argv) {
    const match = arg.match(/^--(today|inventory|base)=(.+)$/);
    if (match) options[match[1]] = match[2];
    else if (arg.startsWith('--')) throw new Error(usage);
    else positional.push(arg);
  }
  if (positional.length > 1) throw new Error(usage);
  if (options.today !== undefined && dayNumber(options.today) === undefined)
    throw new Error(`--today must be a YYYY-MM-DD date. ${usage}`);
  return { ...options, root: positional[0] };
}

if (invokedDirectly(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const root = resolve(
      args.root ?? fileURLToPath(new URL('../', import.meta.url)),
    );
    if (args.inventory) {
      console.log(inventory(root, args.inventory));
    } else {
      const today = dayNumber(
        args.today ?? new Date().toISOString().slice(0, 10),
      );
      const names = boundPreviews(root);
      const bound = new Set(names.keys());
      const documented = documentedPreviews(root);
      const offered = lifecycleRecords(root).size;
      const budget = budgetCheck(root, offered, args.base);
      const problems = [
        ...[...bound]
          .filter((id) => !documented.has(id))
          .map((id) => `Missing preview row '${id}' in ${settingsPath}`),
        ...[...names].flatMap(([id, label]) => {
          if (!documented.has(id)) return [];
          if (label === undefined) {
            console.warn(
              `Warning: check the label for '${id}' manually in ${settingsPath} (not a resolved string literal).`,
            );
            return [];
          }
          return documented.get(id) === label
            ? []
            : [
                `Stale preview name for '${id}' in ${settingsPath}: expected '${label}', found '${documented.get(id)}'`,
              ];
        }),
        ...[...documented.keys()]
          .filter((id) => !bound.has(id))
          .map(
            (id) =>
              `Stale preview row '${id}' in ${settingsPath}: no registry bind in src-server`,
          ),
        ...lifecycleCheck(root, bound, today),
        ...budget.problems,
        ...retiredPreviewReads(root),
      ];
      if (problems.length) throw new Error(problems.join('\n'));
      console.log(
        `Feature preview docs and lifecycle records match ${bound.size} bound preview(s).`,
      );
      const upcoming = [...lifecycleRecords(root)]
        .filter(([, { record }]) => {
          const reviewBy = dayNumber(record.reviewBy);
          return reviewBy - today <= upcomingWarningDays;
        })
        .map(([id, { record }]) => `${id} (${record.reviewBy})`);
      if (upcoming.length)
        console.warn(
          `Warning: ${upcoming.length} preview(s) reach reviewBy within ${upcomingWarningDays} days: ${upcoming.join(', ')}`,
        );
      console.log(
        offered <= previewCap
          ? `Preview budget: ${offered} of ${previewCap} offered.`
          : `Preview budget: ${offered} offered, over the cap of ${previewCap}; ${budget.baseCount} at ${budget.base}. Adding a preview requires retiring one.`,
      );
    }
  } catch (error) {
    console.error(`Feature preview docs check FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
