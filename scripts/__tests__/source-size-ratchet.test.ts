import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../lib/bounded-capture.mjs';

const makeTempDir = trackTempDirs();
const script = resolve('scripts/source-size-ratchet.mjs');
const baselinePath = 'scripts/source-size-baseline.json';
const uiPath = 'src-ui/src/Pane.tsx';
const serverPath = 'src-server/service.ts';
const stylesheetPath = 'src-ui/src/pane.css';
const paneKey = `${uiPath} > Pane`;
const methodKey = `${serverPath} > Service > run`;

function pane(functionLines: number, fileLines: number) {
  return (
    '// header\r\n'.repeat(fileLines - functionLines) +
    'export function Pane() {\r\n' +
    '  void 0;\r\n'.repeat(functionLines - 3) +
    '  return <section />;\r\n}\r\n'
  );
}

function service(functionLines: number) {
  return (
    'export class Service {\n  run = async () => {\n' +
    '    void 0;\n'.repeat(functionLines - 2) +
    '  };\n}\n'
  );
}

function fixture(baseline: {
  enforced?: boolean;
  files: Record<string, number>;
  functions: Record<string, number>;
}) {
  const cwd = makeTempDir('station-source-size-ratchet-');
  const git = (args: string[]) =>
    execFileSyncBounded('git', args, { cwd, windowsHide: true });
  git(['init', '-q']);

  function commit(message: string) {
    git(['add', '-A']);
    git([
      '-c',
      'user.name=Ratchet Test',
      '-c',
      'user.email=ratchet@example.invalid',
      'commit',
      '--no-gpg-sign',
      '-qm',
      message,
    ]);
  }

  function write(path: string, text: string) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  const original = JSON.stringify({ enforced: true, ...baseline });
  write(baselinePath, original);
  commit('Seed source size baseline');
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return {
    commit,
    git,
    original,
    write,
    readBaseline: () => readFileSync(join(cwd, baselinePath), 'utf8'),
    run: (...args: string[]) => {
      git(['add', '-A']);
      return spawnSyncBounded(process.execPath, [script, ...args], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      });
    },
  };
}

