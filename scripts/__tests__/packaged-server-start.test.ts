import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs';
import { startPackagedServer } from '../packaged-server-start.mjs';
import { evaluateIf } from './helpers/github-if.js';

const makeTempDir = trackTempDirs();

/** An app laid out like the finished one, whose server is `code`. */
function appWith(code: string, node = true) {
  const folder = makeTempDir('station-fake-app-');
  const contents = join(folder, 'Station Fake.app', 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Resources', 'dist-server'), { recursive: true });
  if (node)
    symlinkSync(process.execPath, join(contents, 'MacOS', 'station-node'));
  writeFileSync(
    join(contents, 'Resources', 'dist-server', 'command-station.js'),
    code,
  );
  return { folder, app: join(folder, 'Station Fake.app') };
}

const answering = (status: number, body: unknown, before = '') => `
${before}
const server = require('node:http').createServer((request, response) => {
  response.statusCode = request.url === '/.well-known/station/v1' ? ${status} : 404;
  response.end(${JSON.stringify(JSON.stringify(body))});
});
server.listen(0, '127.0.0.1', () =>
  console.log(JSON.stringify({ port: server.address().port })));
`;
const HANDSHAKE = { schemaVersion: 1, environmentId: 'e1' };

// The finished app exists for macOS only; Windows has no such layout.
describe.skipIf(process.platform === 'win32')(
  'the server of a finished app, started alone',
  () => {
    test('answers, gets nothing of the caller, and is gone afterwards', async () => {
      const seenAt = join(makeTempDir('station-fake-seen-'), 'seen.json');
      const { folder, app } = appWith(
        answering(
          200,
          HANDSHAKE,
          `require('node:fs').writeFileSync(${JSON.stringify(seenAt)},
            JSON.stringify({ pid: process.pid, env: process.env, home: require('node:fs').readdirSync(process.env.HOME) }));`,
        ),
      );
      process.env.STATION_FAKE_TOKEN = 'of the job';
      try {
        expect(await startPackagedServer(app)).toBeGreaterThan(0);
      } finally {
        delete process.env.STATION_FAKE_TOKEN;
      }
      const seen = JSON.parse(readFileSync(seenAt, 'utf8'));
      expect(JSON.stringify(seen.env)).not.toContain('of the job');
      expect(seen.env.HOME).not.toBe(process.env.HOME);
      expect(seen.home).toEqual([]);
      expect(() => process.kill(seen.pid, 0)).toThrow();
      expect(() => readdirSync(seen.env.STATION_ROOT)).toThrow();
      expect(readdirSync(folder)).toEqual(['Station Fake.app']);
    });

    test.each([
      [
        'a server that throws',
        `throw new Error('a module is missing')`,
        /ended with code 1[\s\S]*a module is missing/,
      ],
      [
        'a bundled file, whose one line is longer than a pipe takes',
        `/* ${'x'.repeat(200_000)} */ throw new Error('a module is missing')`,
        /ended with code 1[\s\S]*a module is missing/,
      ],
      ['a server that says nothing', 'setInterval(() => {}, 1000)', /no port/],
      [
        'a server that answers something else',
        answering(200, { hello: 'x' }),
        /gave no answer: HTTP 200/,
      ],
      ['a server that refuses', answering(500, HANDSHAKE), /HTTP 500/],
      [
        'a port nobody listens on',
        `console.log('{"port": 9}'); setInterval(() => {}, 1000)`,
        /port 9 gave no answer/,
      ],
    ])('is a failure with its reason: %s', async (_name, code, reason) => {
      await expect(
        startPackagedServer(appWith(code).app, { startsWithin: 2_000 }),
      ).rejects.toThrow(reason);
    });

    test('an app without its own Node is a failure', async () => {
      await expect(
        startPackagedServer(appWith(answering(200, HANDSHAKE), false).app),
      ).rejects.toThrow(/station-node/);
    });

    test('the command reads the packed app and ends with 0 or 1', () => {
      const run = (code: string) => {
        const { folder } = appWith(code);
        const archive = join(folder, 'app.tar.gz');
        execFileSync(
          'tar',
          ['-czf', archive, '-C', folder, 'Station Fake.app'],
          { windowsHide: true },
        );
        return spawnSync(
          process.execPath,
          ['scripts/packaged-server-start.mjs', archive],
          { encoding: 'utf8', windowsHide: true },
        );
      };
      const good = run(answering(200, HANDSHAKE));
      expect(good.stdout).toMatch(/started alone and answered after/);
      expect(good.status).toBe(0);
      const broken = run(`throw new Error('a module is missing')`);
      expect(broken.stderr).toContain('a module is missing');
      expect(broken.status).toBe(1);
    });
  },
);

describe('the Nightly reports it and holds nothing back', () => {
  const workflow = (name: string) =>
    parse(readFileSync(`.github/workflows/${name}`, 'utf8'));

  const macs = ['stage-macos', 'stage-macos-2', 'stage-macos-3'];
  test.each(macs)(
    'it is the last step of %s, after the upload, and cannot fail the build',
    (mac) => {
      const { outputs, steps } = workflow('nightly-native-stage.yml').jobs[mac];
      const last = steps.at(-1);
      expect(last).toMatchObject({
        id: 'server_start',
        'continue-on-error': true,
        'timeout-minutes': 2,
      });
      expect(last.run).toContain('scripts/packaged-server-start.mjs');
      expect(steps.at(-2).uses).toMatch(/^actions\/upload-artifact@/);
      expect(outputs.server_start).toBe('${{ steps.server_start.outcome }}');
    },
  );

  test('the stage reports whichever Mac built the app', () => {
    const { value } = workflow('nightly-native-stage.yml').on.workflow_call
      .outputs.macos_server_start;
    for (const mac of macs)
      expect(value).toContain(`jobs.${mac}.outputs.server_start`);
  });

  const reports = ['desktop-server-start', 'desktop-app-start'];

  test.each(reports)('%s runs only when every native build is there', (id) => {
    const { if: condition } = workflow('nightly.yml').jobs[id];
    const runs = (
      result: string,
      stage: string,
      { attempt = '1', build = 'true' } = {},
    ) =>
      evaluateIf(condition.replaceAll('github.run_attempt', `'${attempt}'`), {
        needs: {
          'test-gate': { result: 'success', outputs: {} },
          'native-stage': { result, outputs: {} },
          'native-reservation': {
            result: 'success',
            outputs: { stage, build },
          },
        },
      });
    expect(runs('success', 'ready')).toBe(true);
    // A later Mac took over, and GitHub lost what the stage reported.
    for (const result of ['', 'abandoned', 'cancelled', 'failure'])
      expect(runs(result, 'recovered')).toBe(true);
    // A rerun has no list of its own to check, and only the stage's result.
    expect(runs('success', '', { attempt: '2' })).toBe(true);
    expect(runs('failure', '', { attempt: '2' })).toBe(false);
    expect(runs('success', '', { build: 'false' })).toBe(false);
    // No Mac at all, or a lost build that gets its retry, whatever the stage
    // claims: a red report would take the retry away (`nightly-retry.mjs`).
    for (const stage of ['no-mac', 'incomplete', 'unverified', 'ios', ''])
      for (const result of ['success', 'failure', 'cancelled', ''])
        expect(runs(result, stage), `${result}/${stage}`).toBe(false);
  });

  test('a red report holds nothing back and can publish nothing', () => {
    const { jobs } = workflow('nightly.yml');
    const waitsFor = (id: string, seen = new Set<string>()) => {
      for (const needed of [jobs[id].needs ?? []].flat())
        if (!seen.has(needed)) waitsFor(needed, seen.add(needed));
      return seen;
    };
    for (const id of Object.keys(jobs))
      if (id !== 'retry')
        for (const report of reports)
          expect([...waitsFor(id)], id).not.toContain(report);
    // Nothing waits for the retry decision either.
    expect(Object.keys(jobs).filter((id) => waitsFor(id).has('retry'))).toEqual(
      [],
    );
    expect(jobs['desktop-server-start'].permissions).toEqual({});
    expect(jobs['desktop-app-start'].permissions).toEqual({ contents: 'read' });
    for (const id of reports) {
      expect(jobs[id].environment).toBeUndefined();
      expect(JSON.stringify(jobs[id])).not.toMatch(/secrets\.|github\.token/);
      for (const { uses = '' } of jobs[id].steps)
        expect(uses).toMatch(
          /^$|^actions\/(checkout|download-artifact|upload-artifact)@/,
        );
    }
  });

  test('its own job turns red unless the outcome is success, and no publisher waits for it', () => {
    const { jobs } = workflow('nightly.yml');
    const { steps } = jobs['desktop-server-start'];
    for (const [outcome, stage, status, said] of [
      ['success', 'ready', 0, ''],
      ['failure', 'ready', 1, '::error::'],
      ['', 'ready', 1, '::error::'],
      ['', '', 1, '::error::'],
      ['failure', 'recovered', 1, '::error::'],
      // GitHub lost the report: that is no failure, and no proof either.
      ['', 'recovered', 0, '::warning::'],
    ] as const) {
      const told = spawnSync('bash', ['-c', steps[0].run], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, OUTCOME: outcome, STAGE: stage },
        windowsHide: true,
      });
      expect(told.status, `${outcome}/${stage}`).toBe(status);
      expect(told.stdout.startsWith(said), `${outcome}/${stage}`).toBe(true);
    }
    // The retry decision reads every finished job; nothing that publishes waits.
    expect(
      Object.keys(jobs).filter((id) =>
        [jobs[id].needs].flat().includes('desktop-server-start'),
      ),
    ).toEqual(['retry']);
  });
});
