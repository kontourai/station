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

test('the CLI passes inherited and shrinking findings, refuses growth and new files, skips token sheets, and rewrites with --update', () => {
  const { cwd, baseline, detailBaseline, sheet, run } = cssFixture();
  writeFileSync(sheet, '.card { color: #fff; z-index: 10; }');
  // Token and generated sheets define the values; they are never counted.
  writeFileSync(
    join(cwd, 'src-ui/src/tokens.css'),
    '.x { background: linear-gradient(#fff, #000); z-index: 99; }',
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
  const detailFixtures = {
    'literal-spacing': 'padding-inline: 8px',
    uppercase: 'text-transform: uppercase',
    'letter-spacing': 'letter-spacing: var(--st-label-tracking)',
    'font-size-small-em': 'font-size: 0.64em',
    'font-size-scaled-down': 'font-size: calc(var(--st-label) * 0.8)',
  };
  const detailFile = 'src-ui/src/views/Details.css';
  const detailSheet = join(cwd, detailFile);
  const inheritedDetails = `.label { ${Object.values(detailFixtures).join('; ')}; }`;
  writeFileSync(detailSheet, inheritedDetails);
  const recordedDetails = JSON.stringify({
    version: 1,
    files: {
      [detailFile]: Object.fromEntries(
        Object.keys(detailFixtures).map((kind) => [kind, 1]),
      ),
    },
  });
  writeFileSync(detailBaseline, recordedDetails);
  const withRelativeSize = JSON.parse(readFileSync(baseline, 'utf8'));
  withRelativeSize.files[detailFile] = { 'font-size-relative': 2 };
  writeFileSync(baseline, JSON.stringify(withRelativeSize));

  const inherited = run();
  expect(inherited.error).toBeUndefined();
  expect(inherited.status, inherited.stderr).toBe(0);
  expect(inherited.stdout).toContain('0 new');
  expect(inherited.stdout).toContain('below the baseline');

  for (const [kind, declaration] of Object.entries(detailFixtures)) {
    writeFileSync(detailSheet, `${inheritedDetails} .new { ${declaration}; }`);
    const violation = run();
    expect(violation.error).toBeUndefined();
    expect(violation.status, violation.stderr).toBe(1);
    expect(violation.stderr).toContain(`${detailFile}: ${kind} (+1)`);
    expect(violation.stderr).toContain(declaration);
  }
  const cannotGrow = run('--update');
  expect(cannotGrow.status, cannotGrow.stderr).toBe(1);
  expect(cannotGrow.stderr).toContain('baseline may only shrink');
  expect(readFileSync(detailBaseline, 'utf8')).toBe(recordedDetails);

  writeFileSync(
    detailSheet,
    '.label { padding: 0 0px; gap: var(--k-space-1, 4px); text-transform: none; font-size: 0.88em; }',
  );
  const inlineFile = 'src-ui/src/views/Details.tsx';
  writeFileSync(
    join(cwd, inlineFile),
    '<span style={{ rowGap: 7, padding: 0, paddingInline: "var(--k-space-1)" }} />',
  );
  const inlineViolation = run();
  expect(inlineViolation.status, inlineViolation.stderr).toBe(1);
  expect(inlineViolation.stderr).toContain(
    `${inlineFile}: literal-spacing (+1)`,
  );
  expect(inlineViolation.stderr).not.toContain(detailFile);
  writeFileSync(join(cwd, inlineFile), '<span style={{ rowGap: 0 }} />');

  // The injected violation: a gradient in a counted sheet and a blur in a
  // new one.
  writeFileSync(
    sheet,
    '.card { color: #fff; z-index: 10; background: linear-gradient(var(--k-bg), transparent); }',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/views/Glass.css'),
    '.glass { backdrop-filter: blur(8px); }',
  );
  const grown = run();
  expect(grown.error).toBeUndefined();
  expect(grown.status, grown.stdout).toBe(1);
  for (const expected of [
    'src-ui/src/views/Card.css: gradient (+1); use a flat --k-* surface.',
    'background: linear-gradient(var(--k-bg), transparent)',
    'src-ui/src/views/Glass.css: backdrop-blur (+1)',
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
  expect(readFileSync(detailBaseline, 'utf8')).toBe(recordedDetails);

  writeFileSync(sheet, '.card { color: #fff; z-index: 10; }');
  writeFileSync(join(cwd, 'src-ui/src/views/Glass.css'), '.glass {}');
  const updated = run('--update');
  expect(updated.status, updated.stderr).toBe(0);
  expect(JSON.parse(readFileSync(baseline, 'utf8'))).toEqual({
    version: 1,
    files: {
      'src-ui/src/views/Card.css': {
        'hex-color': 1,
        'numeric-z-index': 1,
      },
      [detailFile]: { 'font-size-relative': 1 },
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

test('chip roots can retire but cannot trade places or be recorded with --update', () => {
  const { baseline, chipBaseline, sheet, run } = cssFixture();
  const file = 'src-ui/src/views/Card.css';
  const inherited = { version: 1, files: { [file]: { 'old-pill': 1 } } };
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(chipBaseline, JSON.stringify(inherited));
  writeFileSync(
    sheet,
    `.old-pill, .old-pill--active, .status-pill, .count-pill,
      .keep[data-copy=".string-pill"] { content: ".text-badge"; }
      /* .comment-chip { display: flex; } */`,
  );
  const clean = run();
  expect(clean.error).toBeUndefined();
  expect(clean.status, clean.stderr).toBe(0);

  writeFileSync(
    sheet,
    `@media (width > 30rem) {
      .layout { & > :is(.foo-pill, .foo-badge--pending, .foo-chip__label, .foo__pill, .foo__badge--pending, .foo__chip__label, .badge) { display: flex; } }
    }`,
  );
  for (const args of [[], ['--update']]) {
    const seeded = run(...args);
    expect(seeded.error).toBeUndefined();
    expect(seeded.status, seeded.stdout).toBe(1);
    for (const root of [
      'foo-pill',
      'foo-badge',
      'foo-chip',
      'foo__pill',
      'foo__badge',
      'foo__chip',
      'badge',
    ])
      expect(seeded.stderr).toContain(`${file}: new chip CSS root .${root}`);
    expect(JSON.parse(readFileSync(chipBaseline, 'utf8'))).toEqual(inherited);
  }

  writeFileSync(sheet, '.card { display: flex; }');
  const retired = run('--update');
  expect(retired.error).toBeUndefined();
  expect(retired.status, retired.stderr).toBe(0);
  expect(JSON.parse(readFileSync(chipBaseline, 'utf8')).files).toEqual({});
  writeFileSync(sheet, '.old-pill { display: flex; }');
  const reintroduced = run();
  expect(reintroduced.error).toBeUndefined();
  expect(reintroduced.status, reintroduced.stdout).toBe(1);
  expect(reintroduced.stderr).toContain(`${file}: new chip CSS root .old-pill`);
}, 60_000);

test('the CSS gate rejects sub-floor or unproven font math through aliases and tokens', () => {
  const { cwd, baseline, sheet, run } = cssFixture();
  const file = 'src-ui/src/views/Card.css';
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(
    join(cwd, 'src-ui/src/tokens.css'),
    ':root { --text-floor: 11px; --small-space: 8px; --unsafe-face: calc(var(--text-floor) * 0.8); }',
  );
  const safe =
    '.card { font-size: max(var(--text-floor), min(var(--small-space), var(--text-floor))); }';
  writeFileSync(sheet, safe);
  expect(run().status).toBe(0);
  for (const css of [
    '--face-font: calc(var(--text-floor) * 0.8); font-size: var(--face-font)',
    'font-size: var(--unsafe-face)',
    'font-size: calc(var(--text-floor) - var(--small-space))',
    'font-size: calc(var(--text-floor) * var(--shrink))',
    'font-size: min(var(--text-floor), var(--small-space))',
  ]) {
    writeFileSync(sheet, `.card { ${css}; }`);
    const finding = run();
    expect(finding.error).toBeUndefined();
    expect(finding.status, finding.stderr).toBe(1);
    expect(finding.stderr).toContain(`${file}: font-size-scaled-down (+1)`);
  }
  writeFileSync(sheet, safe);
  expect(run().status).toBe(0);
}, 60_000);

test('the chip gate scans package stylesheets and catches suffixed and camelCase roots', () => {
  const { cwd, baseline, sheet, run } = cssFixture();
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  const wrapper = '.card__chips, .card__badges, .cardChips { display: flex; }';
  writeFileSync(sheet, wrapper);
  writeFileSync(
    join(cwd, 'src-ui/src/views/Card.tsx'),
    '<div className="card__chips"><StatusChip>Ready</StatusChip><Tag>Local</Tag></div>',
  );
  expect(run().status).toBe(0);
  for (const [file, root] of [
    ['packages/sdk/src/components/Probe.css', 'foo-pill-sm'],
    ['packages/connect/src/react/Probe.css', 'fooChip'],
    ['src-ui/src/views/Card.css', 'profile-badge-primary'],
    ['src-ui/src/views/Card.css', 'pill-button'],
    ['src-ui/src/views/Card.css', 'Badge'],
  ]) {
    const target = join(cwd, file);
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, `.${root} { display: flex; }`);
    const seeded = run();
    expect(seeded.error).toBeUndefined();
    expect(seeded.status, seeded.stderr).toBe(1);
    expect(seeded.stderr).toContain(`${file}: new chip CSS root .${root}`);
    writeFileSync(target, wrapper);
  }
  expect(run().status).toBe(0);
}, 60_000);

test('only the live-list label rule with the label token may add an uppercase transform', () => {
  const { cwd, baseline, sheet, run } = cssFixture();
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  const owner = join(cwd, 'src-ui/src/index.css');
  const listRule =
    '@media (min-width: 600px) { .st-list-label { text-transform: uppercase; font-size: var(--st-label); } }';
  writeFileSync(owner, listRule);
  const allowed = run();
  expect(allowed.status, allowed.stderr).toBe(0);
  writeFileSync(
    owner,
    `${listRule}
${listRule}`,
  );
  const duplicate = run();
  expect(duplicate.status, duplicate.stderr).toBe(1);
  expect(duplicate.stderr).toContain('src-ui/src/index.css: uppercase (+1)');

  writeFileSync(
    owner,
    '.st-list-label, .toolbar { font-size: var(--st-label); text-transform: uppercase; } .st-list-label { text-transform: uppercase; } .eyebrow { font-size: var(--st-label); text-transform: uppercase; }',
  );
  writeFileSync(
    join(cwd, 'src-ui/src/views/List.tsx'),
    '<span style={{ textTransform: "uppercase" }} />',
  );
  writeFileSync(sheet, listRule);
  const denied = run('--update');
  expect(denied.status, denied.stderr).toBe(1);
  expect(denied.stderr).toContain('src-ui/src/index.css: uppercase (+3)');
  expect(denied.stderr).toContain('src-ui/src/views/Card.css: uppercase (+1)');
  expect(denied.stderr).toContain('src-ui/src/views/List.tsx: uppercase (+1)');
});

test.each([
  ['CSS capitalize', 'capitalize', '.probe { text-transform: capitalize }'],
  [
    'CSS font shorthand',
    'small-caps',
    '.probe { font: small-caps var(--st-label) var(--k-font-ui) }',
  ],
  ['CSS font-variant', 'small-caps', '.probe { font-variant: small-caps }'],
  [
    'CSS font-variant-caps',
    'small-caps',
    '.probe { font-variant-caps: all-small-caps }',
  ],
  ['CSS smcp', 'small-caps', '.probe { font-feature-settings: "smcp" }'],
  ['CSS c2sc', 'small-caps', '.probe { font-feature-settings: "c2sc" 1 }'],
])('the CLI refuses %s', (_name, kind, source) => {
  const { baseline, sheet, run } = cssFixture();
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(sheet, source);
  const result = run();
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(`src-ui/src/views/Card.css: ${kind} (+1)`);
});

test.each([
  [
    'inline textTransform',
    'capitalize',
    '<p style={{ textTransform: "capitalize" }} />',
  ],
  [
    'inline fontVariant',
    'small-caps',
    '<p style={{ fontVariant: "small-caps" }} />',
  ],
  [
    'inline fontVariantCaps',
    'small-caps',
    '<p style={{ fontVariantCaps: "all-small-caps" }} />',
  ],
  [
    'inline fontFeatureSettings',
    'small-caps',
    `<p style={{ fontFeatureSettings: '"smcp"' }} />`,
  ],
  [
    'rendered toUpperCase',
    'rendered-uppercase',
    '<p>{label.toUpperCase()}</p>',
  ],
  [
    'rendered toLocaleUpperCase',
    'rendered-uppercase',
    '<p title={label.toLocaleUpperCase()} />',
  ],
])(
  'the CLI refuses %s and permits non-display normalization',
  (_name, kind, source) => {
    const { cwd, baseline, sheet, run } = cssFixture();
    const file = 'src-ui/src/views/Case.tsx';
    writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
    writeFileSync(
      sheet,
      '.probe { font-variant-caps: normal; font-feature-settings: "smcp" off, "c2sc" 0 }',
    );
    writeFileSync(
      join(cwd, file),
      'const id = token.toUpperCase(); const v = <code>{id.toUpperCase()}</code>;',
    );
    const clean = run();
    expect(clean.status, clean.stderr).toBe(0);
    writeFileSync(join(cwd, file), source);
    const result = run();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(`${file}: ${kind} (+1)`);
  },
);

test('the CLI permits sentence starts and owned initials, and still rejects uppercased display text', () => {
  const { cwd, baseline, sheet, run } = cssFixture();
  writeFileSync(baseline, JSON.stringify({ version: 1, files: {} }));
  writeFileSync(sheet, '.probe { color: inherit }');
  const file = 'src-ui/src/views/Case.tsx';
  const avatarFile = 'src-ui/src/components/modals/UserDetailModal.tsx';
  const railFile = 'src-ui/src/components/coding-layout/CodingWorkbench.tsx';
  for (const folder of ['components/modals', 'components/coding-layout']) {
    mkdirSync(join(cwd, 'src-ui/src', folder), { recursive: true });
  }
  writeFileSync(
    join(cwd, avatarFile),
    'const Avatar = ({ alias }: { alias: string }) => <span className="user-detail-avatar-initial">{alias[0]?.toUpperCase() || "?"}</span>;',
  );
  writeFileSync(
    join(cwd, railFile),
    '<span className="coding-workbench__rail-initials">{label.trim().slice(0, 2).toLocaleUpperCase()}</span>',
  );
  writeFileSync(
    join(cwd, file),
    '<><p>{name[0]!.toUpperCase() + name.slice(1)}</p><p>{name.charAt(0).toUpperCase() + name.slice(1)}</p><p>{`${name.charAt(0).toUpperCase()}${name.slice(1)} is ready`}</p></>',
  );
  const allowed = run();
  expect(allowed.status, allowed.stderr).toBe(0);

  writeFileSync(
    join(cwd, file),
    '<><p>{labels[0].toUpperCase()}</p><span className="coding-workbench__rail-initials">{label.trim().slice(0, 2).toLocaleUpperCase()}</span></>',
  );
  const denied = run();
  expect(denied.status, denied.stderr).toBe(1);
  expect(denied.stderr).toContain(`${file}: rendered-uppercase (+2)`);
  writeFileSync(
    join(cwd, avatarFile),
    'const Avatar = ({ aliases }: { aliases: string[] }) => <span className="user-detail-avatar-initial">{aliases[0]?.toUpperCase() || "?"}</span>;',
  );
  const array = run();
  expect(array.status, array.stderr).toBe(1);
  expect(array.stderr).toContain(`${avatarFile}: rendered-uppercase (+1)`);
});
