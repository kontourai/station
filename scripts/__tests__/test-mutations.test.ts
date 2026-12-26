import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import ts from 'typescript-api';
import { afterEach, expect, test } from 'vitest';
import {
  MUTATIONS,
  mutationCaught,
  removeEmptyRender,
  withMutation,
} from '../run-test-mutations.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

test('a surviving mutation, a loader failure, and a failure in another test are never catch evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'mutation-verdict-'));
  roots.push(root);
  const output = ` RUN v4 ${root}\n FAIL suite.test.ts > target assertion\n Tests 1 failed`;
  expect(mutationCaught({ status: 1, output }, root, 'target assertion')).toBe(
    true,
  );
  expect(mutationCaught({ status: 0, output }, root, 'target assertion')).toBe(
    false,
  );
  expect(
    mutationCaught(
      { status: 1, output: ` RUN v4 ${root}\n Failed to load module` },
      root,
      'target assertion',
    ),
  ).toBe(false);
  expect(mutationCaught({ status: 1, output }, root, 'another assertion')).toBe(
    false,
  );
  expect(
    mutationCaught(
      { status: 1, output, truncated: true },
      root,
      'target assertion',
    ),
  ).toBe(false);
});

test('restores injected bytes even when test execution throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mutation-restore-'));
  roots.push(root);
  const logs = join(root, 'logs');
  mkdirSync(logs);
  const path = join(root, 'subject.ts');
  writeFileSync(path, 'original');
  await expect(
    withMutation(
      root,
      { files: [{ path: 'subject.ts', change: () => 'injected' }] },
      logs,
      async () => {
        expect(readFileSync(path, 'utf8')).toBe('injected');
        throw new Error('process failed');
      },
    ),
  ).rejects.toThrow('process failed');
  expect(readFileSync(path, 'utf8')).toBe('original');
});

test('preserves intervening edits while restoring other owned files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mutation-intervening-'));
  roots.push(root);
  const logs = join(root, 'logs');
  mkdirSync(logs);
  for (const name of ['a.ts', 'b.ts'])
    writeFileSync(join(root, name), 'original');
  const mutation = {
    files: ['a.ts', 'b.ts'].map((path) => ({ path, change: () => 'injected' })),
  };
  await expect(
    withMutation(root, mutation, logs, async () => {
      writeFileSync(join(root, 'a.ts'), 'user edit');
    }),
  ).rejects.toThrow('intervening edit');
  expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('user edit');
  expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe('original');
});

test('empty-render injection changes the Inbox branch and refuses missing or ambiguous targets', () => {
  const branch =
    "listEmptyTitle={missing ? 'No other requests' : emptyLabels[tab]}";
  expect(removeEmptyRender(branch)).toBe(
    "listEmptyTitle={missing ? 'No other requests' : undefined}",
  );
  for (const invalid of ['<Empty />', `${branch}; ${branch}`]) {
    expect(() => removeEmptyRender(invalid)).toThrow(
      'Mutation landmark missing or ambiguous',
    );
  }
});

type MutationCase = {
  id: string;
  test: string;
  failure: string;
  files: { path: string; change: (source: string) => string }[];
};

