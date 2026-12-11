import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import {
  engineDocProblems,
  enginesDocPath,
  readEngineDocState,
} from '../supported-engines-doc-check.mjs';

/**
 * docs/user/engines.md is the only public list of the engines Station can
 * launch. It is hand-written, so the check that binds it to the catalogue
 * must fail for each way the two can drift.
 */

const catalogue = (name: string) => `
export const BUILTIN_ACP_ENGINES = [
  {
    id: 'x',
    name: '${name}',
    command: 'x',
  },
] as const;
`;

const adoption = `
export const NATIVE_ENGINE_CANDIDATES = [
  { id: 'claude', cli: 'claude' },
] as const;
`;

const display = (claudeCase = "case 'claude':") => `
export function engineDisplayLabel(engineId: EngineId): string | null {
  switch (engineId) {
    ${claudeCase}
      return 'Claude Code';
    default:
      return null;
  }
}
`;

const displayWithoutClaude = `
export function engineDisplayLabel(engineId: EngineId): string | null {
  switch (engineId) {
    case 'other':
      return 'Other';
    default:
      return null;
  }
}
`;

const page = (rows: string[]) => `# Supported engines

## Built-in engines

| Engine | Runs through | Where it comes from |
| --- | --- | --- |
${rows.map((row) => `| ${row} | own adapter | docs |`).join('\n')}
`;

function state(overrides: Record<string, string> = {}) {
  const files: Record<string, string> = {
    'src-server/providers/llm/builtin-acp-engines.ts': catalogue('X Agent'),
    'src-server/runtime/bootstrap/native-engine-adoption.ts': adoption,
    'packages/contracts/src/engine-display.ts': display(),
    [enginesDocPath]: page(['Claude Code', 'X Agent']),
    ...overrides,
  };
  return readEngineDocState('/repo', (path: string) => {
    const file = files[path.replace(/^\/repo\//, '')];
    if (file === undefined) throw new Error(`fixture has no ${path}`);
    return file;
  });
}

describe('supported engines doc check', () => {
  test('the public page lists every built-in engine and nothing else', () => {
    const current = readEngineDocState('.');
    expect(current.documented.size).toBeGreaterThan(20);
    expect(engineDocProblems(current)).toEqual([]);
  });

  test('accepts a page that matches the catalogue and the adopted CLIs', () => {
    expect(engineDocProblems(state())).toEqual([]);
  });

  test('reports a renamed catalogue engine as one missing and one stale row', () => {
    const renamed = state({
      'src-server/providers/llm/builtin-acp-engines.ts': catalogue('X Agent 2'),
    });
    expect(engineDocProblems(renamed)).toEqual([
      `Missing engine row 'X Agent 2' in ${enginesDocPath}`,
      `Stale engine row 'X Agent' in ${enginesDocPath}: Station has no built-in engine with that name`,
    ]);
  });

  test('reports a row for an engine Station cannot launch', () => {
    const extra = state({
      [enginesDocPath]: page(['Claude Code', 'X Agent', 'Old Agent']),
    });
    expect(engineDocProblems(extra)).toEqual([
      `Stale engine row 'Old Agent' in ${enginesDocPath}: Station has no built-in engine with that name`,
    ]);
  });

  test('refuses an adopted CLI that has no shown name', () => {
    expect(() =>
      state({
        'packages/contracts/src/engine-display.ts': displayWithoutClaude,
      }),
    ).toThrow(/engineDisplayLabel has no name for adopted engine 'claude'/);
  });

  test('follows fall-through cases to the name they share', () => {
    const shared = state({
      'packages/contracts/src/engine-display.ts': display(
        "case 'station':\n    case 'claude':",
      ),
    });
    expect([...shared.native.values()]).toEqual(['Claude Code']);
  });

  test('refuses a malformed or duplicated table', () => {
    const shortRow = `# Supported engines\n\n## Built-in engines\n\n| Engine | Runs through |\n| --- | --- |\n| Claude Code |\n`;
    expect(() => state({ [enginesDocPath]: shortRow })).toThrow(
      /invalid engine row/,
    );
    expect(() =>
      state({ [enginesDocPath]: page(['Claude Code', 'Claude Code']) }),
    ).toThrow(/duplicate engine row 'Claude Code'/);
  });

  test('refuses a page without the engines table', () => {
    expect(() =>
      state({ [enginesDocPath]: '# Supported engines\n\nNo table here.\n' }),
    ).toThrow(/missing "## Built-in engines" section/);
  });
});

const repoRoot = resolve(import.meta.dirname, '../..');
const script = join(repoRoot, 'scripts/supported-engines-doc-check.mjs');
const makeTempDir = trackTempDirs();

function runCheck(directory: string) {
  const result = spawnSyncBounded(process.execPath, [script, directory], {
    cwd: directory,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function writeFixture(files: Record<string, string>) {
  const directory = makeTempDir('station-engines-doc-');
  for (const [path, content] of Object.entries(files)) {
    const file = join(directory, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return directory;
}

describe('supported engines doc check CLI', () => {
  test('accepts this repository', () => {
    const result = runCheck(repoRoot);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(
      /Supported engines docs match \d+ built-in engine/,
    );
  });

  test('rejects a page that drops a catalogue engine', () => {
    const directory = writeFixture({
      'src-server/providers/llm/builtin-acp-engines.ts': catalogue('X Agent'),
      'src-server/runtime/bootstrap/native-engine-adoption.ts': adoption,
      'packages/contracts/src/engine-display.ts': display(),
      [enginesDocPath]: page(['Claude Code']),
    });
    const result = runCheck(directory);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain(
      `Supported engines docs check FAILED: Missing engine row 'X Agent' in ${enginesDocPath}`,
    );
  });
});
