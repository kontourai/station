import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { SECURITY_CODEQL_CONFIG } from '../actionlint-gate.mjs';
import { PREPUSH_STATIC_GATES } from '../check-prepush-static-gates.mjs';
import { FAST_STATIC_COMMANDS } from '../run-ci-fast.mjs';
import {
  codeqlIgnoreGlobs,
  extractModuleSpecifiers,
  ignoredPathMatcher,
  isScannedProductFile,
  scanRepository,
} from '../test-path-import-gate.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const gatePath = join(repoRoot, 'scripts/test-path-import-gate.mjs');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true });
});

/** A throwaway git repo: the gate scopes itself with `git ls-files`. */
function scratchRepo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'station-test-path-import-'));
  roots.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  execFileSync('git', ['add', '-A'], { cwd: root, windowsHide: true });
  return root;
}

function runGate(root: string) {
  const result = spawnSync(process.execPath, [gatePath, '--root', root], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

describe('glob source', () => {
  test('the gate restates none of the globs in its own source', () => {
    const source = readFileSync(gatePath, 'utf8');
    for (const glob of codeqlIgnoreGlobs()) expect(source).not.toContain(glob);
  });

  test('changing the CodeQL config changes what the guard reports', () => {
    const root = scratchRepo({
      'packages/sdk/src/product.ts': "import { x } from './foo.spec.ts';\n",
      'packages/sdk/src/foo.spec.ts': 'export const x = 1;\n',
    });
    expect(scanRepository(root).findings).toHaveLength(1);
    // The same tree under a config that no longer skips `*.spec.*`: the spec
    // file is now scanned product code, so importing it is not a violation.
    const narrowed = SECURITY_CODEQL_CONFIG.split('\n')
      .filter((line) => !line.includes('.spec.'))
      .join('\n');
    expect(narrowed).not.toBe(SECURITY_CODEQL_CONFIG);
    expect(scanRepository(root, { config: narrowed }).findings).toEqual([]);
  });

  test('refuses a config with nothing to guard rather than passing', () => {
    expect(() => codeqlIgnoreGlobs('paths-ignore: []\n')).toThrow(/refusing/);
    expect(() => codeqlIgnoreGlobs('{}\n')).toThrow(/refusing/);
  });
});

describe('scope and extraction', () => {
  const isIgnored = ignoredPathMatcher();

  test('test files are not product; test-named directories that are not ignored are', () => {
    expect(isScannedProductFile('src-ui/src/__tests__/a.ts', isIgnored)).toBe(
      false,
    );
    expect(isScannedProductFile('src-server/foo.test.ts', isIgnored)).toBe(
      false,
    );
    expect(
      isScannedProductFile('src-ui/src/testing-utils/a.ts', isIgnored),
    ).toBe(true);
    expect(isScannedProductFile('packages/sdk/src/index.ts', isIgnored)).toBe(
      true,
    );
    expect(
      isScannedProductFile('packages/sdk/scripts/build.mjs', isIgnored),
    ).toBe(false);
    expect(isScannedProductFile('src-ui/playwright.config.ts', isIgnored)).toBe(
      false,
    );
    expect(isScannedProductFile('tests/e2e/a.ts', isIgnored)).toBe(false);
  });

  test('extracts static, re-export, dynamic, require, import= and type-query forms', () => {
    const content = [
      "import a from './a';",
      "import type { B } from './b';",
      "export { c } from './c';",
      "export * from './d';",
      "const e = await import('./e');",
      "const f = require('./f');",
      "import g = require('./g');",
      "type H = typeof import('./h');",
      "// import z from './comment-only';",
    ].join('\n');
    expect(extractModuleSpecifiers(content).map((s) => s.specifier)).toEqual([
      './a',
      './b',
      './c',
      './d',
      './e',
      './f',
      './g',
      './h',
    ]);
  });
});

describe('gate as a child process', () => {
  test('known-bad: product code importing ../__tests__/x fails and names the line', () => {
    const root = scratchRepo({
      'src-ui/src/lib/product.ts':
        "export const ok = 1;\nimport { x } from '../__tests__/x';\n",
      'src-ui/src/__tests__/x.ts': 'export const x = 1;\n',
    });
    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain(
      "src-ui/src/lib/product.ts:2: '../__tests__/x' -> src-ui/src/__tests__/x.ts",
    );
  });

  test('known-bad: product code importing foo.spec.ts fails', () => {
    const root = scratchRepo({
      'packages/sdk/src/product.ts': "export { x } from './foo.spec.ts';\n",
      'packages/sdk/src/foo.spec.ts': 'export const x = 1;\n',
    });
    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain('packages/sdk/src/product.ts:1');
  });

  test('known-bad: .js specifiers, directory index, aliases and unresolved paths all resolve onto the ignored target', () => {
    const root = scratchRepo({
      'src-server/a.ts': "import { x } from './helper.test.js';\n",
      'src-server/helper.test.ts': 'export const x = 1;\n',
      'src-server/b.ts': "const m = await import('./fixtures/__tests__');\n",
      'src-server/fixtures/__tests__/index.ts': 'export const y = 1;\n',
      'src-ui/src/c.tsx': "import { z } from '@/__tests__/z';\n",
      'src-ui/src/__tests__/z.ts': 'export const z = 1;\n',
      'src-shared/d.ts': "const w = require('./gone.spec');\n",
      'src-ui/src/e.ts': "import type { T } from '../../tests/helpers/t';\n",
    });
    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain(
      "src-server/a.ts:1: './helper.test.js' -> src-server/helper.test.ts",
    );
    expect(output).toContain('-> src-server/fixtures/__tests__/index.ts');
    expect(output).toContain('-> src-ui/src/__tests__/z.ts');
    expect(output).toContain("src-shared/d.ts:1: './gone.spec'");
    expect(output).toContain("src-ui/src/e.ts:1: '../../tests/helpers/t'");
    expect(output).toContain('FAIL: 5 product import(s)');
  });

  test('false-positive control: test-to-test imports, testing-utils/ and exempt tooling pass', () => {
    const root = scratchRepo({
      'src-ui/src/__tests__/a.test.ts': "import { h } from './helpers';\n",
      'src-ui/src/__tests__/helpers.ts': 'export const h = 1;\n',
      'packages/sdk/src/b.spec.ts': "import { x } from './c.test';\n",
      'packages/sdk/src/c.test.ts': 'export const x = 1;\n',
      'src-ui/src/product.ts': "import { t } from './testing-utils/helper';\n",
      'src-ui/src/testing-utils/helper.ts': 'export const t = 1;\n',
      'src-server/latest-tests-summary.ts':
        "import { s } from './testsuite';\n",
      'src-server/testsuite.ts': 'export const s = 1;\n',
      'src-ui/playwright.config.ts':
        "import { m } from '../tests/e2e-manifest.mjs';\n",
      'tests/e2e-manifest.mjs': 'export const m = 1;\n',
    });
    const { status, output } = runGate(root);
    expect(output).toContain('OK: 4 product file(s) scanned');
    expect(status).toBe(0);
  });

  test('skips TypeScript AST parsing on clean product imports while still catching escaped and template-literal ignored imports', () => {
    const cleanRoot = scratchRepo({
      'src-ui/src/a.ts': "import { b } from './b';\nexport const a = b;\n",
      'src-ui/src/b.ts': 'export const b = 1;\n',
    });
    const probe = `
      import { registerHooks } from 'node:module';
      registerHooks({
        load(url, context, next) {
          const result = next(url, context);
          if (url.endsWith('/scripts/test-path-import-gate.mjs')) {
            return {
              ...result,
              source: String(result.source).replace(
                "import ts from 'typescript-api';",
                "import rawTs from 'typescript-api'; const ts = { ...rawTs, createSourceFile(...a) { throw new Error('AST_PARSE_INVOKED'); } };",
              ),
            };
          }
          return result;
        },
      });
      const { scanRepository } = await import(process.argv[1]);
      console.log(JSON.stringify(scanRepository(process.argv[2]).findings));
    `;
    const cleanResult = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        probe,
        pathToFileURL(gatePath).href,
        cleanRoot,
      ],
      { encoding: 'utf8', timeout: 30_000, windowsHide: true },
    );
    expect(cleanResult.status, cleanResult.stderr).toBe(0);
    expect(JSON.parse(cleanResult.stdout)).toEqual([]);

    const escapedRoot = scratchRepo({
      'src-ui/src/lib/a.ts': "import { x } from '../\\x5f_tests__/x';\n",
      'src-ui/src/lib/b.ts': "import { x } from '\\x2e/../__tests__/x';\n",
      'src-ui/src/lib/c.ts': 'const m = await import(`../__tests__/x`);\n',
      'src-ui/src/lib/d.ts': "import { x } from '..\\\n/__tests__/x';\n",
      'src-ui/src/lib/e.ts':
        "const m = await import/* why */('../__tests__/x');\n",
      'src-ui/src/lib/f.ts': "const m = import // why\n('../__tests__/x');\n",
      'src-ui/src/lib/g.ts': "const m = require?.('../__tests__/x');\n",
      'src-ui/src/lib/h.ts': "const m = require/* why */('../__tests__/x');\n",
      'src-ui/src/lib/i.ts':
        "export type X = import/* why */('../__tests__/x').X;\n",
      'src-ui/src/lib/j.ts': "import x from '..\\/__tests__/x';\n",
      'src-ui/src/lib/k.ts': "import x from '../__te\\sts__/x';\n",
      'src-ui/src/lib/l.ts': 'import x from "../__tests__/it\'s-x";\n',
      'src-ui/src/lib/m.ts': 'const m = import(`../__tests__/x?\nraw`);\n',
      'src-ui/src/lib/n.ts': "const m = require<any>('../__tests__/x');\n",
      'src-ui/src/lib/o.ts': "requir\\u0065('../__tests__/x');\n",
      'src-ui/src/lib/p.ts':
        "declare namespace A.B { export * from '../__tests__/x'; }\n",
      'src-ui/src/lib/q.ts': "// don'./t\nimport x from '../__tests__/x';\n",
      'src-ui/src/__tests__/x.ts': 'export const x = 1;\n',
    });
    const { findings } = scanRepository(escapedRoot);
    expect(findings.map((f) => f.file).sort()).toEqual([
      'src-ui/src/lib/a.ts',
      'src-ui/src/lib/b.ts',
      'src-ui/src/lib/c.ts',
      'src-ui/src/lib/d.ts',
      'src-ui/src/lib/e.ts',
      'src-ui/src/lib/f.ts',
      'src-ui/src/lib/g.ts',
      'src-ui/src/lib/h.ts',
      'src-ui/src/lib/i.ts',
      'src-ui/src/lib/j.ts',
      'src-ui/src/lib/k.ts',
      'src-ui/src/lib/l.ts',
      'src-ui/src/lib/m.ts',
      'src-ui/src/lib/n.ts',
      'src-ui/src/lib/o.ts',
      'src-ui/src/lib/p.ts',
      'src-ui/src/lib/q.ts',
    ]);
  });

  test('an empty scope fails rather than reporting a vacuous OK', () => {
    const root = scratchRepo({ 'README.md': '# nothing\n' });
    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain('no product files were found');
  });

  test('this repository has no violations', () => {
    const { status, output } = runGate(repoRoot);
    expect(output).toMatch(/OK: \d+ product file\(s\) scanned/);
    expect(status).toBe(0);
  });
});

describe('wiring', () => {
  const scripts = JSON.parse(
    readFileSync(join(repoRoot, 'package.json'), 'utf8'),
  ).scripts as Record<string, string>;
  const command = 'node scripts/test-path-import-gate.mjs';

  test('gate:workflows runs the gate, and ci:fast runs gate:workflows', () => {
    expect(
      scripts['gate:workflows'].split('&&').map((s) => s.trim()),
    ).toContain(command);
    expect(
      FAST_STATIC_COMMANDS.map((entry) => JSON.stringify(entry)),
    ).toContain(JSON.stringify(['npm', ['run', 'gate:workflows']]));
  });

  test('the pre-push static gates (and so gate:for) include it', () => {
    expect(PREPUSH_STATIC_GATES).toContain('test-path-import-gate');
  });

  test('the command gate:workflows names executes the gate in this repository', () => {
    const [bin, ...args] = command.split(' ');
    expect(bin).toBe('node');
    const result = spawnSync(process.execPath, args, {
      cwd: repoRoot,
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(result.stdout).toContain('Test-path import gate (#2333)');
    expect(result.status).toBe(0);
  });
});
