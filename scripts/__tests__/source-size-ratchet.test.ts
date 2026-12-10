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
  const original = JSON.stringify(baseline);
  write(baselinePath, original);
  commit('Seed source size baseline');
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  return {
    commit,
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
    expect(result.stderr).toContain(`${uiPath} (1002 lines > 1001 line limit)`);
    expect(result.stderr).toContain(`${paneKey} (702 lines > 701 line limit)`);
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
    expect(result.stderr).toContain(`${uiPath} (1001 lines > 1000 line limit)`);
    expect(result.stderr).toContain(
      `${methodKey} (701 lines > 700 line limit)`,
    );
    expect(result.stderr).not.toContain(paneKey);
  });

  it('rejects committed baseline growth against the branch base', () => {
    const f = fixture({ files: { [uiPath]: 1001 }, functions: {} });
    f.write(uiPath, pane(701, 1002));
    f.write(
      baselinePath,
      JSON.stringify({
        files: { [uiPath]: 1002 },
        functions: { [paneKey]: 701 },
      }),
    );
    f.commit('Raise file ceiling and add function ceiling');

    const result = f.run();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      `Baseline ${uiPath} (1002 lines > 1001 line limit)`,
    );
    expect(result.stderr).toContain(
      `Baseline ${paneKey} (701 lines > 700 line limit)`,
    );
  });

  it('keeps a route callback ceiling when an earlier route is added', () => {
    const key = `${serverPath} > get("/existing") callback 2`;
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
      files: { [uiPath]: 1003 },
      functions: { [paneKey]: 703 },
    });

    f.write(uiPath, pane(704, 1004));
    const restored = f.run();
    expect(restored.status, restored.stderr).toBe(1);
    expect(restored.stderr).toContain(
      `${uiPath} (1004 lines > 1003 line limit)`,
    );
    expect(restored.stderr).toContain(
      `${paneKey} (704 lines > 703 line limit)`,
    );
  });
});
