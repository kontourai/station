// Only main's copy chooses commands. The requested branch lives under code/.
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from './lib/bounded-capture.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const sensitive =
  /(^|[/_-])(security|private|secret|embargo|restricted|internal-only)([/_.-]|$)/i;
const types = new Set([
  'typecheck:agent-runtime',
  'typecheck:basis-pane',
  'typecheck:board-pane',
  'typecheck:cli',
  'typecheck:connect',
  'typecheck:contracts',
  'typecheck:e2e',
  'typecheck:examples',
  'typecheck:monument',
  'typecheck:scripts',
  'typecheck:sdk',
  'typecheck:server-tests',
  'typecheck:shared',
  'typecheck:supervisor',
  'typecheck:telemetry-broker',
  'typecheck:ui',
]);

const git = (...args) => execFileSyncBounded('git', args, { encoding: 'utf8' });

export function branchHead(branch, read = git) {
  if (!branch || sensitive.test(branch) || branch.startsWith('-'))
    throw new Error('Expected a public branch.');
  const ref = `refs/heads/${branch}`;
  read('check-ref-format', ref);
  const line = read(
    'ls-remote',
    '--heads',
    'https://github.com/kontourai/station.git',
    ref,
  );
  const [sha, found] = line.trimEnd().split('\t');
  if (
    !/^[a-f0-9]{40}$/.test(sha) ||
    found !== ref ||
    line.trimEnd() !== `${sha}\t${ref}`
  )
    throw new Error('Expected one branch of this repository.');
  return sha;
}

export function planChecks(files, typecheck, tree) {
  const names = files.split(/[\s,]+/).filter(Boolean);
  if (typecheck) {
    if (names.length || !types.has(typecheck))
      throw new Error('Choose one typecheck script or a list of tests.');
    return [{ part: 1, checks: [typecheck] }];
  }
  if (!names.length || new Set(names).size !== names.length)
    throw new Error('Supply distinct test files.');
  // ls-tree -rz includes modes. Symlinks and submodules never qualify.
  const regular = new Set(
    tree
      .split('\0')
      .filter((row) => /^100(644|755) blob /.test(row))
      .map((row) => row.slice(row.indexOf('\t') + 1)),
  );
  /** @type {Array<{part:number, checks:string[]}>} */
  const parts = Array.from({ length: Math.min(3, names.length) }, (_, i) => ({
    part: i + 1,
    checks: [],
  }));
  for (const [index, name] of names.entries()) {
    if (
      !regular.has(name) ||
      sensitive.test(name) ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*\.test\.[cm]?[jt]sx?$/.test(name) ||
      name.startsWith('tests/') ||
      name.split('/').some((p) => !p || p === '.' || p === '..')
    )
      throw new Error(
        `File ${index + 1} is not an eligible test in the branch.`,
      );
    parts[index % parts.length].checks.push(name);
  }
  return parts;
}

function npm(args) {
  const result = spawnSyncBounded('npm', ['run', ...args], {
    cwd: 'code',
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    const tail = [result.stdout, result.stderr, result.error?.message]
      .filter(Boolean)
      .map((output) => output.slice(-65536).trimEnd())
      .join('\n')
      .split(/\r?\n/)
      .slice(-200)
      .join('\n');
    // Treat branch output as text, even if it contains workflow commands.
    const marker = randomUUID();
    console.error(`Failed ${args.at(-1)} (${result.signal ?? result.status})`);
    console.error(`::stop-commands::${marker}\n${tail}\n::${marker}::`);
  }
  return result.status;
}

export function reportChecks(checks, revision, ready, run = npm) {
  if (!checks.length) throw new Error('Empty group.');
  const rows = [
    `### Focused checks at \`${revision}\``,
    '',
    '| Check | Result |',
    '| --- | --- |',
  ];
  let passed = true;
  for (const name of checks) {
    const ok =
      ready &&
      run(types.has(name) ? [name] : ['test:focused', '--', name]) === 0;
    if (!ok) passed = false;
    rows.push(
      `| \`${name}\` | ${!ready ? 'Setup failed' : ok ? 'Passed' : 'Failed'} |`,
    );
  }
  return { passed, summary: `${rows.join('\n')}\n` };
}

if (invokedDirectly(import.meta.url)) {
  const env = process.env;
  switch (process.argv[2]) {
    case 'branch':
      appendFileSync(env.GITHUB_OUTPUT, `sha=${branchHead(env.BRANCH)}\n`);
      break;
    case 'plan': {
      const parts = planChecks(
        env.FILES,
        env.TYPECHECK,
        git('-C', 'code', 'ls-tree', '-rz', 'HEAD'),
      );
      appendFileSync(env.GITHUB_OUTPUT, `parts=${JSON.stringify(parts)}\n`);
      break;
    }
    case 'run': {
      const result = reportChecks(
        JSON.parse(env.CHECKS),
        env.REVISION,
        env.SETUP === 'success',
      );
      appendFileSync(env.GITHUB_STEP_SUMMARY, result.summary);
      if (!result.passed) process.exitCode = 1;
      break;
    }
    default:
      throw new Error('Unknown operation.');
  }
}
