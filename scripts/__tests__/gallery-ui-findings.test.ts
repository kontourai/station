import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';

const JUDGE = resolve('scripts/gallery-ui-findings.mjs');
const makeTempDir = trackTempDirs();
const scratch = () => makeTempDir('gallery-ui-findings-');

// The entry shape tests/screenshots.spec.ts writes to capture.json.
function screen(
  name: string,
  uiAudit: unknown,
  overrides: Record<string, unknown> = {},
) {
  return {
    file: `${name}.png`,
    ok: true,
    name,
    viewport: { width: 390, height: 844 },
    error: null,
    sha256: 'a'.repeat(64),
    controls: [],
    uiAudit,
    ...overrides,
  };
}
const audit = (...identities: string[]) => ({
  findings: identities.map((identity) => ({ identity, detail: 'measured' })),
  measured: { controls: 4, smallTargets: 0, viewport: 390 },
});

function gallery(
  root: string,
  screens: unknown[],
  selection: string[] | null = null,
) {
  const dir = join(root, 'gallery');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'capture.json'),
    JSON.stringify({
      schemaVersion: 1,
      runId: null,
      capturedAt: '2026-10-25T00:00:00.000Z',
      expected: screens.length,
      selection,
      screens,
    }),
  );
  return dir;
}

function allowlist(root: string, screens: Record<string, string[]>) {
  const path = join(root, 'allowlist.json');
  writeFileSync(path, JSON.stringify({ schemaVersion: 1, screens }));
  return path;
}

