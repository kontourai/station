import { describe, expect, it } from 'vitest';
import {
  baselineGrowth,
  FILLER,
  inspectUiCopyStyle,
  JARGON,
  styleKinds,
  titleDuplicates,
} from '../ui-copy-style.mjs';

const kinds = (source: string, file = 'src-ui/src/View.tsx') =>
  inspectUiCopyStyle(file, source).map(({ kind }) => kind);

describe('UI copy style policy', () => {
  it('pins the retired vocabulary independently of the script', () => {
    // A literal list: deleting a word from JARGON must fail here, not pass
    // because a derived expectation shrank with it.
    expect(Object.keys(JARGON)).toEqual([
      'authority',
      'admitted',
      'projection',
      'receipt',
      'reconcile',
      'converge',
      'durable',
      're-anchor',
      'legacy',
      'interim',
      'canonical',
      'seam',
      'lease',
      'custody',
      'enrolled',
      'terminal state',
      'binding',
    ]);
    expect(FILLER).toHaveLength(9);
  });

  it('catches each jargon word in its common forms', () => {
    for (const [text, word] of [
      ['Station is the authority for this run.', 'authority'],
      ['An authoritative copy is kept.', 'authority'],
      ['The request was admitted.', 'admitted'],
      ['The projection is stale.', 'projection'],
      ['Open the receipt', 'receipt'],
      ['Receipts are kept for 30 days.', 'receipt'],
      ['Reconciling your changes', 'reconcile'],
      ['Reconciliation failed.', 'reconcile'],
      ['The devices converged.', 'converge'],
      ['Saved to durable history.', 'durable'],
      ['Re-anchored the view.', 're-anchor'],
      ['Legacy', 'legacy'],
      ['Interim search', 'interim'],
      ['The canonical copy', 'canonical'],
      ['Crossed a seam', 'seam'],
      ['The lease expired.', 'lease'],
      ['Chain of custody', 'custody'],
      ['Enrolled sources', 'enrolled'],
      ['Relay enrollment failed.', 'enrolled'],
      ['The run reached a terminal state.', 'terminal state'],
      ['The engine binding is unavailable.', 'binding'],
    ] as const) {
      expect(styleKinds(text), text).toContain(`jargon:${word}`);
    }
  });

  it('does not read "release", key bindings or near words as jargon', () => {
    for (const text of [
      'Download the release',
      'Released yesterday',
      'Keyboard binding',
      'Edit key bindings',
      'Shortcut binding saved',
      'Station admits it.',
      'Authorize this device',
      'Terminal',
      'Open a terminal',
      'Pleased to meet you',
      'Unlock your keychain, then try again.',
      'Hoops and loops',
    ]) {
      expect(styleKinds(text), text).toEqual([]);
    }
  });

  it('catches issue numbers, filler, not-just, ASCII ellipses, emoji and em-dash asides', () => {
    expect(styleKinds('Fixed in station#1234.')).toEqual(['issue-ref']);
    expect(styleKinds('Moved from archive#55.')).toEqual(['issue-ref']);
    expect(styleKinds('See #4690 for details.')).toEqual(['issue-ref']);
    expect(styleKinds('Background #000000')).toEqual([]);
    expect(styleKinds('Item #12')).toEqual([]);
    for (const text of [
      "Let's connect your engine",
      'Simply paste the key.',
      'A seamless handoff',
      'Effortlessly sync',
      'Oops, that failed.',
      'Whoops',
      'Supercharge your work',
      'Unlock the full workspace',
      'Please try again.',
      'Saved!',
      'Done! Next step',
    ]) {
      expect(styleKinds(text), text).toEqual(['filler']);
    }
    expect(styleKinds('if (a != b)')).toEqual([]);
    expect(styleKinds('color: red !important')).toEqual([]);
    expect(styleKinds('It is not just a chat.')).toEqual(['not-just']);
    expect(styleKinds('Not only fast')).toEqual(['not-just']);
    expect(styleKinds('Loading...')).toEqual(['ascii-ellipsis']);
    expect(styleKinds('Loading…')).toEqual([]);
    expect(styleKinds('🏆 Milestones')).toEqual(['emoji']);
    expect(styleKinds('Done ✔')).toEqual(['emoji']);
    for (const text of ['© Kontour', 'Station™', '← Back', '▶ Details', '✓'])
      expect(styleKinds(text), text).toEqual([]);
    expect(styleKinds('Saved — it syncs later')).toEqual(['em-dash']);
    expect(styleKinds('Saved—later')).toEqual([]);
    expect(styleKinds('2–4 devices')).toEqual([]);
  });

  it('reads copy from JSX text, copy attributes, accessible names, properties and literals', () => {
    expect(kinds('<p>Station reconciled the authority.</p>')).toEqual([
      'jargon:authority',
      'jargon:reconcile',
    ]);
    expect(kinds('<Badge>Legacy</Badge>')).toEqual(['jargon:legacy']);
    expect(kinds('<input placeholder="Search..." />')).toEqual([
      'ascii-ellipsis',
    ]);
    expect(kinds('<button aria-label="Open the receipt">x</button>')).toEqual([
      'jargon:receipt',
    ]);
    expect(kinds('<img alt="Durable history" />')).toEqual(['jargon:durable']);
    expect(kinds('<IconButton ariaLabel="Open the receipt" />')).toEqual([
      'jargon:receipt',
    ]);
    expect(kinds("const a = { 'aria-label': 'Legacy' };")).toEqual([
      'jargon:legacy',
    ]);
    expect(
      kinds("const a = { ariaLabel: busy ? 'Saving...' : 'Save' };"),
    ).toEqual(['ascii-ellipsis']);
    // Known gap, pinned so a change is deliberate: a single-word literal
    // outside copy slots is not read.
    expect(kinds("const label = 'Legacy';")).toEqual([]);
    expect(kinds("const steps = [{ label: 'Legacy' }];")).toEqual([
      'jargon:legacy',
    ]);
    expect(kinds("toast.error('The lease expired.');")).toEqual([
      'jargon:lease',
    ]);
    expect(kinds("throw new Error('Relay enrollment failed.');")).toEqual([
      'jargon:enrolled',
    ]);
    expect(kinds("<p>{busy ? 'Saving...' : 'Save'}</p>")).toEqual([
      'ascii-ellipsis',
    ]);
  });

  it('ignores comments, identifiers, class names, code, logs and styling', () => {
    for (const source of [
      '// Station reconciled the authority.\nconst x = <p>Saved.</p>;',
      '{/* legacy receipt projection */}<p>Saved.</p>',
      'const legacyAuthority = receiptProjection;',
      "const mode = 'legacy';",
      "type Kind = 'durable' | 'lease';",
      '<div className="legacy-receipt projection authority" />',
      '<p>Run <code>station reconcile --legacy</code></p>',
      '<pre>durable receipt...</pre>',
      '<kbd>Ctrl...</kbd>',
      "console.warn('legacy receipt reconciled...');",
      "logger.info('authority lease converged');",
      "if (kind === 'terminal state') go();",
      '<span data-state="legacy authority" />',
      "import x from 'legacy receipt';",
    ]) {
      expect(kinds(source), source).toEqual([]);
    }
  });

  it('flags a literal title that repeats its own visible text, and nothing else', () => {
    expect(
      titleDuplicates('src-ui/src/Z.tsx', '<button title="Save">Save</button>'),
    ).toEqual(['Save']);
    expect(
      titleDuplicates(
        'src-ui/src/Z.tsx',
        '<button title="Zoom in">\n  Zoom <strong>in</strong>\n</button>',
      ),
    ).toEqual(['Zoom in']);
    for (const source of [
      // Icon-only: the tooltip is the only hover hint for the name.
      '<IconButton title="Zoom in" aria-label="Zoom in" />',
      '<button title="Zoom in" aria-label="Zoom in"><ZoomIcon /></button>',
      '<button title="Zoom in"><ZoomIcon /></button>',
      '<button title="Zoom in (Ctrl +)">Zoom in</button>',
      '<button title={label}>{label}</button>',
      '<span title="">{name}</span>',
    ]) {
      expect(titleDuplicates('src-ui/src/Z.tsx', source), source).toEqual([]);
    }
    expect(
      kinds('<button title="Save">Save</button>').filter(
        (kind) => kind === 'title-dup',
      ),
    ).toHaveLength(1);
  });

  it('flags a status word prefix, an HTTP status and a shown slug', () => {
    expect(kinds('<p>{"Error: the engine stopped"}</p>')).toContain(
      'status-prefix',
    );
    expect(kinds("showToast('Warning: low disk');")).toContain('status-prefix');
    expect(kinds('<p>Error: {code}</p>')).toContain('status-prefix');
    expect(
      kinds('<p>Station answered HTTP 503 for this request.</p>'),
    ).toContain('http-status');
    expect(kinds('<span>built-in-coding</span>')).toContain('slug');
    expect(kinds('<Row title="github-token-binding" />')).toContain('slug');
  });

  it('leaves examples, ordinary hyphenated words and sentences alone', () => {
    for (const source of [
      '<input placeholder="my-agent-name" />',
      '<p>Read-only access</p>',
      '<p>A built-in layout</p>',
      '<p>The Errors tab lists Warnings</p>',
      '<p>Station answered with a server error.</p>',
    ]) {
      expect(
        kinds(source).filter((kind) =>
          ['status-prefix', 'http-status', 'slug'].includes(kind),
        ),
        source,
      ).toEqual([]);
    }
  });

  it('flags a two-part id on its own and a three-part id inside a sentence', () => {
    expect(kinds('<span>built-in</span>')).toContain('slug');
    expect(kinds('<p>Failure for built-in-coding</p>')).toContain('slug');
    expect(
      kinds('<p>Couldn’t load layouts for my-project-name.</p>'),
    ).toContain('slug');
  });

  it('leaves two-part compounds, paths and addresses inside a sentence alone', () => {
    for (const source of [
      '<p>A built-in layout needs no setup.</p>',
      '<p>Open the read-only view.</p>',
      '<p>See docs/getting-started-guide-intro for more.</p>',
      '<p>Write to owner@my-long-host-name.</p>',
    ]) {
      expect(
        kinds(source).filter((kind) => kind === 'slug'),
        source,
      ).toEqual([]);
    }
  });
});

