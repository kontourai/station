import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  e2eManifest,
  getSpecsForSuite,
  PR_BROWSER_SMOKE_CONTRACT,
} from '../../tests/e2e-manifest.mjs';
import { journeyPlan, suiteCommands } from '../browser-journeys.mjs';
import { resolveE2ERunnerSelection } from '../lib/e2e-runner-options.mjs';

// What the workflows really run in a browser. Two things went unnoticed for
// months: a call the runner misread, and specs that no workflow ran at all.

const RUNNER = 'scripts/run-e2e-suite.mjs';
const WORKFLOWS = '.github/workflows';
const NOT_RUN = 'tests/e2e-not-run-by-a-workflow.json';

type Workflow = {
  on?: string | string[] | Record<string, unknown>;
  jobs?: Record<
    string,
    {
      steps?: { run?: string }[];
      env?: { BUCKETS?: string };
      strategy?: { matrix?: { buckets?: string[] } };
    }
  >;
};
type NotRun = {
  before: string[];
  exceptions: Record<string, { reason: string; owner: string }>;
};

const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts: Record<string, string>;
};

/** Shell words, without quotes; a variable stands for one screen name. */
const words = (text: string) =>
  [...text.matchAll(/(?:[^\s'"]|'[^']*'|"[^"]*")+/g)].map(([word]) =>
    word.replace(/\$\{?\w+\}?/g, 'home').replace(/['"]/g, ''),
  );

/** Single commands; a `|` or `;` inside quotes does not end one. */
const commands = (shell: string) =>
  [...shell.matchAll(/(?:'[^']*'|"(?:\\.|[^"\\])*"|[^'"\n|;&]|&(?!&))+/g)].map(
    ([command]) => command,
  );

/** The npm scripts that are nothing but a call of the runner. */
const suiteScripts = new Map(
  Object.entries(scripts)
    .filter(([, command]) => command.startsWith(`node ${RUNNER} `))
    .map(([name, command]) => [
      name,
      words(command.slice(`node ${RUNNER}`.length)),
    ]),
);

function select(argv: string[]) {
  const suite = argv
    .find((argument) => argument.startsWith('--suite='))
    ?.slice('--suite='.length);
  return resolveE2ERunnerSelection(argv, suite, getSpecsForSuite(suite)).specs;
}

const specsIn = (text: string) =>
  [...text.matchAll(/\btests\/[\w/-]+\.spec\.ts\b/g)].map(([path]) => path);

/**
 * The scripts that start the specs they name. Others only mention some, so a
 * new one belongs here; until then its specs count as not run.
 */
const STARTERS = [
  'scripts/container-smoke.sh',
  'scripts/daily-driver-scenario-qualification.mjs',
  'scripts/daily-driver-ui-qualification.mjs',
  'scripts/ui-journeys.mjs',
];

/** The runner calls in a workflow's shell, and every spec that shell starts. */
function browserRuns(shell: string) {
  const calls: string[][] = [];
  const specs = new Set(specsIn(shell));
  const start = (text: string) => {
    for (const file of STARTERS.filter((starter) => text.includes(starter)))
      for (const spec of specsIn(readFileSync(file, 'utf8'))) specs.add(spec);
  };
  start(shell);
  for (const line of commands(shell)) {
    const call = /\bnpm run "?([\w:-]+)(\$)?[^\s"]*"?(?: -- (.*))?/.exec(line);
    if (!call) continue;
    const [, name, loop, rest] = call;
    // `npm run "lane:$name"` in a loop starts every script of that prefix.
    for (const script of Object.keys(scripts).filter((candidate) =>
      loop ? candidate.startsWith(name) : candidate === name,
    )) {
      const own = suiteScripts.get(script);
      if (own) calls.push([...own, ...words(rest ?? '')]);
      else start(scripts[script]);
    }
  }
  return { calls, specs };
}

/** Whether something other than a person starts the workflow. */
const startsByItself = ({ on }: Workflow) =>
  (typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on!))
    // Another workflow calls a `workflow_call` one; its own triggers count.
    .some((event) => !['workflow_dispatch', 'workflow_call'].includes(event));

function journeyGroups(document: Workflow) {
  return Object.values(document.jobs ?? {}).flatMap((job) => {
    if (
      !job.steps?.some((step) =>
        step.run?.includes('node .main/scripts/browser-journeys.mjs run'),
      )
    )
      return [];
    const buckets = job.env?.BUCKETS;
    if (!buckets) throw new Error('Browser journeys job has no BUCKETS');
    if (buckets !== '${{ matrix.buckets }}') return [buckets];
    return job.strategy?.matrix?.buckets ?? [];
  });
}

function specsRunBy(workflows: { document: Workflow; shell: string }[]) {
  const run = new Set<string>();
  for (const { document, shell } of workflows) {
    if (!startsByItself(document)) continue;
    const groups = journeyGroups(document);
    if (groups.length) {
      const read = (path: string) => readFileSync(path, 'utf8');
      const manifest = journeyPlan(read('tests/e2e-manifest.mjs'), read);
      for (const group of groups)
        for (const args of suiteCommands(manifest, group))
          for (const spec of select(args)) run.add(spec);
    }
    const { calls, specs } = browserRuns(shell);
    for (const spec of [...specs, ...calls.flatMap(select)]) run.add(spec);
    // The PR smoke suite adds these itself when their files change.
    if (calls.some((argv) => argv.includes('--suite=pr-smoke')))
      for (const { path } of PR_BROWSER_SMOKE_CONTRACT.whenChanged)
        run.add(path);
  }
  return run;
}

const workflow = (file: string, text: string) => {
  const document = parse(text) as Workflow;
  const shell = Object.values(document.jobs ?? {})
    .flatMap(({ steps }) => steps ?? [])
    .map(({ run }) => run ?? '')
    .join('\n');
  return { file, document, shell };
};
const workflows = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => workflow(file, readFileSync(`${WORKFLOWS}/${file}`, 'utf8')));

describe('every call of the E2E runner', () => {
  it('in package.json is accepted', () => {
    expect(suiteScripts.size).toBeGreaterThan(6);
    for (const [name, argv] of suiteScripts)
      expect(() => select(argv), name).not.toThrow();
  });

  it('in a workflow is accepted, and runs the specs it names', () => {
    const calls = workflows.flatMap(({ file, shell }) =>
      browserRuns(shell).calls.map((argv) => ({ file, argv })),
    );
    expect(calls.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        'ci.yml',
        'daily-driver.yml',
        'gallery-pr-check.yml',
        'nightly-gallery.yml',
        'nightly.yml',
      ]),
    );
    for (const { file, argv } of calls) {
      const named = argv.filter((argument) => argument.startsWith('--spec='));
      const label = `${file}: ${argv.join(' ')}`;
      expect(() => select(argv), label).not.toThrow();
      if (named.length > 0)
        expect(select(argv), label).toHaveLength(named.length);
    }
  });
});

describe('a browser spec that no workflow runs', () => {
  const { before, exceptions } = JSON.parse(
    readFileSync(NOT_RUN, 'utf8'),
  ) as NotRun;

  it('is on the list, and only such specs are', () => {
    const run = specsRunBy(workflows);
    const missing = e2eManifest
      .map(({ path }) => path)
      .filter((path) => !run.has(path));
    const listed = [...before, ...Object.keys(exceptions)];
    expect(
      missing.filter((path) => !listed.includes(path)),
      `no workflow that starts by itself runs these; add them to one, or to "exceptions" in ${NOT_RUN} with a reason and an owner`,
    ).toEqual([]);
    expect(
      listed.filter((path) => !missing.includes(path)),
      `a workflow runs these, or they are gone; take them off ${NOT_RUN}`,
    ).toEqual([]);
  });

  it('has a reason and an owner, unless it is one of the old ones', () => {
    // The old ones may only become fewer: lower this with the list.
    expect(before).toHaveLength(42);
    expect(new Set([...before, ...Object.keys(exceptions)]).size).toBe(
      before.length + Object.keys(exceptions).length,
    );
    for (const [path, { reason, owner }] of Object.entries(exceptions)) {
      expect(reason?.length, `${path}: reason`).toBeGreaterThan(20);
      expect(owner, `${path}: owner`).toBeTruthy();
    }
  });

  it('is found behind npm scripts and script files, but not in a workflow only a person starts', () => {
    const file = (on: string, run: string) =>
      workflow(
        'x.yml',
        JSON.stringify({ on, jobs: { a: { steps: [{ run }] } } }),
      );
    const extended = getSpecsForSuite('extended');
    const runs = (on: string, run: string) => [...specsRunBy([file(on, run)])];
    expect(runs('schedule', 'npm run test:e2e:extended')).toEqual(extended);
    expect(runs('workflow_dispatch', 'npm run test:e2e:extended')).toEqual([]);
    expect(
      runs('push', `npm run test:e2e:extended -- --spec=${extended[0]}`),
    ).toEqual([extended[0]]);
    expect(runs('schedule', 'npm run test:ui:journeys')).toContain(
      'tests/paired-device-chat.spec.ts',
    );
    expect(
      runs('schedule', 'npm run "dogfood:daily-driver:$lane" -- --json'),
    ).toContain('tests/daily-driver-switching.spec.ts');
    expect(runs('push', 'npx playwright test tests/a.spec.ts')).toEqual([
      'tests/a.spec.ts',
    ]);
    expect(runs('push', 'npm run test:e2e:pr-smoke')).toContain(
      'tests/notifications-inbox.spec.ts',
    );
    // It names three specs and runs none.
    expect(runs('push', 'npm run test:fixtures:check')).toEqual([]);
  });
});
