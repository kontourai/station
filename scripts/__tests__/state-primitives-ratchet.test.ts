import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALREADY_CANONICAL_EXCLUSIONS,
  applyPreShellLoadingExclusions,
  blankComments,
  classifyDashedEmptyFrames,
  collectModalFamilies,
  fileHasLiveEmptyClass,
  fileRendersUnguardedEmpty,
  findEmptyFamilyFiles,
  PRE_SHELL_LOADING_EXCLUSIONS,
  runEmptyFamilyCheck,
  S4_DEFERRED_EXCLUSIONS,
  scanAdHocNoX,
  scanAdHocNoXFile,
  scanBespokeButtonsFile,
  scanDashedEmptyFramesFile,
  scanFabricatedLoadingFile,
  scanLoadingStrings,
  scanLoadingStringsFile,
  scanUnguardedEmpty,
  scanUnguardedEmptyFile,
  splitTopLevelChunks,
  TEXT_NODE_PATTERN,
} from '../state-primitives-ratchet.mjs';

function readFileFromMap(files: Record<string, string>) {
  return (file: string) => {
    if (!(file in files)) {
      throw new Error(`unexpected read: ${file}`);
    }
    return files[file];
  };
}

describe('state-primitives-ratchet', () => {
  describe('fileHasLiveEmptyClass', () => {
    it('matches a plain double-quoted className', () => {
      expect(
        fileHasLiveEmptyClass('<div className="command-palette__empty">'),
      ).toBe(true);
    });

    it('matches a template-literal className', () => {
      expect(
        fileHasLiveEmptyClass(
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture deliberately embeds an interpolation
          '<div className={`agent-picker__empty ${extra}`}>',
        ),
      ).toBe(true);
    });

    it('matches a JSX-expression-string className', () => {
      expect(fileHasLiveEmptyClass(`<div className={'plugins__empty'}>`)).toBe(
        true,
      );
    });

    it('does not match a className without an __empty suffix', () => {
      expect(fileHasLiveEmptyClass('<div className="split-pane__item">')).toBe(
        false,
      );
    });

    it('does not match __empty appearing outside a className attribute', () => {
      expect(
        fileHasLiveEmptyClass("const x = 'plugins__empty'; // not a class"),
      ).toBe(false);
    });
  });

  describe('findEmptyFamilyFiles', () => {
    it('returns only files with a live __empty className', () => {
      const files = {
        'a.tsx': '<div className="foo__empty" />',
        'b.tsx': '<div className="foo__item" />',
      };
      expect(
        findEmptyFamilyFiles(Object.keys(files), readFileFromMap(files)),
      ).toEqual(['a.tsx']);
    });
  });

  describe('runEmptyFamilyCheck', () => {
    it('passes clean when live bespoke files are exactly the deferred set, at ceiling', () => {
      const files: Record<string, string> = {
        'canonical.tsx': '<div className="split-pane__empty-icon" />',
        'deferred.tsx': '<div className="connections-hub__empty-card" />',
      };
      const result = runEmptyFamilyCheck({
        files: Object.keys(files),
        readFile: readFileFromMap(files),
        alreadyCanonical: ['canonical.tsx'],
        s4Deferred: ['deferred.tsx'],
        ceiling: 1,
      });
      expect(result.untriaged).toHaveLength(0);
      expect(result.staleDeferred).toHaveLength(0);
      expect(result.staleCanonical).toHaveLength(0);
      expect(result.withinCeiling).toBe(true);
      expect(result.liveBespoke).toEqual(['deferred.tsx']);
    });

    it('flags an untriaged finding for a new bespoke file outside both exclusion lists', () => {
      const files: Record<string, string> = {
        'new-view.tsx': '<div className="new-view__empty" />',
      };
      const result = runEmptyFamilyCheck({
        files: Object.keys(files),
        readFile: readFileFromMap(files),
        alreadyCanonical: [],
        s4Deferred: [],
        ceiling: 4,
      });
      expect(result.untriaged).toEqual(['new-view.tsx']);
    });

    it('fails a stale S4_DEFERRED_EXCLUSIONS entry once the file has been migrated', () => {
      const files: Record<string, string> = {
        'migrated.tsx': '<Empty label="Nothing here" />',
      };
      const result = runEmptyFamilyCheck({
        files: Object.keys(files),
        readFile: readFileFromMap(files),
        alreadyCanonical: [],
        s4Deferred: ['migrated.tsx'],
        ceiling: 4,
      });
      expect(result.staleDeferred).toEqual(['migrated.tsx']);
    });

    it('fails a stale ALREADY_CANONICAL_EXCLUSIONS entry once its __empty class is removed', () => {
      const files: Record<string, string> = {
        'no-longer-empty.tsx': '<div className="split-pane__item" />',
      };
      const result = runEmptyFamilyCheck({
        files: Object.keys(files),
        readFile: readFileFromMap(files),
        alreadyCanonical: ['no-longer-empty.tsx'],
        s4Deferred: [],
        ceiling: 4,
      });
      expect(result.staleCanonical).toEqual(['no-longer-empty.tsx']);
    });

    it('fails ceiling comparison when live bespoke count exceeds it, even with no untriaged files', () => {
      const files: Record<string, string> = {
        'a.tsx': '<div className="a__empty" />',
        'b.tsx': '<div className="b__empty" />',
      };
      const result = runEmptyFamilyCheck({
        files: Object.keys(files),
        readFile: readFileFromMap(files),
        alreadyCanonical: [],
        s4Deferred: ['a.tsx', 'b.tsx'],
        ceiling: 1,
      });
      expect(result.untriaged).toHaveLength(0);
      expect(result.withinCeiling).toBe(false);
    });
  });

  describe('TEXT_NODE_PATTERN', () => {
    it('matches a single-line JSX text node starting with "No "', () => {
      TEXT_NODE_PATTERN.lastIndex = 0;
      expect(TEXT_NODE_PATTERN.test('<span>No matching commands</span>')).toBe(
        true,
      );
    });
  });

  describe('scanAdHocNoXFile', () => {
    it('flags a JSX text node ad-hoc "No X" string', () => {
      const findings = scanAdHocNoXFile(
        'Example.tsx',
        '<div>\n  <span>No matching commands</span>\n</div>\n',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ file: 'Example.tsx', line: 2 });
    });

    it('flags a known-attribute "No X" string (double-quoted)', () => {
      const findings = scanAdHocNoXFile(
        'Example.tsx',
        '<SplitPaneLayout emptyTitle="No agent selected" />',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].snippet).toBe('No agent selected');
    });

    it('flags a bare single-quoted default-parameter-style "No X" assignment', () => {
      const findings = scanAdHocNoXFile(
        'Example.tsx',
        "function f({ listEmptyTitle = 'No items yet' }) {}",
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].snippet).toBe('No items yet');
    });

    it('does not double-count two patterns matching the same line', () => {
      const findings = scanAdHocNoXFile(
        'Example.tsx',
        'emptyTitle="No agent selected"',
      );
      expect(findings).toHaveLength(1);
    });

    it('does not flag copy that does not start with "No "', () => {
      const findings = scanAdHocNoXFile(
        'Example.tsx',
        '<SplitPaneLayout emptyTitle="Nothing selected" />',
      );
      expect(findings).toHaveLength(0);
    });
  });

  describe('scanAdHocNoX', () => {
    it('aggregates findings across files', () => {
      const files: Record<string, string> = {
        'a.tsx': '<span>No agents yet</span>',
        'b.tsx': 'emptyTitle="No skill selected"',
      };
      const findings = scanAdHocNoX(Object.keys(files), readFileFromMap(files));
      expect(findings).toHaveLength(2);
    });
  });

  describe('scanLoadingStringsFile (SHELL-13 — one loading vocabulary)', () => {
    it('counts a single-line bespoke loading string', () => {
      const findings = scanLoadingStringsFile(
        'a.tsx',
        '<div className="x">Loading scheduler...</div>',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].snippet).toContain('Loading scheduler...');
    });

    it('counts the multi-line JSX form the empty-class scan cannot see', () => {
      const findings = scanLoadingStringsFile(
        'a.tsx',
        '<div className="x">\n  Loading notifications…\n</div>',
      );
      expect(findings).toHaveLength(1);
    });

    it('does NOT count a skeleton label — the canonical way a wait names itself', () => {
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          '<SkeletonList count={4} label="Loading notifications" />',
        ),
      ).toHaveLength(0);
    });

    it('skips test files, whose fixture strings are not shipped treatments', () => {
      const files = ['src-ui/src/__tests__/X.test.tsx', 'src-ui/src/X.tsx'];
      const findings = scanLoadingStrings(
        files,
        () => '<p>Loading transcript</p>',
      );
      expect(findings.map((f) => f.file)).toEqual(['src-ui/src/X.tsx']);
    });

    // Review M1 gave the two gaming vectors verbatim. Both are counted now.
    it('counts a wait sentence hoisted out of JSX into a constant', () => {
      const findings = scanLoadingStringsFile(
        'a.tsx',
        "const WAIT_COPY = 'Loading notifications…';\nreturn <p>{WAIT_COPY}</p>;",
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].snippet).toContain('Loading notifications…');
    });

    it('counts a wait verb the first vocabulary did not know', () => {
      expect(
        scanLoadingStringsFile('a.tsx', '<p>Fetching notifications…</p>'),
      ).toHaveLength(1);
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          '<main>Opening the sample workspace…</main>',
        ),
      ).toHaveLength(1);
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          "<p>{'Negotiating with the cloud...'}</p>",
        ),
      ).toHaveLength(1);
    });

    // A stage NAME in a progress display, and a comment quoting a banned
    // string, are not shipped waits. Both would be false positives.
    it('does not count a bare added verb with no ellipsis, nor a comment', () => {
      expect(
        scanLoadingStringsFile('a.tsx', '<strong>Checking</strong>'),
      ).toHaveLength(0);
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          '// this used to render "Negotiating with the cloud..." here\nreturn null;',
        ),
      ).toHaveLength(0);
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          '/* SHELL-13 removed the "Loading profile..." string */\nreturn null;',
        ),
      ).toHaveLength(0);
    });

    // The shared Button's `pendingLabel` contract: a control that swaps its
    // own label is not a treatment that replaces content.
    it('does not count a pending-label ternary, whichever arm the wait is', () => {
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          "<Button>{isPending ? 'Checking…' : submitLabel}</Button>",
        ),
      ).toHaveLength(0);
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          "<Button>{ready ? 'Check again' : 'Checking…'}</Button>",
        ),
      ).toHaveLength(0);
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          "placeholder={\n  status.isLoading\n    ? 'Checking git status…'\n    : 'Working tree clean'\n}",
        ),
      ).toHaveLength(0);
    });

    it.each([
      '<Button pending={retrying} pendingLabel="Loading preferences…">Retry loading preferences</Button>',
      "<Button pending={retrying} pendingLabel={'Loading preferences…'}>Retry loading preferences</Button>",
    ])(
      'does not count the canonical imported Button pending label: %s',
      (jsx) => {
        expect(
          scanLoadingStringsFile(
            'src-ui/src/views/settings/Example.tsx',
            `import { Button } from '../../components/Button';\nconst view = ${jsx};`,
          ),
        ).toHaveLength(0);
      },
    );

    it.each([
      '<p>Loading preferences…</p>',
      "const WAIT_COPY = 'Loading preferences…'; const view = <Button pendingLabel={WAIT_COPY}>Retry</Button>;",
      '<Button label="Loading preferences…">Retry</Button>',
      '<Custom pendingLabel="Loading preferences…">Retry</Custom>',
      '<div pendingLabel="Loading preferences…" />',
      '<Button pendingLabel="Loading preferences…">Retry</Button>; const other = <p>Loading account…</p>',
    ])(
      'still counts noncanonical wait copy beside a canonical import: %s',
      (jsx) => {
        const findings = scanLoadingStringsFile(
          'src-ui/src/views/settings/Example.tsx',
          `import { Button } from '../../components/Button';\n${jsx}`,
        );
        expect(findings).toHaveLength(1);
      },
    );

    it.each([
      "import { Button } from './CustomButton'; const view = <Button pendingLabel='Loading preferences…'>Retry</Button>;",
      "const Button = Custom; const view = <Button pendingLabel='Loading preferences…'>Retry</Button>;",
      "import type { Button } from '../../components/Button'; const view = <Button pendingLabel='Loading preferences…'>Retry</Button>;",
      "import { Button } from '../../components/Button'; function view(Button) { return <Button pendingLabel='Loading preferences…'>Retry</Button>; }",
    ])(
      'still counts a pendingLabel without the canonical runtime binding: %s',
      (source) => {
        expect(
          scanLoadingStringsFile(
            'src-ui/src/views/settings/Example.tsx',
            source,
          ),
        ).toHaveLength(1);
      },
    );

    it('still counts a wait whose only alternative is nothing at all', () => {
      expect(
        scanLoadingStringsFile(
          'a.tsx',
          "<div>{loading ? 'Loading…' : null}</div>",
        ),
      ).toHaveLength(1);
    });

    it('blankComments preserves offsets so reported line numbers stay true', () => {
      const source = '// "Loading x…"\nconst a = 1;\n<p>Loading y…</p>';
      expect(blankComments(source)).toHaveLength(source.length);
      expect(scanLoadingStringsFile('a.tsx', source)[0].line).toBe(3);
    });

    it('does not blank the // inside a URL literal', () => {
      expect(blankComments("const u = 'https://x/y'; const b = 2;")).toContain(
        'const b = 2;',
      );
    });
  });

  describe('PRE_SHELL_LOADING_EXCLUSIONS', () => {
    // Waits with no shell to keep and no region to skeleton, each named by
    // file AND exact text so none can silently become a free slot for a
    // different sentence in the same file.
    it('names exactly the published-SDK default waits', () => {
      expect(PRE_SHELL_LOADING_EXCLUSIONS).toEqual([
        {
          file: 'packages/sdk/src/components/Loading.tsx',
          text: 'Loading...',
        },
        {
          file: 'packages/sdk/src/components/KnowledgeRecall.tsx',
          text: 'Loading canonical record…',
        },
      ]);
    });

    it('subtracts the named finding and counts every other wait in that file', () => {
      const { counted, stale } = applyPreShellLoadingExclusions([
        {
          file: 'src-ui/src/components/LocalUiSessionGate.tsx',
          line: 87,
          snippet: ">Checking this browser's Station access…<",
        },
        {
          file: 'src-ui/src/components/LocalUiSessionGate.tsx',
          line: 96,
          snippet: '>Opening the sample workspace…<',
        },
        {
          file: 'packages/sdk/src/components/Loading.tsx',
          line: 57,
          snippet: "'Loading...'",
        },
        {
          file: 'packages/sdk/src/components/KnowledgeRecall.tsx',
          line: 438,
          snippet: '>Loading canonical record…<',
        },
      ]);
      expect(counted.map((finding: { line: number }) => finding.line)).toEqual([
        87, 96,
      ]);
      expect(stale).toEqual([]);
    });

    it('fails as stale once the excluded wait is removed or reworded', () => {
      const { stale } = applyPreShellLoadingExclusions([]);
      expect(stale).toEqual(PRE_SHELL_LOADING_EXCLUSIONS);
    });
  });

  describe('scanFabricatedLoadingFile (SHELL-09 — the literal mechanism)', () => {
    it('counts the exact line that made /guidance assert an empty Guidance', () => {
      const findings = scanFabricatedLoadingFile(
        'src-ui/src/views/SkillsView.tsx',
        'const { data } = useSkillsQuery();\nconst isLoading = false;\n',
      );
      expect(findings).toHaveLength(1);
      expect(findings[0].line).toBe(2);
    });

    it('counts a typed or true-valued fabrication too', () => {
      expect(
        scanFabricatedLoadingFile('a.tsx', 'const isPending: boolean = true;'),
      ).toHaveLength(1);
    });

    it('does not count a derived flag', () => {
      expect(
        scanFabricatedLoadingFile(
          'a.tsx',
          'const { isPending: isLoading } = useSkillsQuery();',
        ),
      ).toHaveLength(0);
    });
  });

  describe('fileRendersUnguardedEmpty (SHELL-09 — the general form)', () => {
    it('handles a long chain of conditions even when the final element is a near miss', () => {
      const chain =
        '{data?.length === 0 && ' + '!isFetching && '.repeat(20_000);
      expect(fileRendersUnguardedEmpty(chain + '(\n <Empty />)}')).toBe(false);
      expect(
        fileRendersUnguardedEmpty(chain + '<EmptyState />}\n<Empty />'),
      ).toBe(true);
      expect(fileRendersUnguardedEmpty(chain + '!hidden <Empty /> }')).toBe(
        true,
      );
    });

    it('flags an Empty rendered by a file that reads a query and shows no wait', () => {
      expect(
        fileRendersUnguardedEmpty(
          'const { data = [], isPending } = useThingsQuery();\n' +
            'return data.length === 0 ? <Empty label="Nothing" /> : <List />;',
        ),
      ).toBe(true);
    });

    it('clears a file that renders a skeleton', () => {
      expect(
        fileRendersUnguardedEmpty(
          'const { isPending } = useThingsQuery();\n' +
            'if (isPending) return <SkeletonList />;\n' +
            'return <Empty label="Nothing" />;',
        ),
      ).toBe(false);
    });

    it('clears a file that hands the loading fact to a component that owns the skeleton', () => {
      expect(
        fileRendersUnguardedEmpty(
          'const { isLoading } = useThingsQuery();\n' +
            '<SplitPaneLayout loading={isLoading}><Empty label="x" /></SplitPaneLayout>',
        ),
      ).toBe(false);
    });

    it('does not treat a mutation pending as a read signal', () => {
      // `saveMutation.isPending` is an ACTION in flight; it says nothing about
      // whether the list has been read, so a file whose only "loading" mention
      // is a mutation is not a candidate.
      expect(
        fileRendersUnguardedEmpty(
          'const saveMutation = useSaveMutation();\n' +
            '<button disabled={saveMutation.isPending} />\n<Empty label="x" />',
        ),
      ).toBe(false);
    });

    // Kept worktrees: most Projects have none, so the view shows nothing while
    // it asks. `undefined === 0` is false, so this can't say "none" too early.
    it.each([
      [
        "a query's own data",
        'const { data, isFetching } = useThingsQuery();\n' +
          '{data?.kept.length === 0 && <Empty label="None" />}',
      ],
      [
        'the query itself, with a further condition',
        '{things.data?.length === 0 && !things.isFetching && (\n' +
          '  <Empty label="None" />\n)}',
      ],
    ])('clears an Empty that waits for the answer: %s', (_what, content) => {
      expect(fileRendersUnguardedEmpty(content)).toBe(false);
      expect(
        scanUnguardedEmptyFile('a.tsx', `function A() {\n${content}\n}`),
      ).toEqual([]);
    });

    it.each([
      [
        'a default is empty before the answer',
        'const { data = [], isFetching } = useThingsQuery();\n' +
          '{data?.length === 0 && <Empty label="None" />}',
      ],
      [
        'so is a fallback',
        'const { isPending } = things;\nconst data = things.data ?? [];\n' +
          '{data?.length === 0 && <Empty label="None" />}',
      ],
      [
        'no data at all is not an answer',
        'const { data, isPending } = useThingsQuery();\n' +
          '{!data?.length && <Empty label="None" />}',
      ],
      [
        'another condition opens it as well',
        'const { data, isFetching } = useThingsQuery();\n' +
          '{data?.length === 0 || isFetching && <Empty label="None" />}',
      ],
      [
        'one gated Empty does not vouch for the next',
        'const { data, isFetching } = useThingsQuery();\n' +
          '{data?.length === 0 && <Empty label="None" />}\n' +
          '<Empty label="None" />',
      ],
    ])('still flags an Empty that can come too early: %s', (_what, content) => {
      expect(fileRendersUnguardedEmpty(content)).toBe(true);
      expect(
        scanUnguardedEmptyFile('a.tsx', `function A() {\n${content}\n}`),
      ).toHaveLength(1);
    });

    // Review M1: the file-level form let any skeleton anywhere in a file
    // vouch for every <Empty> in it, regardless of branch relationship.
    it('scanUnguardedEmptyFile flags the component even when a SIBLING renders the skeleton', () => {
      const content = [
        'function ListSkeleton() {',
        '  return <SkeletonList count={3} />;',
        '}',
        '',
        'export function Panel() {',
        '  const { data = [], isPending } = useThingQuery();',
        '  if (isPending) return null;',
        '  return <Empty label="No things yet" />;',
        '}',
      ].join('\n');

      // The whole-file arm is cleared by the sibling skeleton...
      expect(fileRendersUnguardedEmpty(content)).toBe(false);
      // ...and the component-scoped arm is not.
      expect(scanUnguardedEmptyFile('a.tsx', content)).toEqual([
        { file: 'a.tsx', component: 'Panel' },
      ]);
    });

    it('clears a component that renders its own skeleton', () => {
      const content = [
        'export function Panel() {',
        '  const { data = [], isPending } = useThingQuery();',
        '  if (isPending) return <SkeletonList count={3} />;',
        '  return <Empty label="No things yet" />;',
        '}',
      ].join('\n');
      expect(scanUnguardedEmptyFile('a.tsx', content)).toEqual([]);
    });

    // Component scoping alone would be a WEAKENING here — neither chunk trips
    // on its own — so the whole-file arm is kept and the two are unioned.
    it('keeps the whole-file arm when the read and the Empty sit in different components', () => {
      const content = [
        'export function Reader() {',
        '  const { isPending } = useThingQuery();',
        '  return <Rows busy={isPending} />;',
        '}',
        '',
        'export function Rows() {',
        '  return <Empty label="No things yet" />;',
        '}',
      ].join('\n');
      expect(scanUnguardedEmptyFile('a.tsx', content)).toEqual([
        { file: 'a.tsx', component: '<file>' },
      ]);
    });

    it('splitTopLevelChunks names every top-level declaration form', () => {
      const chunks = splitTopLevelChunks(
        'import x from "y";\nfunction A() {}\nexport function B() {}\nconst C = () => null;\n',
      );
      expect(chunks.map((chunk) => chunk.name)).toEqual([
        '<module>',
        'A',
        'B',
        'C',
      ]);
    });

    it('skips test files', () => {
      const content = 'const { isPending } = useQ();\n<Empty label="x" />';
      expect(
        scanUnguardedEmpty(
          ['src-ui/src/__tests__/A.test.tsx', 'src-ui/src/B.tsx'],
          () => content,
        ).map((finding) => finding.file),
      ).toEqual(['src-ui/src/B.tsx']);
    });
  });

  describe('scanBespokeButtonsFile (SHELL-02 — one Button)', () => {
    it('counts an editor-btn and its modifier as separate uses', () => {
      const findings = scanBespokeButtonsFile(
        'a.tsx',
        '<button className="editor-btn editor-btn--primary">Save</button>',
      );
      expect(findings.map((f) => f.snippet)).toEqual([
        'editor-btn',
        'editor-btn--primary',
      ]);
    });

    it('counts the retired page__btn family', () => {
      expect(
        scanBespokeButtonsFile('a.tsx', 'className="page__btn-primary"'),
      ).toHaveLength(1);
    });

    it('does not count the shared Button', () => {
      expect(
        scanBespokeButtonsFile('a.tsx', '<Button variant="primary" />'),
      ).toHaveLength(0);
    });
  });

  describe('collectModalFamilies (SHELL-02 — one Dialog chrome)', () => {
    it('groups every class of one family under one entry', () => {
      const families = collectModalFamilies(
        ['a.tsx'],
        () =>
          '<div className="new-chat-modal__header"><p className="new-chat-modal__body" />',
      );
      expect([...families]).toEqual([['new-chat-modal', 2]]);
    });

    it('separates distinct families', () => {
      const families = collectModalFamilies(
        ['a.tsx'],
        () => 'new-chat-modal__header import-modal__dialog',
      );
      expect([...families.keys()].sort()).toEqual([
        'import-modal',
        'new-chat-modal',
      ]);
    });

    it('does not count the shared station-dialog chrome', () => {
      expect(
        collectModalFamilies(['a.tsx'], () => 'station-dialog__header').size,
      ).toBe(0);
    });
  });

  describe('canonical Button pendingLabel resolution', () => {
    it('excludes Button pendingLabel without touching disk via ts.createCompilerHost while still catching non-Button pendingLabel', () => {
      const probe = `
        import { registerHooks } from 'node:module';
        registerHooks({
          load(url, context, next) {
            const result = next(url, context);
            if (url.endsWith('/scripts/state-primitives-ratchet.mjs')) {
              return {
                ...result,
                source: String(result.source).replace(
                  "import ts from 'typescript-api';",
                  "import rawTs from 'typescript-api'; const ts = { ...rawTs, createCompilerHost(...a) { throw new Error('COMPILER_HOST_INVOKED'); } };",
                ),
              };
            }
            return result;
          },
        });
        const { scanLoadingStringsFile } = await import(process.argv[1]);
        const canonical = [
          "import { Button } from '../components/Button';",
          'export const Save = () => <Button pendingLabel="Saving…">Save</Button>;',
        ].join('\\n');
        const bespoke = [
          "import { Button } from '../components/Button';",
          'const Custom = ({ pendingLabel }: { pendingLabel: string }) => <span>{pendingLabel}</span>;',
          'export const Save = () => <Custom pendingLabel="Loading items…" />;',
        ].join('\\n');
        console.log(JSON.stringify({
          canonical: scanLoadingStringsFile('src-ui/src/views/Save.tsx', canonical).length,
          bespoke: scanLoadingStringsFile('src-ui/src/views/Save.tsx', bespoke).length,
        }));
      `;
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          probe,
          pathToFileURL(resolve('scripts/state-primitives-ratchet.mjs')).href,
        ],
        { encoding: 'utf8', timeout: 30_000, windowsHide: true },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ canonical: 0, bespoke: 1 });
    });
  });

  describe('exclusion lists (repo-source integration)', () => {
    it('ALREADY_CANONICAL_EXCLUSIONS names exactly the already-composing-Empty files that retain bespoke empty classes', () => {
      // NotificationsPage left this list when its only `__empty` class — a
      // "Loading notifications…" div that replaced the entire page — became a
      // SkeletonList under the header (SHELL-13). RegistryCatalog left it
      // when its only `__empty` class, the plugin guidance link no catalogue
      // page showed, was removed.
      expect(ALREADY_CANONICAL_EXCLUSIONS).toEqual([
        'src-ui/src/components/SplitPaneLayout.tsx',
      ]);
    });

    it('S4_DEFERRED_EXCLUSIONS is empty: every deferred bespoke empty state has been migrated', () => {
      // Was one entry (project-settings/LayoutsSection.tsx), deferred to #193.
      // #193 closed 2026-07-08 having scoped the shell/skeleton port and never
      // this empty-state migration, so the deferral outlived its owner and
      // pointed at closed work (#3101). The file now renders the canonical
      // Empty primitive, so the list is empty and `emptyFamilyCeiling` is 0.
      //
      // This is the pin that stops a new bespoke empty state being waved
      // through by quietly appending to the exclusion list instead of
      // migrating the view — the gate's own failure text offers that escape
      // hatch, so taking it has to cost a deliberate, reviewable test edit.
      expect(S4_DEFERRED_EXCLUSIONS).toEqual([]);
    });
  });
});

