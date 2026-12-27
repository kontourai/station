import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  collectPublicFailures,
  isPrivateSpec,
} from '../e2e-public-failures.mjs';

const makeTempDir = trackTempDirs();

/** One runner instance with a report, a Station log and two failed tests. */
function results(tests: { file: string; title: string; error: string }[]) {
  const root = makeTempDir('e2e-public-failures-');
  const phase = join(root, 'test-results/e2e-product-1-a/parallel-safe');
  mkdirSync(phase, { recursive: true });
  writeFileSync(join(phase, '../station.log'), 'GET /api/devices secret');
  writeFileSync(join(root, 'outside.png'), 'outside');
  const specs = tests.map(({ file, title, error }, index) => {
    const own = join(phase, `test-${index}`);
    mkdirSync(own);
    writeFileSync(join(own, 'test-failed-1.png'), title);
    writeFileSync(join(own, 'trace.zip'), title);
    return {
      file,
      title,
      tests: [
        {
          status: 'unexpected',
          results: [
            {
              error: { message: `\u001b[31m${error}\u001b[39m\nsecond line` },
              attachments: [
                { name: 'screenshot', path: join(own, 'test-failed-1.png') },
                { name: 'trace', path: join(own, 'trace.zip') },
                { name: 'elsewhere', path: join(root, 'outside.png') },
                { name: 'inline' },
              ],
            },
          ],
        },
      ],
    };
  });
  writeFileSync(
    join(phase, 'report.json'),
    JSON.stringify({ suites: [{ specs: [], suites: [{ specs }] }] }),
  );
  return {
    dir: join(root, 'test-results'),
    out: join(root, 'public'),
  };
}
const files = (dir: string) =>
  readdirSync(dir, { recursive: true }).map(String).sort();

describe('what a public workflow keeps of failed browser specs', () => {
  it('keeps the pictures, trace and error line of an ordinary spec', () => {
    const { dir, out } = results([
      { file: 'schedule.spec.ts', title: 'lists jobs', error: 'row missing' },
    ]);
    expect(collectPublicFailures(dir, out).kept).toBe(2);
    expect(files(out)).toEqual([
      '1-schedule.spec',
      join('1-schedule.spec', 'test-failed-1.png'),
      join('1-schedule.spec', 'trace.zip'),
      'summary.md',
    ]);
  });

  it('says only that a private spec is red, and copies nothing of it', () => {
    const { dir, out } = results([
      {
        file: 'device-pairing-mobile.spec.ts',
        title: 'refuses a stranger',
        error: 'a stranger got in',
      },
    ]);
    const { summary } = collectPublicFailures(dir, out);
    expect(files(out)).toEqual(['summary.md']);
    expect(summary).toContain(
      '- `tests/device-pairing-mobile.spec.ts`: red, details with the owner; run `npm run test:e2e:product -- --spec=tests/device-pairing-mobile.spec.ts`',
    );
    expect(summary).not.toMatch(/stranger/);
  });

  it('treats these areas, and a spec it does not know, as private', () => {
    for (const name of [
      'connections-crud',
      'connect-remote-auth-recovery',
      'device-pane',
      'member-passkeys-live',
      'project-guest-admin-live',
      'approval-spilled-content',
      'mobile-request-sheet',
      'plugin-host-security',
      'answer-share-live',
      'csp-shell',
      'operator-sessions',
      'attention-inbox-gates',
      'project-task-room-collaboration',
      'client-authority-live',
      'not-in-the-manifest',
    ])
      expect(isPrivateSpec(`tests/${name}.spec.ts`), name).toBe(true);
    for (const name of [
      'schedule',
      'skills',
      'settings',
      'chat-replay',
      'accessibility-core',
      'pull-request-review',
      'personal-board-authoring',
    ])
      expect(isPrivateSpec(`tests/${name}.spec.ts`), name).toBe(false);
  });

  it('names a suite that stopped before its first test', () => {
    const { dir, out } = results([
      { file: 'schedule.spec.ts', title: 'lists jobs', error: 'row missing' },
    ]);
    const stopped = join(dir, 'e2e-starter-clean-install-1798160374101-avhuw6');
    mkdirSync(stopped);
    writeFileSync(join(stopped, 'station.log'), 'GET /api/devices secret');
    const { summary, lines } = collectPublicFailures(dir, out);
    expect(lines).toHaveLength(2);
    expect(summary).toContain(
      '- suite `starter-clean-install`: red, it stopped before its first test; run `npm run test:e2e:starter-clean-install`',
    );
    expect(files(out)).not.toContain('station.log');
    // The log wrapper asks for one such folder at a time.
    expect(collectPublicFailures(stopped, out).lines).toEqual([lines[1]]);
  });

  it('says so when nothing was reported', () => {
    const root = makeTempDir('e2e-public-failures-');
    const { summary } = collectPublicFailures(
      join(root, 'missing'),
      join(root, 'public'),
    );
    expect(summary).toContain('No report names a failed test');
    expect(existsSync(join(root, 'public/summary.md'))).toBe(true);
  });
});