function judge(args: string[], cwd = process.cwd()) {
  const run = spawnSync('node', [JUDGE, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  return { status: run.status, out: run.stdout + run.stderr };
}

describe('gallery-ui-findings check', () => {
  it('blocks small phone text on selected screens', () => {
    const root = scratch();
    const measured = {
      smallFieldText: [{ anchor: 'input[Search]', pixels: 14 }],
    };
    const dir = gallery(
      root,
      ['home', 'agents'].map((name) =>
        screen(name, {
          findings: [
            {
              identity: 'field-text:small:input[Search]',
              detail: '14px text, under the 16px phone minimum',
            },
          ],
          measured,
        }),
      ),
    );
    const run = judge([
      'check',
      `--gallery=${dir}`,
      `--allowlist=${allowlist(root, {})}`,
      '--screens=home',
    ]);
    expect(run.status).toBe(1);
    expect(run.out).toContain(
      'FAIL home: field-text:small:input[Search] — 14px text',
    );
    expect(run.out).not.toContain('FAIL agents');
  });

  it.each([false, true])(
    'preserves judge exits with optional diagnostics=%s',
    (includeDiagnostics) => {
      const root = scratch();
      const finding = {
        identity: 'hit-target:overlap:First / Second',
        detail: 'touch targets overlap',
        ...(includeDiagnostics
          ? {
              diagnostics: {
                version: 1,
                overlapWidth: 20,
                overlapHeight: 30,
                firstCentreHitPresent: true,
              },
            }
          : {}),
      };
      const dir = gallery(root, [
        screen('home', {
          findings: [finding],
          measured: { controls: 2, smallTargets: 0, viewport: 390 },
        }),
      ]);
      const list = allowlist(root, {});
      const failed = judge([
        'check',
        `--gallery=${dir}`,
        `--allowlist=${list}`,
      ]);
      expect(failed.status).toBe(1);
      expect(failed.out).toContain(
        'FAIL home: hit-target:overlap:First / Second — touch targets overlap',
      );
      expect(failed.out).toContain('1 finding(s), 1 not allowlisted');
      writeFileSync(
        list,
        JSON.stringify({
          schemaVersion: 1,
          screens: { home: [finding.identity] },
        }),
      );
      const accepted = judge([
        'check',
        `--gallery=${dir}`,
        `--allowlist=${list}`,
      ]);
      expect(accepted.status).toBe(0);
      expect(accepted.out).toContain('1 finding(s), 0 not allowlisted');
      const unknown = judge([
        'check',
        `--gallery=${dir}`,
        `--allowlist=${list}`,
        '--screens=missing',
      ]);
      expect(unknown.status).toBe(2);
      expect(unknown.out).toContain('missing');
    },
  );

  it('fails an unlisted finding, naming the screen and the finding', () => {
    const root = scratch();
    const dir = gallery(root, [
      screen('home', audit('overflow:document', 'hit-target:small:Save')),
    ]);
    const list = allowlist(root, { home: ['overflow:document'] });
    const run = judge(['check', `--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(1);
    expect(run.out).toContain('FAIL home: hit-target:small:Save — measured');
    expect(run.out).not.toContain('FAIL home: overflow:document');
  });

  it('keys the allowlist by screen: the same finding elsewhere still fails', () => {
    const root = scratch();
    const dir = gallery(root, [
      screen('home', audit('overflow:document')),
      screen('agents', audit('overflow:document')),
    ]);
    const list = allowlist(root, { home: ['overflow:document'] });
    const run = judge([`--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(1);
    expect(run.out).toContain('FAIL agents: overflow:document');
  });

  it('points at a likely rekey when a renamed finding fails', () => {
    const root = scratch();
    const dir = gallery(root, [
      screen(
        'home',
        audit('axe:label-content-name-mismatch:button.x[New name]'),
      ),
    ]);
    const list = allowlist(root, {
      home: ['axe:label-content-name-mismatch:button.x[Old name]'],
    });
    const run = judge(['check', `--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(1);
    expect(run.out).toContain(
      'LIKELY REKEY home: axe:label-content-name-mismatch:button.x[Old name] → axe:label-content-name-mismatch:button.x[New name]',
    );
  });

  it('prints each transient second capture without changing the verdict', () => {
    const root = scratch();
    const dir = gallery(root, [screen('home', audit())]);
    const path = join(dir, 'capture.json');
    const capture = JSON.parse(readFileSync(path, 'utf8'));
    const identity =
      'app-error-surface: lazy-boundary-row; failed chunk requests: /assets/CoreUpdateLaunchCheck-<hash>.js';
    capture.secondCaptures = [
      { screen: 'home', identity, second: 'passed' },
      { screen: 'home', identity, second: 'app-error-surface' },
    ];
    writeFileSync(path, JSON.stringify(capture));
    const list = allowlist(root, {});
    const run = judge(['check', `--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(0);
    expect(
      run.out.split('\n').filter((line) => line.startsWith('TRANSIENT')),
    ).toEqual([`TRANSIENT home: passed on a second capture after ${identity}`]);
    expect(run.out).toContain('OK: 1 screen(s)');
  });

  it('notes a file that was lost once, and fails on one lost twice', () => {
    const root = scratch();
    const identity = 'lost-file:/assets/HeaderBreadcrumb-<hash>.js';
    const dir = gallery(root, [
      screen('home', audit()),
      screen('room', audit(identity)),
    ]);
    const path = join(dir, 'capture.json');
    const capture = JSON.parse(readFileSync(path, 'utf8'));
    const files = [
      {
        path: '/assets/HeaderBreadcrumb-abcdefgh.js',
        error: 'net::ERR_ABORTED',
      },
    ];
    capture.lostFileCaptures = [
      { screen: 'home', files, secondFiles: [], second: 'passed' },
      {
        screen: 'room',
        files,
        secondFiles: [
          ...files,
          { path: '/assets/index-abcdefgh.css', error: 'HTTP 404' },
        ],
        second: 'lost-again',
      },
    ];
    // The error surface was gone the second time, the file was not.
    capture.secondCaptures = [
      { screen: 'room', identity: 'app-error-surface', second: 'passed' },
    ];
    writeFileSync(path, JSON.stringify(capture));
    const list = allowlist(root, {});
    const run = judge(['check', `--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(1);
    expect(run.out).toContain(
      'LOST FILE home: first capture without /assets/HeaderBreadcrumb-abcdefgh.js (net::ERR_ABORTED); fine on the second capture',
    );
    expect(run.out).toContain(
      'LOST FILE room: first capture without /assets/HeaderBreadcrumb-abcdefgh.js (net::ERR_ABORTED); lost on both captures: /assets/HeaderBreadcrumb-abcdefgh.js (net::ERR_ABORTED); lost only on the second capture: /assets/index-abcdefgh.css (HTTP 404)',
    );
    expect(run.out).toContain('TRANSIENT room: came up on a second capture');
    expect(run.out).toContain(`FAIL room: ${identity}`);
    expect(run.out).not.toContain('FAIL home');
  });

  it('passes when a listed finding is gone, and says it can be removed', () => {
    const root = scratch();
    const dir = gallery(root, [screen('home', audit())]);
    const list = allowlist(root, { home: ['overflow:document'] });
    const run = judge(['check', `--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(0);
    expect(run.out).toContain('RESOLVED home: overflow:document');
  });

  it('fails an audit that threw, is missing, or a screen that did not render', () => {
    const root = scratch();
    const dir = gallery(root, [
      screen('home', { error: 'axe exploded' }),
      screen('agents', undefined),
      screen('plugins', undefined, { ok: false, error: 'timeout' }),
    ]);
    const list = allowlist(root, {});
    const run = judge(['check', `--gallery=${dir}`, `--allowlist=${list}`]);
    expect(run.status).toBe(1);
    expect(run.out).toContain('FAIL home: audit-error — axe exploded');
    expect(run.out).toContain('FAIL agents: audit-missing');
    expect(run.out).toContain('FAIL plugins: capture-failed — timeout');
  });

  it('judges a requested subset and refuses names the capture lacks', () => {
    const root = scratch();
    const dir = gallery(
      root,
      [screen('home', audit()), screen('agents', audit('overflow:document'))],
      ['home', 'agents'],
    );
    const list = allowlist(root, {});
    expect(
      judge([`--gallery=${dir}`, `--allowlist=${list}`, '--screens=home'])
        .status,
    ).toBe(0);
    const unknown = judge([
      `--gallery=${dir}`,
      `--allowlist=${list}`,
      '--screens=registry',
    ]);
    expect(unknown.status).toBe(2);
    expect(unknown.out).toContain('registry');
  });

  it('is an input error, not a pass, without a capture or allowlist', () => {
    const root = scratch();
    expect(
      judge([
        `--gallery=${join(root, 'none')}`,
        `--allowlist=${join(root, 'x')}`,
      ]).status,
    ).toBe(2);
  });
});

describe('gallery-ui-findings report (the nightly)', () => {
  const run = (
    screens: unknown[],
    {
      previous,
      listed = {},
    }: { previous?: unknown[]; listed?: Record<string, string[]> } = {},
  ) => {
    const root = scratch();
    const summary = join(root, 'summary.md');
    writeFileSync(summary, '');
    const args = [
      'report',
      `--gallery=${gallery(root, screens)}`,
      `--allowlist=${allowlist(root, listed)}`,
      `--summary=${summary}`,
    ];
    if (previous)
      args.push(
        `--previous=${gallery(join(root, 'previous'), previous)}`,
        '--previous-label=nightly 7',
      );
    return { ...judge(args), summary: readFileSync(summary, 'utf8') };
  };

  it('leads with the count and the new problems, by screen, without failing', () => {
    const result = run(
      [
        screen('home', audit('overflow:document', 'hit-target:small:Send')),
        screen('agents', audit('hit-target:small:Send')),
        screen('tasks', audit('listed:one')),
      ],
      {
        previous: [
          screen('home', audit('overflow:document', 'axe:gone')),
          screen('agents', audit()),
          screen('tasks', audit('listed:one')),
        ],
        listed: { tasks: ['listed:one'] },
      },
    );
    expect(result.status, result.out).toBe(0);
    expect(result.summary.trim().split('\n')[0]).toBe(
      '## Gallery: 3 product problems on 2 screens (2 new since nightly 7, 1 gone)',
    );
    const [, fresh, all] = result.summary.split('\n### ');
    expect(fresh).toContain('New since nightly 7');
    expect(fresh).toContain(
      '- `hit-target:small:Send` on 2 screens: home, agents',
    );
    expect(fresh).not.toContain('overflow:document');
    expect(all).toContain('- `overflow:document` on 1 screen: home');
    expect(result.out).toContain(
      '::warning title=Gallery product problems::3 product problems on 2 screens (2 new since nightly 7, 1 gone). New: home: hit-target:small:Send; agents: hit-target:small:Send',
    );
  });

  it('says so when there is nothing to compare with, and when nothing is wrong', () => {
    const first = run([screen('home', audit('overflow:document'))]);
    expect(first.status, first.out).toBe(0);
    expect(first.summary).toContain('no earlier nightly to compare with');
    expect(first.summary).toContain('`overflow:document` on 1 screen: home');
    const clean = run([screen('home', audit())], { previous: [] });
    expect(clean.summary).toContain(
      '## Gallery: 0 product problems on 0 screens (0 new since nightly 7, 0 gone)',
    );
    expect(clean.out).not.toContain('::warning');
  });

  it('fails when a rendered screen was not checked, and names it', () => {
    for (const uiAudit of [
      undefined,
      { error: 'axe failed: frame detached' },
    ]) {
      const result = run([screen('home', audit()), screen('agents', uiAudit)]);
      expect(result.status, result.out).toBe(1);
      expect(result.summary).toContain('### NOT CHECKED: 1 screen');
      expect(result.out).toContain(
        '::error title=Gallery product checks did not run::',
      );
      expect(result.out).toMatch(/did not run on 1 screen: agents/);
    }
  });

  it('leaves a screen that did not render to the capture, and out of what is gone', () => {
    const failed = screen('home', null, { ok: false, error: 'timeout' });
    const result = run([failed, screen('agents', audit())], {
      previous: [screen('home', audit('overflow:document'))],
    });
    expect(result.status, result.out).toBe(0);
    expect(result.summary).toContain('0 new since nightly 7, 0 gone');
    expect(result.summary).toContain(
      'Not checked because they failed to render: home',
    );
  });

  it('is an input error, not a clean report, without a capture', () => {
    const root = scratch();
    const { status, out } = judge([
      'report',
      `--gallery=${root}`,
      `--allowlist=${allowlist(root, {})}`,
    ]);
    expect(status, out).toBe(2);
  });
});

describe('gallery-ui-findings seed and prune', () => {
  it('seeds once from a full clean capture, then refuses', () => {
    const root = scratch();
    const dir = gallery(root, [
      screen('home', audit('overflow:document', 'axe:label:input')),
      screen('agents', audit()),
    ]);
    const path = join(root, 'seeded.json');
    expect(
      judge(['seed', `--gallery=${dir}`, `--allowlist=${path}`]).status,
    ).toBe(0);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      schemaVersion: 1,
      screens: { home: ['axe:label:input', 'overflow:document'] },
    });
    expect(
      judge(['seed', `--gallery=${dir}`, `--allowlist=${path}`]).status,
    ).toBe(2);
  });

  it('prunes only resolved entries and refuses a partial capture', () => {
    const root = scratch();
    const dir = gallery(root, [screen('home', audit('overflow:document'))]);
    const list = allowlist(root, {
      home: ['overflow:document', 'hit-target:small:Old'],
      removed: ['overflow:document'],
    });
    expect(
      judge(['prune', `--gallery=${dir}`, `--allowlist=${list}`]).status,
    ).toBe(0);
    expect(JSON.parse(readFileSync(list, 'utf8')).screens).toEqual({
      home: ['overflow:document'],
    });
    const partial = gallery(scratch(), [screen('home', audit())], ['home']);
    expect(
      judge(['prune', `--gallery=${partial}`, `--allowlist=${list}`]).status,
    ).toBe(2);
  });
});

describe('gallery-ui-findings growth', () => {
  function repo() {
    const root = scratch();
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@example.invalid',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@example.invalid',
        },
      }).trim();
    git('init', '-q');
    mkdirSync(join(root, 'tests'));
    return { root, git };
  }
  const write = (root: string, screens: Record<string, string[]>) =>
    writeFileSync(
      join(root, 'tests/gallery-ui-findings.allowlist.json'),
      JSON.stringify({ schemaVersion: 1, screens }),
    );
  // The screen map in the shape tests/gallery-screen-sources.json has.
  const screenMap = (root: string, names: string[]) =>
    writeFileSync(
      join(root, 'tests/gallery-screen-sources.json'),
      JSON.stringify({
        schemaVersion: 1,
        shell: [],
        screens: Object.fromEntries(names.map((name) => [name, []])),
      }),
    );

  /** A base commit; the working tree is then the head. */
  function based(screens: Record<string, string[]>, names: string[]) {
    const { root, git } = repo();
    write(root, screens);
    screenMap(root, names);
    git('add', '.');
    git('commit', '-qm', 'base');
    return { root, git, base: git('rev-parse', 'HEAD') };
  }
  const growth = (root: string, base: string) =>
    judge(['growth', `--base=${base}`], root);

  it('establishes the first ceiling when the base has no allowlist', () => {
    const { root, git } = repo();
    writeFileSync(join(root, 'README'), 'x');
    git('add', '.');
    git('commit', '-qm', 'empty base');
    write(root, { home: ['overflow:document'] });
    const run = growth(root, git('rev-parse', 'HEAD'));
    expect(run.status).toBe(0);
    expect(run.out).toContain('establishes the ceiling');
  });

  it('passes a removal and fails an addition on a screen the base had', () => {
    const { root, base } = based(
      { home: ['overflow:document', 'axe:label:input'] },
      ['home', 'agents'],
    );
    write(root, { home: ['overflow:document'] });
    expect(growth(root, base).status).toBe(0);

    write(root, { home: ['overflow:document', 'axe:label:input', 'axe:x:y'] });
    const grown = growth(root, base);
    expect(grown.status).toBe(1);
    expect(grown.out).toContain('GROWTH home: axe:x:y');
  });

  it('fails findings listed for a screen the base had with none listed', () => {
    const { root, base } = based({ home: ['overflow:document'] }, [
      'home',
      'agents',
    ]);
    write(root, { home: ['overflow:document'], agents: ['overflow:document'] });
    const grown = growth(root, base);
    expect(grown.status).toBe(1);
    expect(grown.out).toContain('GROWTH agents: overflow:document');
  });

  it('accepts a screen new to the head map arriving with its findings listed', () => {
    const { root, base } = based({ home: ['overflow:document'] }, ['home']);
    screenMap(root, ['home', 'inventory-drilldown']);
    write(root, {
      home: ['overflow:document'],
      'inventory-drilldown': ['axe:label:input', 'overflow:document'],
    });
    const run = growth(root, base);
    expect(run.status).toBe(0);
    expect(run.out).toContain('NEW SCREEN inventory-drilldown: 2 finding(s)');
  });

  it('fails a rename: a removal and an addition may not share a change', () => {
    const { root, base } = based({ home: ['overflow:document'] }, [
      'home',
      'settings',
    ]);
    screenMap(root, ['home-renamed', 'settings']);
    write(root, {
      'home-renamed': ['overflow:document', 'axe:a:b', 'axe:c:d'],
    });
    const run = growth(root, base);
    expect(run.status).toBe(1);
    expect(run.out).toContain('REMOVED SCREEN home:');
    expect(run.out).toContain('GROWTH home-renamed: axe:a:b');
  });

  it('fails a listed screen the head map does not name', () => {
    const { root, base } = based({ home: ['overflow:document'] }, ['home']);
    write(root, { home: ['overflow:document'], 'home-2': ['axe:x:y'] });
    const run = growth(root, base);
    expect(run.status).toBe(1);
    expect(run.out).toContain('UNKNOWN SCREEN home-2');
  });

  it('passes removing a screen together with its entries', () => {
    const { root, base } = based(
      { home: ['overflow:document'], settings: ['axe:x:y'] },
      ['home', 'settings'],
    );
    screenMap(root, ['home']);
    write(root, { home: ['overflow:document'] });
    expect(growth(root, base).status).toBe(0);
  });

  const OLD =
    'axe:label-content-name-mismatch:button.choice-trigger[Engine & model: Claude Code Claude Code]';
  const NEW =
    'axe:label-content-name-mismatch:button.choice-trigger[Engine & model: Claude Code]';

  it('accepts an intended name change on an existing screen as a REKEY', () => {
    const { root, base } = based({ chat: [OLD, 'overflow:document'] }, [
      'chat',
    ]);
    write(root, { chat: [NEW, 'overflow:document'] });
    const run = growth(root, base);
    expect(run.status).toBe(0);
    expect(run.out).toContain(`REKEY chat: ${OLD} → ${NEW}`);
    expect(run.out).not.toContain('GROWTH');
  });

  it('still fails a new finding with a different rule or anchor', () => {
    const { root, base } = based({ chat: [OLD] }, ['chat']);
    write(root, { chat: ['axe:label:input.attachment-input[type=file]'] });
    const run = growth(root, base);
    expect(run.status).toBe(1);
    expect(run.out).toContain(
      'GROWTH chat: axe:label:input.attachment-input[type=file]',
    );
  });

  it('still fails a name-shaped finding when that shape grows in number', () => {
    const { root, base } = based({ chat: [OLD] }, ['chat']);
    write(root, { chat: [OLD, NEW] });
    const run = growth(root, base);
    expect(run.status).toBe(1);
    expect(run.out).toContain(`GROWTH chat: ${NEW}`);
    expect(run.out).not.toContain('REKEY');
  });

  it('pairs one removed key with only one renamed key', () => {
    const OTHER =
      'axe:label-content-name-mismatch:button.choice-trigger[Agent: demo]';
    const { root, base } = based({ chat: [OLD] }, ['chat']);
    write(root, { chat: [NEW, OTHER] });
    const run = growth(root, base);
    expect(run.status).toBe(1);
    expect(run.out.match(/^GROWTH /gm)?.length).toBe(1);
    expect(run.out.match(/^REKEY /gm)?.length).toBe(1);
  });

  it('refuses a base allowlist that lists a key twice', () => {
    const { root, base } = based({ chat: [OLD, OLD] }, ['chat']);
    write(root, { chat: [NEW] });
    const run = growth(root, base);
    expect(run.status).toBe(2);
    expect(run.out).toContain('more than once');
  });

  it('does not treat an attribute-shaped anchor end as a name', () => {
    const { root, base } = based({ chat: ['axe:link-name:a[href=/old]'] }, [
      'chat',
    ]);
    write(root, { chat: ['axe:link-name:a[href=/new]'] });
    const run = growth(root, base);
    expect(run.status).toBe(1);
    expect(run.out).toContain('GROWTH chat: axe:link-name:a[href=/new]');
  });

  it('is an input error for an unknown base, or a base allowlist without a map', () => {
    const { root } = based({}, []);
    expect(judge(['growth', '--base=no-such-ref'], root).status).toBe(2);
    const bare = repo();
    write(bare.root, { home: ['overflow:document'] });
    bare.git('add', '.');
    bare.git('commit', '-qm', 'base');
    screenMap(bare.root, ['home']);
    expect(growth(bare.root, bare.git('rev-parse', 'HEAD')).status).toBe(2);
  });
});

describe('gallery-ui-findings adopt', () => {
  it('lists the findings of a screen the allowlist does not name, and refuses one it does', () => {
    const root = scratch();
    const dir = gallery(root, [
      screen('home', audit('overflow:document')),
      screen('new-screen', audit('axe:label:input')),
    ]);
    const list = allowlist(root, { home: ['overflow:document'] });
    expect(
      judge([
        'adopt',
        '--screens=new-screen',
        `--gallery=${dir}`,
        `--allowlist=${list}`,
      ]).status,
    ).toBe(0);
    expect(JSON.parse(readFileSync(list, 'utf8')).screens).toEqual({
      home: ['overflow:document'],
      'new-screen': ['axe:label:input'],
    });
    expect(
      judge([
        'adopt',
        '--screens=home',
        `--gallery=${dir}`,
        `--allowlist=${list}`,
      ]).status,
    ).toBe(2);
  });
});