describe('dashed empty-state frame exceptions', () => {
  const exception = {
    file: 'src-ui/src/views/ProjectPage.css',
    selector: '.project-page__empty-card',
  };
  const frame = (file: string, snippet: string) => ({ file, line: 1, snippet });

  it('passes when only the pinned frame exists', () => {
    const r = classifyDashedEmptyFrames(
      [frame(exception.file, exception.selector)],
      [exception],
    );
    expect(r).toEqual({ unlisted: [], stale: [] });
  });

  it('a new dashed frame elsewhere fails even when the old one is gone', () => {
    const r = classifyDashedEmptyFrames(
      [frame('src-ui/src/views/Other.css', '.other__empty')],
      [exception],
    );
    expect(r.unlisted.map((f: { snippet: string }) => f.snippet)).toEqual([
      '.other__empty',
    ]);
    // The exception no longer matches anything, so it must be removed too.
    expect(r.stale).toEqual([exception]);
  });

  it('a second frame in the pinned file but another selector is not covered', () => {
    const r = classifyDashedEmptyFrames(
      [
        frame(exception.file, exception.selector),
        frame(exception.file, '.project-page__another-empty'),
      ],
      [exception],
    );
    expect(r.unlisted.map((f: { snippet: string }) => f.snippet)).toEqual([
      '.project-page__another-empty',
    ]);
  });
});