/** Every test title in a file, split where `each` or a template fills it in. */
function testTitles(file: string, source: string): string[][] {
  const titles: string[][] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const [title, ...rest] = node.arguments;
      const body = rest.some(
        (argument) =>
          ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
      );
      if (title && body && ts.isStringLiteralLike(title))
        titles.push(title.text.split(/%[sdifjoO#%]|\$[\w.]+/));
      else if (title && body && ts.isTemplateExpression(title))
        titles.push([
          title.head.text,
          ...title.templateSpans.map((span) => span.literal.text),
        ]);
    }
    ts.forEachChild(node, visit);
  };
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  // Not in the public types; the unreadable case below fails if it goes away.
  if (
    'parseDiagnostics' in parsed &&
    Array.isArray(parsed.parseDiagnostics) &&
    parsed.parseDiagnostics.length > 0
  )
    throw new Error('does not parse');
  visit(parsed);
  return titles;
}

/** The runner accepts part of a title, or a whole one with its values filled in. */
function namesTest(title: string[], failure: string): boolean {
  if (title.some((part) => part.includes(failure))) return true;
  if (title.length < 2 || title.join('').trim().length < 8) return false;
  let from = 0;
  for (const part of title) {
    const at = failure.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/** Why each case can no longer prove anything. Applies edits in memory only. */
function staleCases(
  cases: MutationCase[],
  read = (path: string) =>
    readFileSync(resolve(import.meta.dirname, '../..', path), 'utf8'),
): string[] {
  const titles = new Map<string, string[][]>();
  return cases.flatMap(({ id, test: file, failure, files }) => {
    const reasons: string[] = [];
    for (const { path, change } of files)
      try {
        const source = read(path);
        if (change(source) === source)
          reasons.push(`${id}: the edit leaves ${path} unchanged`);
      } catch (error) {
        reasons.push(
          `${id}: ${path}: ${error instanceof Error ? error.message : error}`,
        );
      }
    try {
      const known = titles.get(file) ?? testTitles(file, read(file));
      titles.set(file, known);
      if (!known.some((title) => namesTest(title, failure)))
        reasons.push(`${id}: ${file} has no test named "${failure}"`);
    } catch (error) {
      reasons.push(
        `${id}: ${file}: ${error instanceof Error ? error.message : error}`,
      );
    }
    return reasons;
  });
}

test('every mutation case still edits current source and names a current test', () => {
  expect(
    staleCases(MUTATIONS),
    'Point the case at the code that enforces the rule today, then run npm run test:mutation:smoke -- --case=<id>',
  ).toEqual([]);
});

test('a moved landmark, an edit with no effect, a missing file and a renamed test are each reported', () => {
  const sources = new Map([
    ['subject.ts', 'guard();'],
    ['broken.test.ts', "test('refuses a guest', () => {"],
    [
      'subject.test.ts',
      // The cast only parses as .ts, so the file's own extension must decide.
      "const n = <number>1;\ntest('refuses a guest', () => {});\ntest.each(['a'])('admits %s once', () => {});\n// refuses a stranger",
    ],
  ]);
  const read = (path: string) => {
    const source = sources.get(path);
    if (source === undefined) throw new Error('ENOENT');
    return source;
  };
  const entry = (id: string, over: Partial<MutationCase> = {}) => ({
    id,
    test: 'subject.test.ts',
    failure: 'refuses a guest',
    files: [{ path: 'subject.ts', change: () => '' }],
    ...over,
  });
  expect(
    staleCases(
      [
        entry('current'),
        entry('filled title', { failure: 'admits a once' }),
        entry('moved', {
          files: [
            {
              path: 'subject.ts',
              change: () => {
                throw new Error('Mutation landmark missing or ambiguous');
              },
            },
          ],
        }),
        entry('no effect', {
          files: [{ path: 'subject.ts', change: (source) => source }],
        }),
        entry('no source', { files: [{ path: 'gone.ts', change: () => '' }] }),
        entry('no test file', { test: 'gone.test.ts' }),
        entry('unreadable', { test: 'broken.test.ts' }),
        // Only a comment says it, so no test can fail under that name.
        entry('renamed', { failure: 'refuses a stranger' }),
      ],
      read,
    ),
  ).toEqual([
    'moved: subject.ts: Mutation landmark missing or ambiguous',
    'no effect: the edit leaves subject.ts unchanged',
    'no source: gone.ts: ENOENT',
    'no test file: gone.test.ts: ENOENT',
    'unreadable: broken.test.ts: does not parse',
    'renamed: subject.test.ts has no test named "refuses a stranger"',
  ]);
});