describe('source size ratchet', () => {
  it('rejects growth in a recorded file and function even on update', () => {
    const f = fixture({
      files: { [uiPath]: 1001 },
      functions: { [paneKey]: 701 },
    });
    f.write(uiPath, pane(702, 1002));

    const result = f.run('--update');
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      `${uiPath} — recorded limit 1001 lines, current 1002 lines, cut 1 line`,
    );
    expect(result.stderr).toContain(
      `${paneKey} — recorded limit 701 lines, current 702 lines, cut 1 line`,
    );
    expect(result.stderr).toContain('--update only lowers or transfers');
    expect(result.stderr).toContain('testing.md#source-size-ratchet');
    expect(f.readBaseline()).toBe(f.original);
  });

  it('rejects new files and functions only above their defaults', () => {
    const f = fixture({ files: {}, functions: {} });
    f.write(uiPath, pane(700, 1000));
    f.write(serverPath, service(700));
    const accepted = f.run();
    expect(accepted.status, accepted.stderr).toBe(0);

    f.write(uiPath, pane(700, 1001));
    f.write(serverPath, service(701));
    const result = f.run();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      `${uiPath} — default limit 1000 lines, current 1001 lines`,
    );
    expect(result.stderr).toContain(
      `${methodKey} — default limit 700 lines, current 701 lines`,
    );
    expect(result.stderr).not.toContain(paneKey);
  });

  it('counts only the sources a branch changes, never one already over its ceiling (#6136)', () => {
    // On the base, the Pane file and function are already above their
    // recorded ceilings.
    const f = fixture({
      files: { [uiPath]: 1001 },
      functions: { [paneKey]: 701 },
    });
    f.write(uiPath, pane(705, 1010));
    f.commit('Base with an old overage');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

    // A branch that leaves the Pane alone passes.
    f.write(serverPath, service(10));
    const untouched = f.run();
    expect(untouched.status, untouched.stderr).toBe(0);
    expect(untouched.stderr).not.toContain(uiPath);

    // Once the branch edits the Pane, its overages count.
    f.write(uiPath, pane(705, 1011));
    const edited = f.run();
    expect(edited.status, edited.stderr).toBe(1);
    expect(edited.stderr).toContain(
      `${uiPath} — recorded limit 1001 lines, current 1011 lines, cut 10 lines`,
    );
    expect(edited.stderr).toContain(
      `${paneKey} — recorded limit 701 lines, current 705 lines, cut 4 lines`,
    );
  });

  it('rejects committed baseline growth against the branch base', () => {
    const f = fixture({ files: { [uiPath]: 1001 }, functions: {} });
    f.write(uiPath, pane(701, 1002));
    f.write(
      baselinePath,
      JSON.stringify({
        enforced: true,
        files: { [uiPath]: 1002 },
        functions: { [paneKey]: 701 },
      }),
    );
    f.commit('Raise file ceiling and add function ceiling');

    const result = f.run();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      `Baseline ${uiPath} — recorded limit 1001 lines, proposed ceiling 1002 lines`,
    );
    expect(result.stderr).toContain(
      `Baseline ${paneKey} — default limit 700 lines, proposed ceiling 701 lines`,
    );
    expect(result.stderr).toContain(
      `lower the ceiling in ${baselinePath} to 1001 or less`,
    );
    expect(result.stderr).toContain(`remove the ceiling from ${baselinePath}`);
    expect(result.stderr).not.toContain('cut ');
  });

  it('keeps an enforced base binding in check and update mode', () => {
    const f = fixture({ files: {}, functions: { [paneKey]: 703 } });
    const disabled = JSON.stringify({
      enforced: false,
      files: {},
      functions: { [paneKey]: 704 },
    });
    f.write(uiPath, pane(704, 704));
    f.write(baselinePath, disabled);
    f.commit('Propose disabling enforcement and raising a ceiling');

    for (const args of [[], ['--update']]) {
      const result = f.run(...args);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('ENFORCED | 2 OVERAGES');
      expect(result.stderr).toContain('Baseline enforced');
      expect(result.stderr).toContain(
        `Baseline ${paneKey} — recorded limit 703 lines, proposed ceiling 704 lines`,
      );
      expect(f.readBaseline()).toBe(disabled);
    }
  });

  it('requires a branch that predates enforcement to integrate the enforced baseline', () => {
    const f = fixture({ enforced: false, files: {}, functions: {} });
    const fork = f.git(['rev-parse', 'HEAD']).toString().trim();
    f.write(
      baselinePath,
      JSON.stringify({ enforced: true, files: {}, functions: {} }),
    );
    f.commit('Enable enforcement on main');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    f.git(['checkout', '--detach', fork]);

    const stale = f.run();
    expect(stale.status, stale.stderr).toBe(1);
    expect(stale.stderr).toContain('Merge origin/main');
    f.git(['merge', '--ff-only', 'origin/main']);
    const integrated = f.run();
    expect(integrated.status, integrated.stderr).toBe(0);
  });

  it('reports advisory growth without blocking or writing until update, then allows enforcement from a refreshed advisory base', () => {
    const f = fixture({
      enforced: false,
      files: { [uiPath]: 1001 },
      functions: {},
    });
    f.write(uiPath, pane(703, 1003));

    const check = f.run();
    expect(check.status, check.stderr).toBe(0);
    expect(check.stdout).toContain('ADVISORY | 2 OVERAGES');
    expect(check.stdout).toContain(
      `${uiPath} — recorded limit 1001 lines, current 1003 lines, cut 2 lines`,
    );
    expect(check.stdout).toContain(
      '--update records current sizes as ceilings, including increases',
    );
    expect(f.readBaseline()).toBe(f.original);

    const update = f.run('--update');
    expect(update.status, update.stderr).toBe(0);
    const refreshed = JSON.parse(f.readBaseline());
    expect(refreshed).toEqual({
      enforced: false,
      files: { [uiPath]: 1003 },
      functions: { [paneKey]: 703 },
    });
    f.write(baselinePath, JSON.stringify({ ...refreshed, enforced: true }));
    f.commit('Enable enforcement from the refreshed snapshot');
    const enforced = f.run();
    expect(enforced.status, enforced.stderr).toBe(0);
    expect(enforced.stdout).toContain('(enforced): 0 overages');
    f.write(uiPath, pane(704, 1004));
    expect(f.run().status).toBe(1);
  });

  it('announces a missing merge base and still enforces recorded ceilings', () => {
    const f = fixture({ files: { [uiPath]: 1001 }, functions: {} });
    f.git(['update-ref', '-d', 'refs/remotes/origin/main']);
    f.write(uiPath, pane(700, 1002));
    const result = f.run();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toContain(
      'skipped the baseline comparison because the merge base with origin/main is unavailable',
    );
    expect(result.stderr).toContain(uiPath);
  });

  it('asks for history when enforced main has no reachable common ancestor', () => {
    const f = fixture({ files: {}, functions: {} });
    f.git(['checkout', '--orphan', 'unrelated']);
    f.commit('Start unrelated history');
    const result = f.run();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain('Fetch enough history');
    expect(result.stderr).not.toContain('Merge origin/main');
  });

  it('keeps a route callback ceiling when an earlier route is added', () => {
    const key = `${serverPath} > app.get("/existing") callback 2`;
    const f = fixture({ files: {}, functions: { [key]: 701 } });
    const body = '  void 0;\n'.repeat(699);
    const existingRoute = `app.get('/existing', () => {\n${body}});\n`;
    f.write(serverPath, existingRoute);
    const before = f.run();
    expect(before.status, before.stderr).toBe(0);

    f.write(serverPath, `app.get('/new', () => true);\n${existingRoute}`);
    const after = f.run();
    expect(after.status, after.stderr).toBe(0);
  });

  it('keeps the useSendMessage ceiling after inserting an earlier useCallback at net-zero file length', () => {
    const path = 'src-ui/src/useActiveChatSessionMessaging.ts';
    const f = fixture({ enforced: false, files: {}, functions: {} });
    const callback = `  const sendMessage = useCallback(() => {\n${'    void 0;\n'.repeat(1973)}  }, []);\n`;
    const messaging = (earlier: string) =>
      `import { useCallback } from 'react';\nfunction useSendMessage() {\n${earlier}\n${callback}  return sendMessage;\n}\n`;
    f.write(path, messaging(''));
    const original = f.run('--update');
    expect(original.status, original.stderr).toBe(0);
    const snapshot = JSON.parse(f.readBaseline());
    expect(snapshot.files[path]).toBe(1980);
    expect(Object.values(snapshot.functions)).toContain(1975);
    f.write(baselinePath, JSON.stringify({ ...snapshot, enforced: true }));
    f.write(
      path,
      messaging('  const noop = useCallback(() => undefined, []);'),
    );
    const inserted = f.run();
    expect(inserted.status, inserted.stderr).toBe(0);
  });

  it('carries file and function ceilings through a git rename and records the new path', () => {
    const f = fixture({
      files: { [uiPath]: 1003 },
      functions: { [paneKey]: 703 },
    });
    const renamed = 'src-ui/src/RenamedPane.tsx';
    f.write(uiPath, pane(703, 1003));
    f.commit('Track the original source');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    f.git(['mv', uiPath, renamed]);
    f.write(renamed, pane(703, 1004));
    const growth = f.run('--update');
    expect(growth.status, growth.stderr).toBe(1);
    expect(growth.stderr).toContain(
      `${renamed} — recorded limit 1003 lines, current 1004 lines`,
    );
    f.write(renamed, pane(702, 1002));

    const update = f.run('--update');
    expect(update.status, update.stderr).toBe(0);
    expect(JSON.parse(f.readBaseline())).toEqual({
      enforced: true,
      files: { [renamed]: 1002 },
      functions: { [`${renamed} > Pane`]: 702 },
    });
    f.commit('Rename the source and record its lower ceilings');
    const committed = f.run();
    expect(committed.status, committed.stderr).toBe(0);
  });

  it('carries an extracted function ceiling and rejects copying or raising it', () => {
    const f = fixture({
      files: { [uiPath]: 1003 },
      functions: { [paneKey]: 703 },
    });
    const extracted = 'src-ui/src/ExtractedPane.tsx';
    const extractedKey = `${extracted} > Pane`;
    f.write(uiPath, pane(703, 1003));
    f.commit('Track the original source');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    f.write(extracted, pane(703, 703));
    const copied = f.run();
    expect(copied.status, copied.stderr).toBe(1);
    expect(copied.stderr).toContain(
      `${extractedKey} — default limit 700 lines`,
    );

    f.write(uiPath, 'export { Pane } from "./ExtractedPane";\n');
    f.write(extracted, pane(704, 704));
    const grown = f.run();
    expect(grown.status, grown.stderr).toBe(1);
    expect(grown.stderr).toContain(
      `${extractedKey} — recorded limit 703 lines, current 704 lines`,
    );
    f.write(extracted, pane(702, 702));
    const updated = f.run('--update');
    expect(updated.status, updated.stderr).toBe(0);
    expect(JSON.parse(f.readBaseline())).toEqual({
      enforced: true,
      files: {},
      functions: { [extractedKey]: 702 },
    });
    f.commit('Record the extracted function');
    const committed = f.run();
    expect(committed.status, committed.stderr).toBe(0);
    f.write(
      baselinePath,
      JSON.stringify({
        enforced: true,
        files: {},
        functions: { [extractedKey]: 704 },
      }),
    );
    const raised = f.run();
    expect(raised.status, raised.stderr).toBe(1);
    expect(raised.stderr).toContain(
      `Baseline ${extractedKey} — recorded limit 703 lines, proposed ceiling 704 lines`,
    );
  });

  it('gives a new file the moved function ceiling despite a small unrelated namesake', () => {
    const extracted = 'src-ui/src/ExtractedPane.tsx';
    const f = fixture({
      files: { [uiPath]: 1200 },
      functions: { [paneKey]: 1100, [methodKey]: 701 },
    });
    // Retain unrelated source in the old file so Git sees an addition.
    const retained = '// retained\r\n'.repeat(100);
    f.write(uiPath, retained + pane(1100, 1100));
    f.write(serverPath, `${service(701)}function Pane() {}\n`);
    f.commit('Track original source and unrelated namesake');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    f.write(uiPath, retained);
    f.write(extracted, pane(1099, 1101));
    const grown = f.run('--update');
    expect(grown.status, grown.stderr).toBe(1);
    expect(grown.stderr).toContain(
      `${extracted} — recorded limit 1100 lines, current 1101 lines`,
    );
    expect(f.readBaseline()).toBe(f.original);

    f.write(extracted, pane(1099, 1100));
    f.write(uiPath, retained.repeat(12));
    for (const args of [[], ['--update']]) {
      const refill = f.run(...args);
      expect(refill.status, refill.stderr).toBe(1);
      expect(refill.stderr).toContain(
        `${uiPath} — default limit 1000 lines, current 1200 lines`,
      );
      expect(f.readBaseline()).toBe(f.original);
    }
    f.write(uiPath, retained);
    const updated = f.run('--update');
    expect(updated.status, updated.stderr).toBe(0);
    expect(JSON.parse(f.readBaseline())).toEqual({
      enforced: true,
      files: { [extracted]: 1100 },
      functions: { [`${extracted} > Pane`]: 1099, [methodKey]: 701 },
    });
    f.commit('Record ceilings at the new path');
    const committed = f.run();
    expect(committed.status, committed.stderr).toBe(0);

    const raised = JSON.parse(f.readBaseline());
    raised.files[extracted]++;
    f.write(baselinePath, JSON.stringify(raised));
    const rejected = f.run();
    expect(rejected.status, rejected.stderr).toBe(1);
    expect(rejected.stderr).toContain(
      `Baseline ${extracted} — recorded limit 1100 lines, proposed ceiling 1101 lines`,
    );
  });

  it('deducts a transfer from a large source and checks the proposed split', () => {
    const extracted = 'src-ui/src/ExtractedPane.tsx';
    const f = fixture({
      files: { [uiPath]: 2500 },
      functions: { [paneKey]: 1100 },
    });
    f.write(uiPath, pane(1100, 2500));
    f.commit('Track source before extracting Pane');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    f.write(extracted, pane(1100, 1100));
    f.write(uiPath, '// retained\n'.repeat(1401));
    const growth = f.run();
    expect(growth.status, growth.stderr).toBe(1);
    expect(growth.stderr).toContain(
      `${uiPath} — recorded limit 1400 lines, current 1401 lines`,
    );
    f.write(uiPath, '// retained\n'.repeat(1400));
    const update = f.run('--update');
    expect(update.status, update.stderr).toBe(0);
    const snapshot = JSON.parse(f.readBaseline());
    const valid = f.run();
    expect(valid.status, valid.stderr).toBe(0);
    snapshot.files[uiPath]++;
    f.write(baselinePath, JSON.stringify(snapshot));
    const raised = f.run();
    expect(raised.status, raised.stderr).toBe(1);
    expect(raised.stderr).toContain(
      `Baseline ${uiPath} — recorded limit 1400 lines, proposed ceiling 1401 lines`,
    );
    delete snapshot.functions[`${extracted} > Pane`];
    snapshot.files[uiPath]--;
    f.write(baselinePath, JSON.stringify(snapshot));
    const missing = f.run();
    expect(missing.status, missing.stderr).toBe(1);
    expect(missing.stderr).toContain(
      `Baseline ${extracted} — default limit 1000 lines, proposed ceiling 1100 lines`,
    );
  });

  it('keeps the file default for a pre-existing destination', () => {
    const extracted = 'src-ui/src/ExtractedPane.tsx';
    const f = fixture({
      files: { [uiPath]: 1100 },
      functions: { [paneKey]: 1100 },
    });
    f.write(uiPath, pane(1100, 1100));
    f.write(extracted, '// existing file\n');
    f.commit('Track both files');
    f.git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    f.write(uiPath, 'export { Pane } from "./ExtractedPane";\n');
    f.write(extracted, pane(1100, 1100));

    const result = f.run('--update');
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      `${extracted} — default limit 1000 lines, current 1100 lines`,
    );
  });

  it('accepts shrinkage and leaves the baseline alone in check mode', () => {
    const f = fixture({
      files: { [uiPath]: 1004 },
      functions: { [paneKey]: 704 },
    });
    f.write(uiPath, pane(703, 1001));
    const ignored = pane(800, 1100);
    for (const path of [
      'src-ui/src/__tests__/Pane.tsx',
      'src-server/fixtures/pane.tsx',
      'src-server/__fixtures__/pane.tsx',
      'src-server/generated/pane.tsx',
      'src-ui/src/pane.generated.tsx',
      'src-ui/outside-root.tsx',
    ])
      f.write(path, ignored);
    f.write(
      'src-server/generated-client.tsx',
      `// Generated by fixture\n${ignored}`,
    );

    const result = f.run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Scanned 1 files');
    expect(f.readBaseline()).toBe(f.original);
  });

  it('records smaller ceilings and drops entries that fit the defaults', () => {
    const f = fixture({
      files: { [uiPath]: 1004, [stylesheetPath]: 1001 },
      functions: { [paneKey]: 704, [methodKey]: 701 },
    });
    f.write(uiPath, pane(703, 1003));
    f.write(stylesheetPath, '.pane {}\n'.repeat(1000));
    f.write(serverPath, service(700));
    const updated = f.run('--update');
    expect(updated.status, updated.stderr).toBe(0);
    expect(JSON.parse(f.readBaseline())).toEqual({
      enforced: true,
      files: { [uiPath]: 1003 },
      functions: { [paneKey]: 703 },
    });

    f.write(uiPath, pane(704, 1004));
    const restored = f.run();
    expect(restored.status, restored.stderr).toBe(1);
    expect(restored.stderr).toContain(
      `${uiPath} — recorded limit 1003 lines, current 1004 lines`,
    );
    expect(restored.stderr).toContain(
      `${paneKey} — recorded limit 703 lines, current 704 lines`,
    );
  });
});