describe('dashed empty-state frames', () => {
  const rule = (selector: string, body: string) => `${selector} {\n${body}\n}`;

  it('rejects a view that frames its own empty state with a dashed border', () => {
    const found = scanDashedEmptyFramesFile(
      'src-ui/src/views/X.css',
      [
        rule('.x__empty', '  border: 1px dashed var(--st-line);'),
        rule('.x__empty-card:hover', '  border-style: dashed;'),
        rule('.empty--compact', '  border: 2px dashed gray;'),
      ].join('\n'),
    );
    expect(found.map((f) => f.snippet)).toEqual([
      '.x__empty',
      '.x__empty-card:hover',
      '.empty--compact',
    ]);
  });

  it('names the line of the rule so the failure is actionable', () => {
    const [finding] = scanDashedEmptyFramesFile(
      'a.css',
      `.ok { color: red; }\n\n.x__empty {\n  border: 1px dashed red;\n}\n`,
    );
    expect(finding.line).toBe(3);
  });

  it('allows a dashed drop zone, a solid empty state and a comment about dashes', () => {
    expect(
      scanDashedEmptyFramesFile(
        'a.css',
        [
          rule('.x__dropzone', '  border: 1px dashed var(--st-line);'),
          rule('.x__empty', '  border: 1px solid var(--st-line);'),
          '/* .x__empty { border: 1px dashed red; } */',
          rule('.emptyish-name', '  border: 1px dashed red;'),
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('keeps the state family itself frame-free: the kit draws a dashed card and this stylesheet removes it', () => {
    const css = readFileSync(
      'src-ui/src/components/state/state-family.css',
      'utf8',
    );
    expect(scanDashedEmptyFramesFile('state-family.css', css)).toEqual([]);
    expect(css).toMatch(
      /\.empty\.empty--compact,\s*\.empty\.empty--prominent\s*\{[^}]*border:\s*0/,
    );
  });
});
