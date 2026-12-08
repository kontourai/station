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
    git(['add', '-A']);
    return spawnSyncBounded(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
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
  return { write, run, readBaseline, original, code, css, map, owned, orphan };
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
});