describe('one phrase per read state (CONSISTENCY K)', () => {
  it('flags the four wordings of a failed read that "Couldn\'t load" replaces', () => {
    for (const text of [
      'Could not load projects',
      'Unable to load apps',
      'Failed to load the list',
      'Couldn\u2019t load notes',
    ])
      expect(styleKinds(text), text).toEqual(['load-variant']);
  });

  it('accepts the one phrase, a refresh that failed, and a load in the middle of an unrelated word', () => {
    for (const text of [
      "Couldn't load projects",
      "Couldn't refresh run history",
      'Upload a file',
      'Download failed',
    ])
      expect(styleKinds(text), text).toEqual([]);
  });

  it('flags the filler that tells the reader to do what Retry already offers', () => {
    expect(styleKinds('Try again in a moment.')).toEqual(['retry-filler']);
    expect(styleKinds('Not created. Try again in a moment.')).toEqual([
      'retry-filler',
    ]);
  });

  it('reads rendered strings only: JSX text, a copy attribute and a title prop', () => {
    expect(
      kinds(
        `export const A = () => <ErrorState title="Unable to load apps" description="Try again in a moment." />;`,
      ),
    ).toEqual(['load-variant', 'retry-filler']);
    // A log call and a comment are not copy.
    expect(
      kinds(
        `// Could not load the file\nconsole.error('Could not load the file');\nexport const A = () => null;`,
      ),
    ).toEqual([]);
  });
});

