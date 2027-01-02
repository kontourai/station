import { delimiter, dirname, posix } from 'node:path';

function readOptionValues(argv, name) {
  const flag = `--${name}`;
  const values = [];

  for (const argument of argv) {
    if (argument === flag) {
      throw new Error(`${flag} requires a value.`);
    }
    if (!argument.startsWith(`${flag}=`)) continue;
    const value = argument.slice(flag.length + 1).trim();
    if (!value) {
      throw new Error(`${flag} requires a value.`);
    }
    values.push(value);
  }

  return values;
}

function normalizeSpecPath(spec) {
  const portable = spec.replaceAll('\\', '/').replace(/^\.\//, '');
  return posix.normalize(portable);
}

const VALUE_OPTIONS = ['suite', 'spec', 'grep', 'screens'];
/** Print the selection and stop; `--` is what some package runners pass on. */
const PLAIN_OPTIONS = ['--list', '--dry-run', '--'];

/**
 * An argument the runner does not know would otherwise be dropped, and without
 * a `--spec` that means the whole suite: a bare file name once started all 233
 * extended tests instead of one file.
 */
function refuseUnknownArguments(argv) {
  for (const argument of argv) {
    if (PLAIN_OPTIONS.includes(argument)) continue;
    if (
      VALUE_OPTIONS.some(
        (name) => argument === `--${name}` || argument.startsWith(`--${name}=`),
      )
    )
      continue;
    throw new Error(
      /\.spec\.ts$/.test(argument) && !argument.startsWith('-')
        ? `'${argument}' is not an option. To run one spec, use --spec=${normalizeSpecPath(argument)}.`
        : `Unknown argument '${argument}'. Use ${VALUE_OPTIONS.map((name) => `--${name}=`).join(', ')}, --list or --dry-run.`,
    );
  }
}

export function resolveE2ERunnerSelection(argv, suite, suiteSpecs) {
  refuseUnknownArguments(argv);
  if (readOptionValues(argv, 'suite').length > 1) {
    throw new Error('--suite may be provided only once.');
  }
  const requestedSpecs = readOptionValues(argv, 'spec').map(normalizeSpecPath);
  const grepValues = readOptionValues(argv, 'grep');
  if (grepValues.length > 1) {
    throw new Error('--grep may be provided only once.');
  }
  const screensValues = readOptionValues(argv, 'screens');
  if (screensValues.length > 1) {
    throw new Error('--screens may be provided only once.');
  }
  // station#4464: comma-separated STATION_E2E_SCREENS names, forwarded
  // verbatim to the spawned Playwright process as an env var — the spec
  // (tests/screenshots.spec.ts) owns name validation against its own
  // SCREENS list, so this stays a dumb passthrough.
  const screens = screensValues[0]
    ?.split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (screensValues.length === 1 && (!screens || screens.length === 0)) {
    throw new Error('--screens requires at least one screen name.');
  }

  const requested = new Set(requestedSpecs);
  for (const spec of requested) {
    if (!suiteSpecs.includes(spec)) {
      throw new Error(
        `Focused spec '${spec}' is not a member of the ${suite} E2E suite.`,
      );
    }
  }

  return {
    specs:
      requested.size > 0
        ? suiteSpecs.filter((spec) => requested.has(spec))
        : suiteSpecs,
    grep: grepValues[0],
    screens,
  };
}

export function withValidatedNodePath(
  environment = process.env,
  execPath = process.execPath,
) {
  const nodeDirectory = dirname(execPath);
  const existing = (environment.PATH ?? '')
    .split(delimiter)
    .filter((entry) => entry && entry !== nodeDirectory);

  return {
    ...environment,
    PATH: [nodeDirectory, ...existing].join(delimiter),
  };
}
