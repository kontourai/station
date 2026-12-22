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
