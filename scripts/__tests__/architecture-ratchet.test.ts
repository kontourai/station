import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  execFileSyncBounded,
  spawnSyncBounded,
} from '../lib/bounded-capture.mjs';

const makeTempDir = trackTempDirs();
const script = resolve('scripts/architecture-ratchet.mjs');
const baselinePath = 'scripts/architecture-baseline.json';

function fixture() {
  const cwd = makeTempDir('station-architecture-ratchet-');
  function write(path: string, value: string) {
    const target = join(cwd, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, value);
  }
  function git(args: string[]) {
    execFileSyncBounded('git', args, { cwd });
  }
  function run(...args: string[]) {
    return runWithEnv(args);
  }
  function runWithEnv(args: string[], env?: NodeJS.ProcessEnv) {
    git(['add', '-A']);
    return spawnSyncBounded(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      env: env ? { ...process.env, ...env } : undefined,
    });
  }
  git(['init', '-q']);
  const code = 'src-ui/src/app.tsx';
  const css = 'src-ui/src/app.css';
  const map = 'docs/architecture/modules/services.md';
  const owned = 'src-server/services/session';
  const orphan = 'src-server/services/legacy';
  write(
    'docs/architecture/module-map.md',
    '# Map\n\n- [Services](modules/services.md)\n',
  );
  write(map, `# Services\n\n## Sessions\n\n\`${owned}/service.ts\`\n`);
  write(`${owned}/service.ts`, 'export {};');
  write(`${orphan}/service.ts`, 'export {};');
  write('packages/shared/src/text.ts', 'export const truncate = (s) => s;');
  write(
    code,
    'const truncate = (s) => s; const view = <div dangerouslySetInnerHTML={{ __html: text }} />;',
  );
  write(
    css,
    '/* url(https://comment.example/img) */\nbody { background: url(//cdn.example/image.png); }',
  );
  write('src-ui/public/icon.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const baseline = {
    coreHelpers: { [`truncation ${code}`]: 1 },
    htmlSinks: { [code]: 1 },
    externalAssetUrls: { [`${css} //cdn.example/image.png`]: 1 },
    unownedServices: { [orphan]: 1 },
  };
  const original = JSON.stringify(baseline);
  write(baselinePath, original);
  const readBaseline = () => readFileSync(join(cwd, baselinePath), 'utf8');
  return {
    write,
    run,
    runWithEnv,
    readBaseline,
    original,
    code,
    css,
    map,
    owned,
    orphan,
  };
}

describe('architecture ratchet', () => {
  it('refuses a subsystem map missing from the canonical index', () => {
    const f = fixture();
    const unlinked = 'docs/architecture/modules/unlinked.md';
    f.write(unlinked, '# Unlinked\n\n## Unlisted boundary\n');
    const result = f.run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Unlinked module map files: ${unlinked}`);
  });

  it('reports added helpers, sinks, remote assets and unmapped services without changing the ceiling', () => {
    const f = fixture();
    const before = f.run();
    expect(before.status, before.stderr).toBe(0);
    f.write(
      f.code,
      'function truncate(s) { return s; } const estimateTokens = (s) => s.length / 4; node["innerHTML"] = markup; node.innerHTML = markup;',
    );
    f.write(f.css, '@import "https://unexpected.example/style.css";');
    f.write('src-server/services/session-new/service.ts', 'export {};');
    const result = f.run('--update');
    expect(result.status).toBe(1);
    for (const category of [
      'coreHelpers',
      'htmlSinks',
      'externalAssetUrls',
      'unownedServices',
    ])
      expect(result.stderr).toContain(`${category}:`);
    expect(result.stderr).toContain('src-server/services/session-new');
    expect(f.readBaseline()).toBe(f.original);
  });

  it('counts no URL inside an inline data URI, and still counts a real one beside it', () => {
    const f = fixture();
    f.write(
      f.css,
      [
        'body { background: url(//cdn.example/image.png); }',
        'select { background-image: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E"); }',
        'a { background: url( data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/> ); }',
      ].join(String.fromCharCode(10)),
    );
    const inline = f.run();
    expect(inline.status, inline.stderr).toBe(0);
    f.write(
      f.css,
      [
        'body { background: url(//cdn.example/image.png); }',
        'select { background-image: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E"); }',
        'b { background: url("https://cdn.example/new.png"); }',
      ].join(String.fromCharCode(10)),
    );
    const external = f.run();
    expect(external.status).toBe(1);
    expect(external.stderr).toContain('https://cdn.example/new.png');
    expect(external.stderr).not.toContain('www.w3.org');
  });

  it('records reductions and rejects a subsequent reintroduction', () => {
    const f = fixture();
    f.write(f.code, '// dangerouslySetInnerHTML\nnode.textContent = text;');
    f.write(f.css, 'body { background: url(/local/image.png); }');
    f.write(
      f.map,
      '# Services\n\n## Sessions\n\n`' +
        f.owned +
        '/service.ts`\n`' +
        f.orphan +
        '/service.ts`\n',
    );
    const lowered = f.run('--update');
    expect(lowered.status, lowered.stderr).toBe(0);
    expect(JSON.parse(f.readBaseline())).toEqual({
      coreHelpers: {},
      htmlSinks: {},
      externalAssetUrls: {},
      unownedServices: {},
    });
    f.write(f.code, 'node.innerHTML = text;');
    const restored = f.run();
    expect(restored.status).toBe(1);
    expect(restored.stderr).toContain(`htmlSinks: ${f.code} (1 > 0)`);
  });

  it('catches server helpers, escaped UI sinks, and JSX external asset URLs without spawning git grep', () => {
    const f = fixture();
    const trace = join(makeTempDir('station-arch-trace-'), 'git.trace');
    f.write(
      'src-server/helper.ts',
      '// https://example.invalid/comment\nexport const sha256Hex = (v: string) => v;\n',
    );
    f.write(
      'src-ui/src/escaped.ts',
      "export function set(el: HTMLElement, x: string) { el['\\x69nnerHTML'] = x; }\n",
    );
    f.write(
      'src-ui/src/banner.tsx',
      'export const Banner = () => <img src="https://cdn.example/banner.png" />;\n',
    );
    f.write(
      'src-ui/src/commented.tsx',
      'export const Logo = () => <img src/* why */="https://cdn.example/logo.png" />;\n',
    );
    f.write(
      'src-ui/src/identity.ts',
      'export const o = { "dangerouslySetInner\\HTML": { __html: "" } };\n',
    );
    f.write(
      'src-ui/src/commented.css',
      'body { background: url(https:///*c*/cdn.example/bg.png); }\n',
    );
    const result = f.runWithEnv([], { GIT_TRACE: trace });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'coreHelpers: hashing src-server/helper.ts',
    );
    expect(result.stderr).toContain('htmlSinks: src-ui/src/escaped.ts');
    expect(result.stderr).toContain(
      'externalAssetUrls: src-ui/src/banner.tsx https://cdn.example/banner.png',
    );
    expect(result.stderr).toContain(
      'externalAssetUrls: src-ui/src/commented.tsx https://cdn.example/logo.png',
    );
    expect(result.stderr).toContain('htmlSinks: src-ui/src/identity.ts');
    expect(result.stderr).toContain(
      'externalAssetUrls: src-ui/src/commented.css https://cdn.example/bg.png',
    );
    expect(readFileSync(trace, 'utf8')).not.toContain('git grep');
  });
});
