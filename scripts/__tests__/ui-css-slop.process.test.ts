import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import { sanitizedGitEnvironment } from '../lib/git-environment.mjs';

const makeTempDir = trackTempDirs();
const entry = resolve('scripts/ui-css-slop.mjs');

function cssFixture() {
  const cwd = makeTempDir('station-ui-css-slop-cli-');
  const env = sanitizedGitEnvironment();
  const git = spawnSyncBounded('git', ['init', '--quiet'], {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
  });
  expect(git.error).toBeUndefined();
  expect(git.status, git.stderr).toBe(0);
  mkdirSync(join(cwd, 'scripts'));
  mkdirSync(join(cwd, 'src-ui/src/views'), { recursive: true });
  const baseline = join(cwd, 'scripts/ui-css-slop-baseline.json');
  const detailBaseline = join(cwd, 'scripts/ui-css-detail-baseline.json');
  const chipBaseline = join(cwd, 'scripts/ui-chip-roots-baseline.json');
  const sheet = join(cwd, 'src-ui/src/views/Card.css');
  const run = (...args: string[]) =>
    spawnSyncBounded(process.execPath, [entry, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15_000,
    });
  writeFileSync(chipBaseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(detailBaseline, JSON.stringify({ version: 1, files: {} }));
  return { cwd, baseline, chipBaseline, detailBaseline, sheet, run };
}

test('the CLI passes inherited and shrinking findings, refuses growth and new files, skips token sheets, and rewrites shrink-only with --update', () => {
  const { cwd, baseline, detailBaseline, sheet, run } = cssFixture();
  writeFileSync(sheet, '.card { color: #fff; z-index: 10; }');
  // Token and generated sheets define values; they are never counted.
  writeFileSync(
    join(cwd, 'src-ui/src/tokens.css'),
    ':root { --text-floor: 11px; --unsafe-face: calc(var(--text-floor) * 0.8); } .x { background: linear-gradient(#fff, #000); z-index: 99; }',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/color-themes.startup.generated.css'),
    '.x { color: #123456; }',
  );
  writeFileSync(
    baseline,
    JSON.stringify({
      version: 1,
      files: {
        'src-ui/src/views/Card.css': { 'hex-color': 2, 'numeric-z-index': 1 },
      },
    }),
  );

  const inherited = run();
  expect(inherited.error).toBeUndefined();
  expect(inherited.status, inherited.stderr).toBe(0);
  expect(inherited.stdout).toContain('0 new');
  expect(inherited.stdout).toContain('below the baseline');

  // Growth across CSS slop, detail, scaled-down token alias, rendered uppercase and inline JSX.
  writeFileSync(
    sheet,
    '.card { color: #fff; z-index: 10; background: linear-gradient(var(--k-bg), transparent); font-size: var(--unsafe-face); padding-inline: 8px; }',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/views/Glass.css'),
    '.glass { backdrop-filter: blur(8px); }',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/views/Details.tsx'),
    'const id = token.toUpperCase(); export const D = () => <><span style={{ rowGap: 7 }} /><p>{label.toUpperCase()}</p><p>{name[0]!.toUpperCase() + name.slice(1)}</p></>;',
  );
  const grown = run();
  expect(grown.error).toBeUndefined();
  expect(grown.status, grown.stdout).toBe(1);
  for (const expected of [
    'src-ui/src/views/Card.css: gradient (+1); use a flat --k-* surface.',
    'src-ui/src/views/Card.css: font-size-scaled-down (+1)',
    'src-ui/src/views/Card.css: literal-spacing (+1)',
    'src-ui/src/views/Glass.css: backdrop-blur (+1)',
    'src-ui/src/views/Details.tsx: literal-spacing (+1)',
    'src-ui/src/views/Details.tsx: rendered-uppercase (+1)',
  ]) {
    expect(grown.stderr).toContain(expected);
  }
  expect(grown.stderr).not.toContain('tokens.css');
  expect(grown.stderr).not.toContain('generated.css');
  expect(grown.stderr).not.toContain('hex-color');

  const beforeUpdate = readFileSync(baseline, 'utf8');
  const refused = run('--update');
  expect(refused.status, refused.stderr).toBe(1);
  expect(refused.stderr).toContain('baseline may only shrink');
  expect(readFileSync(baseline, 'utf8')).toBe(beforeUpdate);

  writeFileSync(sheet, '.card { color: #fff; z-index: 10; }');
  writeFileSync(join(cwd, 'src-ui/src/views/Glass.css'), '.glass {}');
  writeFileSync(
    join(cwd, 'src-ui/src/views/Details.tsx'),
    '<span style={{ rowGap: 0 }} />',
  );
  const updated = run('--update');
  expect(updated.status, updated.stderr).toBe(0);
  expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual({
    version: 1,
    files: {
      'src-ui/src/views/Card.css': {
        'hex-color': 1,
        'numeric-z-index': 1,
      },
    },
  });
  expect(JSON.parse(readFileSync(detailBaseline, 'utf8'))).toEqual({
    version: 1,
    files: {},
  });
  expect(run().status).toBe(0);

  writeFileSync(baseline, JSON.stringify({ version: 1, files: [] }));
  const malformed = run();
  expect(malformed.status).toBe(1);
  expect(malformed.stderr).toContain('UI CSS slop inventory must be an object');
}, 60_000);

test('chip roots can retire, scan packages, and cannot be widened with --update', () => {
  const { cwd, baseline, chipBaseline, sheet, run } = cssFixture();
  const file = 'src-ui/src/views/Card.css';
  const inherited = { version: 1, files: { [file]: { 'old-pill': 1 } } };
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(chipBaseline, JSON.stringify(inherited));
  writeFileSync(
    sheet,
    `.old-pill, .old-pill--active, .status-pill, .count-pill, .card__chips { display: flex; }`,
  );
  expect(run().status).toBe(0);

  const sdkProbe = 'packages/sdk/src/components/Probe.css';
  mkdirSync(resolve(cwd, sdkProbe, '..'), { recursive: true });
  writeFileSync(join(cwd, sdkProbe), '.foo-pill-sm { display: flex; }');
  writeFileSync(
    sheet,
    `@media (width > 30rem) { .layout { & > :is(.foo-pill, .foo-badge--pending, .badge) { display: flex; } } }`,
  );
  const seeded = run('--update');
  expect(seeded.error).toBeUndefined();
  expect(seeded.status, seeded.stdout).toBe(1);
  for (const expected of [
    `${file}: new chip CSS root .foo-pill`,
    `${file}: new chip CSS root .foo-badge`,
    `${file}: new chip CSS root .badge`,
    `${sdkProbe}: new chip CSS root .foo-pill-sm`,
  ]) {
    expect(seeded.stderr).toContain(expected);
  }
  expect(JSON.parse(readFileSync(chipBaseline, 'utf8'))).toEqual(inherited);

  writeFileSync(join(cwd, sdkProbe), '.card__chips { display: flex; }');
  writeFileSync(sheet, '.card { display: flex; }');
  const retired = run('--update');
  expect(retired.status, retired.stderr).toBe(0);
  expect(JSON.parse(readFileSync(chipBaseline, 'utf8')).files).toEqual({});

  writeFileSync(sheet, '.old-pill { display: flex; }');
  const reintroduced = run();
  expect(reintroduced.status, reintroduced.stdout).toBe(1);
  expect(reintroduced.stderr).toContain(`${file}: new chip CSS root .old-pill`);
}, 60_000);
