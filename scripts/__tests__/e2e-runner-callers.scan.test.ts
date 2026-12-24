import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { getSpecsForSuite } from '../../tests/e2e-manifest.mjs';
import { resolveE2ERunnerSelection } from '../lib/e2e-runner-options.mjs';

// The runner refuses an argument it does not know. This reads every call in
// package.json and the workflows and gives each one to it, so a call it would
// refuse fails here and not in a scheduled run nobody watches.

const RUNNER = 'node scripts/run-e2e-suite.mjs';
const WORKFLOWS = '.github/workflows';
const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts: Record<string, string>;
};

/** Shell words, without quotes; a variable stands for one screen name. */
const words = (text: string) =>
  [...text.matchAll(/(?:[^\s'"]|'[^']*'|"[^"]*")+/g)].map(([word]) =>
    word.replace(/\$\{?\w+\}?/g, 'home').replace(/['"]/g, ''),
  );

const suiteScripts = new Map(
  Object.entries(scripts)
    .filter(([, command]) => command.startsWith(`${RUNNER} `))
    .map(([name, command]) => [name, words(command.slice(RUNNER.length))]),
);

type Step = { run?: string };
const calls = readdirSync(WORKFLOWS)
  .filter((file) => /\.ya?ml$/.test(file))
  .flatMap((file) => {
    const { jobs } = parse(readFileSync(`${WORKFLOWS}/${file}`, 'utf8')) as {
      jobs?: Record<string, { steps?: Step[] }>;
    };
    return Object.values(jobs ?? {})
      .flatMap(({ steps }) => steps ?? [])
      .flatMap(({ run }) => (run ?? '').split(/\n|&&|\|\|?|;/))
      .flatMap((line) => {
        const call = /\bnpm run ([\w:-]+)(?: -- (.*))?/.exec(line);
        const own = call && suiteScripts.get(call[1]);
        return own ? [{ file, argv: [...own, ...words(call[2] ?? '')] }] : [];
      });
  });

function select(argv: string[]) {
  const suite = argv
    .find((argument) => argument.startsWith('--suite='))
    ?.slice('--suite='.length);
  return resolveE2ERunnerSelection(argv, suite, getSpecsForSuite(suite));
}

describe('every call of the E2E runner', () => {
  it('in package.json is accepted', () => {
    expect(suiteScripts.size).toBeGreaterThan(6);
    for (const [name, argv] of suiteScripts)
      expect(() => select(argv), name).not.toThrow();
  });

  it('in a workflow is accepted, and runs the specs it names', () => {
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
        expect(select(argv).specs, label).toHaveLength(named.length);
    }
  });
});