describe('rewriting the baseline', () => {
  const previous = { 'a.tsx': { filler: 2 }, 'b.tsx': { 'em-dash': 1 } };

  it('may tighten: fewer findings, or a file gone', () => {
    expect(baselineGrowth({ 'a.tsx': { filler: 1 } }, previous)).toEqual([]);
  });

  it('refuses a count that grows', () => {
    expect(baselineGrowth({ 'a.tsx': { filler: 3 } }, previous)).toEqual([
      { file: 'a.tsx', key: 'filler', added: 1 },
    ]);
  });

  it('refuses a new kind in a file, and a new file', () => {
    expect(
      baselineGrowth(
        { 'a.tsx': { filler: 2, emoji: 1 }, 'c.tsx': { filler: 1 } },
        previous,
      ).map((g) => `${g.file}:${g.key}`),
    ).toEqual(['a.tsx:emoji', 'c.tsx:filler']);
  });
});

describe('title case policy', () => {
  it('flags title-cased UI labels while accepting sentence case and product names', () => {
    expect(
      kinds(
        'const title = "Chat settings"; const view = <p>Connect to Claude Code or GitHub. Open Task. Choose a Project. Do Not Track. Chat inventory. Ask a Viewer. Ask a Contributor. Ask an Admin. Ask an Owner. Manage Viewers. Manage Contributors. Manage Admins. Manage Owners. Wi-Fi. Live Activities. Visual Studio. Google Drive. Press Enter to send. Press Esc to close. Shift+Return adds a line. Ctrl/Cmd+Return sends. Search Tasks. Recent Tasks. All Projects. Shared Projects. No Kontour destination is configured.</p>;',
      ).filter((kind) => kind === 'title-case'),
    ).toEqual([]);

    for (const label of [
      'Chat Settings',
      'Open Project Settings',
      'macOS Settings',
      'Claude Code Settings',
      'Session History',
      'Close Chat inventory',
      'Loading Chat inventory',
      'Workspace Pane',
      'Basis App',
      'Model Provider',
      'Whole Session',
      'Per-Model Breakdown',
      'Default Model:',
      'Choose a Model to continue.',
    ]) {
      expect(kinds(`<p>${label}</p>`), label).toContain('title-case');
    }
  });
});
