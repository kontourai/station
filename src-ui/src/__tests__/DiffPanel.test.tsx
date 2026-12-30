/**
 * @vitest-environment jsdom
 */

import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { installCodeViewViewport } from './helpers/code-view-viewport';

beforeAll(installCodeViewViewport);

let undrawnFiles: string[] = [];
let undrawnReasons: Record<string, string> = {};
let filesChanging = false;
let unnamedFiles = 0;
let readAt = 1;
let diffQueryResult: {
  data?: string;
  isLoading: boolean;
  error: { message: string } | null;
} = { data: '', isLoading: false, error: null };

/**
 * Mutable stand-in for the SDK's `useDiffCommentsQuery` return value. Tests
 * that reproduce archive#3159's comment paths mutate this between renders to
 * simulate a query refetch pushing fresh comment data into DiffPanel, the
 * same way TanStack Query would after a cache invalidation.
 */
let commentsQueryData: Array<{
  id: string;
  filePath: string;
  side: 'deletions' | 'additions';
  lineNumber: number;
  body: string;
  createdAt: string;
}> = [];

/** Records what `useCreateDiffCommentMutation`'s `mutate` was called with. */
let createCommentCalls: Array<{
  input: { filePath: string; side: string; lineNumber: number; body: string };
  onSuccess?: () => void;
}> = [];

/**
 * Records what `useDeleteDiffCommentMutation`'s `mutate` was called with, and
 * which project slug the hook was constructed for — the delete endpoint is
 * project-scoped, so a wired Delete that named the wrong project would delete
 * nothing while looking identical here (#2065).
 */
let deleteCommentCalls: Array<{ projectSlug: string; id: string }> = [];

let refetchCalls = 0;
/** What the toolbar's toggles asked the device-settings store to set. */
let deviceSettingCalls: Array<[string, unknown]> = [];

vi.mock('../contexts/DeviceSettingsContext', () => ({
  useDeviceSettings: () => ({ diffStyle: 'unified', diffWrap: true }),
  useDeviceSettingsActions: () => ({
    setDeviceSetting: (key: string, value: unknown) => {
      deviceSettingCalls.push([key, value]);
    },
  }),
}));

vi.mock('../components/coding-layout/TrackedFolder', () => ({
  TrackedFolder: () => 'Tracked from now on',
}));
const folder = vi.hoisted(() => ({ lastCommit: null as unknown }));
vi.mock('@kontourai/station-sdk', () => ({
  useGitStatusQuery: () => ({ data: { isRepo: true, ...folder } }),
  useCodingChangesQuery: () => ({
    data: {
      undrawn: undrawnFiles,
      undrawnReasons,
      unnamed: unnamedFiles,
      changing: filesChanging,
    },
    dataUpdatedAt: readAt,
  }),
  useCodingDiffQuery: () => ({
    ...diffQueryResult,
    refetch: () => {
      refetchCalls += 1;
    },
  }),
  useDiffCommentsQuery: () => ({ data: commentsQueryData }),
  useCreateDiffCommentMutation: () => ({
    mutate: (
      input: {
        filePath: string;
        side: string;
        lineNumber: number;
        body: string;
      },
      opts?: { onSuccess?: () => void },
    ) => {
      createCommentCalls.push({ input, onSuccess: opts?.onSuccess });
      opts?.onSuccess?.();
    },
    isPending: false,
  }),
  useDeleteDiffCommentMutation: (projectSlug: string) => ({
    mutate: (id: string) => deleteCommentCalls.push({ projectSlug, id }),
    isPending: false,
  }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://localhost:0' }),
}));

import { ConfirmedPerson } from '../components/coding-layout/__tests__/confirmed-person';
import {
  DiffPanel,
  LARGE_DIFF_COLLAPSE_THRESHOLD,
  ObservedDiffPanel,
} from '../components/coding-layout/DiffPanel';
import { parseDiffFiles } from '../components/coding-layout/diff-files';
import { forgetKeptTexts } from '../components/coding-layout/kept-text';
import { subscribeInteractiveWorkspacePerformanceMarks } from '../performance/interactive-workspace-performance-hooks';
import { PaneHeadSlotsContext } from '../workspace-panes/PaneHeadSlots';

const SAMPLE_PATCH = `diff --git a/foo.ts b/foo.ts
--- a/foo.ts
+++ b/foo.ts
@@ -1,3 +1,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const c = 4;
`;

// A second file with a different, independently-verifiable shape of changes
// (2 additions, 1 deletion) so multi-file total/per-file assertions aren't
// coincidentally right for the wrong reason.
const SECOND_FILE_PATCH = `diff --git a/bar.ts b/bar.ts
--- a/bar.ts
+++ b/bar.ts
@@ -1,2 +1,3 @@
-const x = 1;
+const x = 2;
+const y = 3;
 const z = 4;
`;

const MULTI_FILE_PATCH = `${SAMPLE_PATCH}${SECOND_FILE_PATCH}`;

// archive#3170 fixtures — real git diff shapes with zero hunks.
const PURE_RENAME_PATCH = `diff --git a/old-name.ts b/new-name.ts
similarity index 100%
rename from old-name.ts
rename to new-name.ts
`;

const COMBINED_PATCH = `diff --cc renamed draft.md
index 8a021a8,f31e3ab..0000000
--- a/renamed draft.md
+++ b/renamed draft.md
@@@ -1,1 -1,2 +1,6 @@@
++<<<<<<< HEAD
 +main text
++=======
+ topic for review
+ uncommitted topic edit
++>>>>>>> topic-proof
`;

const BINARY_PATCH = `diff --git a/image.png b/image.png
index 1234567..89abcde 100644
Binary files a/image.png and b/image.png differ
`;

// A pure file-mode change: no hunks, not a rename, no binary marker.
const MODE_ONLY_PATCH = `diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`;

// Synthetic: one file carrying both git's binary marker and a real hunk, so
// the rendered header must choose between the two readings.
const BINARY_MARKED_WITH_HUNKS_PATCH = `diff --git a/data.txt b/data.txt
Binary files a/data.txt and b/data.txt differ
--- a/data.txt
+++ b/data.txt
@@ -1 +1 @@
-old
+new
`;

/**
 * Builds a valid unified-diff hunk that replaces `lineCount` old lines with
 * `lineCount` new lines (no context), so the file's total changed lines
 * (additions + deletions) is exactly `2 * lineCount` — used to exercise the
 * default-collapse-above-threshold behavior deterministically.
 */
function buildLargeFilePatch(path: string, lineCount: number): string {
  const deletions = Array.from(
    { length: lineCount },
    (_, i) => `-old line ${i}`,
  ).join('\n');
  const additions = Array.from(
    { length: lineCount },
    (_, i) => `+new line ${i}`,
  ).join('\n');
  return `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,${lineCount} +1,${lineCount} @@
${deletions}
${additions}
`;
}

afterEach(() => {
  cleanup();
  forgetKeptTexts();
  refetchCalls = 0;
  deviceSettingCalls = [];
  diffQueryResult = { data: '', isLoading: false, error: null };
  undrawnFiles = [];
  undrawnReasons = {};
  filesChanging = false;
  commentsQueryData = [];
  createCommentCalls = [];
  deleteCommentCalls = [];
});

describe('DiffPanel', () => {
  test('the toolbar is counts and four named icon tools; no eyebrow repeats the pane name', () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.queryByText(/git diff/i)).toBeNull();
    const tools = [
      'Collapse all files',
      'Expand all files',
      'Split view',
      'Wrap lines',
    ].map((name) => screen.getByRole('button', { name }));
    for (const tool of tools) {
      // Icon-only, named and tooltipped: no visible words on the bar.
      expect(tool.textContent).toBe('');
      expect(tool.getAttribute('title')).toBeTruthy();
      expect(tool.querySelector('svg')).toBeTruthy();
    }
    // The two toggles say which way they are set; the two commands do not
    // pretend to be toggles.
    expect(tools[0].hasAttribute('aria-pressed')).toBe(false);
    expect(tools[1].hasAttribute('aria-pressed')).toBe(false);
    expect(tools[2].getAttribute('aria-pressed')).toBe('false');
    expect(tools[3].getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(tools[2]);
    expect(deviceSettingCalls).toContainEqual(['diffStyle', 'split']);
    fireEvent.click(tools[3]);
    expect(deviceSettingCalls).toContainEqual(['diffWrap', false]);
  });

  test('inside a host head the counts join the leading slot and the same four tools the trailing one; the pane draws no bar and leaves the host its own ⋯', () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    const leading = document.createElement('div');
    const trailing = document.createElement('div');
    document.body.append(leading, trailing);
    const takeHostActions = vi.fn();
    try {
      const view = render(
        <PaneHeadSlotsContext.Provider
          value={{
            leading,
            trailing,
            hostActions: [
              { key: 'remove', label: 'Remove pane', onSelect: () => {} },
            ],
            takeHostActions,
          }}
        >
          <DiffPanel workingDir="/repo" projectSlug="project" />
        </PaneHeadSlotsContext.Provider>,
      );
      expect(view.container.querySelector('.diff-panel__bar')).toBeNull();
      expect(view.container.querySelector('.diff-stat')).toBeNull();
      expect(leading.querySelector('.diff-stat')?.textContent).toMatch(
        /^1 file\+\d+−\d+$/,
      );
      const tools = [
        'Collapse all files',
        'Expand all files',
        'Split view',
        'Wrap lines',
      ].map((name) => within(trailing).getByRole('button', { name }));
      expect(
        trailing.querySelector('.diff-panel__tools--head')?.children.length,
      ).toBe(4);
      for (const tool of tools) {
        expect(tool.textContent).toBe('');
        expect(tool.getAttribute('title')).toBeTruthy();
        expect(tool.querySelector('svg')).toBeTruthy();
      }
      expect(tools[2].getAttribute('aria-pressed')).toBe('false');
      expect(tools[3].getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(tools[2]);
      expect(deviceSettingCalls).toContainEqual(['diffStyle', 'split']);
      // No overflow of its own: the host's Pop out / Remove pane stay in the
      // host's ⋯, so the pane must not claim them.
      expect(trailing.querySelector('[aria-haspopup]')).toBeNull();
      expect(takeHostActions).not.toHaveBeenCalled();
    } finally {
      cleanup();
      leading.remove();
      trailing.remove();
    }
  });

  test('an empty patch is one quiet line, and an error offers Retry', () => {
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByText('No changes').className).toContain(
      'diff-panel__note',
    );
    expect(screen.queryByRole('button', { name: 'Wrap lines' })).toBeNull();
    cleanup();
    diffQueryResult = {
      data: '',
      isLoading: false,
      error: { message: 'boom' },
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchCalls).toBe(1);
  });

  test('shows loading state', () => {
    diffQueryResult = { data: '', isLoading: true, error: null };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByLabelText('Loading diff')).toBeTruthy();
  });

  test('new files the patch leaves out are named, never read as no changes', () => {
    undrawnFiles = ['.env.local', 'b.png', 'c.png', 'film.mov'];
    undrawnReasons = {
      '.env.local': 'secret',
      'b.png': 'full',
      'c.png': 'full',
      'film.mov': 'large',
    };
    render(<DiffPanel projectSlug="p" workingDir="/tmp/repo" />);
    expect(
      screen.getByText('Not shown: .env.local, b.png and 2 more'),
    ).toBeTruthy();
    expect(screen.queryByText('No changes')).toBeNull();
    expect(screen.queryByText('May hold a secret')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const why = (words: string) =>
      screen.getByText(words).nextElementSibling?.textContent;
    expect(why('May hold a secret')).toBe('.env.local');
    expect(why('More than fits here')).toBe('b.png, c.png');
    expect(why('Too large to show')).toBe('film.mov');
  });

  test('an older host says no reasons: the names alone', () => {
    undrawnFiles = ['a.key'];
    render(<DiffPanel projectSlug="p" workingDir="/tmp/repo" />);
    expect(screen.getByText('Not shown: a.key')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
  });

  test('while an agent writes: one quiet line, and it reads again until nothing changes', () => {
    vi.useFakeTimers();
    try {
      filesChanging = true;
      diffQueryResult = { data: '', isLoading: false, error: null };
      const panel = () => <DiffPanel projectSlug="p" workingDir="/tmp/repo" />;
      const { rerender, unmount } = render(panel());
      expect(
        screen.getByText(/^Files changed while Station was reading/),
      ).toBeTruthy();
      // An empty patch is no "No changes" then.
      expect(screen.queryByText('No changes')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      const before = refetchCalls;
      const wait = () => act(() => vi.advanceTimersByTime(5_000));
      wait();
      expect(refetchCalls).toBe(before + 1);
      // One answer, one look; the next answer brings the next.
      wait();
      expect(refetchCalls).toBe(before + 1);
      readAt += 1;
      rerender(panel());
      wait();
      expect(refetchCalls).toBe(before + 2);
      readAt += 1;
      filesChanging = false;
      rerender(panel());
      wait();
      expect(refetchCalls).toBe(before + 2);
      readAt += 1;
      filesChanging = true;
      rerender(panel());
      unmount();
      wait();
      expect(refetchCalls).toBe(before + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('hidden, it does not read again until it is seen', () => {
    vi.useFakeTimers();
    let hidden = true;
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() =>
      hidden ? 'hidden' : 'visible',
    );
    try {
      filesChanging = true;
      render(<DiffPanel projectSlug="p" workingDir="/tmp/repo" />);
      const before = refetchCalls;
      act(() => vi.advanceTimersByTime(60_000));
      expect(refetchCalls).toBe(before);
      hidden = false;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      act(() => vi.advanceTimersByTime(5_000));
      expect(refetchCalls).toBe(before + 1);
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  test('says how many files have a name nobody can read', () => {
    unnamedFiles = 2;
    try {
      diffQueryResult = { data: '', isLoading: false, error: null };
      render(<DiffPanel projectSlug="p" workingDir="/tmp/repo" />);
      expect(
        screen.getByText('2 files have names Station can’t show.'),
      ).toBeTruthy();
      expect(screen.queryByText('No changes')).toBeNull();
    } finally {
      unnamedFiles = 0;
    }
  });

  test('a patch that cannot be drawn offers no Retry, which would meet the same limit', () => {
    diffQueryResult = {
      data: '',
      isLoading: false,
      error: new StationHttpError(400, 'more than 4 MiB', {
        code: 'patch-unavailable',
      }),
    };
    render(<DiffPanel projectSlug="p" workingDir="/tmp/repo" />);
    expect(screen.getByText(/^There is too much here to draw/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  test('a standalone jj workspace points to Terminal without offering Retry', () => {
    diffQueryResult = {
      isLoading: false,
      error: new StationHttpError(409, 'private diagnostic', {
        code: 'uses-jj',
      }),
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByRole('status').textContent).toContain(
      'run jj status or jj diff in Terminal',
    );
    expect(screen.queryByText('No changes')).toBeNull();
    expect(screen.queryByText(/private diagnostic/)).toBeNull();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  test('another conflict mentioning jj still offers Retry', () => {
    diffQueryResult = {
      isLoading: false,
      error: new StationHttpError(409, 'This workspace uses jj.'),
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy();
    expect(screen.queryByText('jj diff')).toBeNull();
  });

  test('shows query errors', () => {
    diffQueryResult = {
      data: '',
      isLoading: false,
      error: { message: 'boom' },
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('boom')).toBeNull();
  });

  test('right after tracking started it says what comes, not "No changes"', () => {
    folder.lastCommit = { message: 'Starting point', author: 'Station' };
    try {
      diffQueryResult = { data: '', isLoading: false, error: null };
      render(<DiffPanel workingDir="/w" projectSlug="acme" />);
      expect(screen.getByText('Tracked from now on')).toBeTruthy();
    } finally {
      folder.lastCommit = null;
    }
  });

  test('shows "No changes" for an empty patch', () => {
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByText('No changes')).toBeTruthy();
  });

  test('mounts Coding Diff hunks without enabling the turn review gutter', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    const { container } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );

    const diffContainer = await waitFor(() => {
      const element = container.querySelector('diffs-container');
      expect(element?.shadowRoot).toBeTruthy();
      return element as HTMLElement;
    });

    // Exercise the real @pierre/diffs custom element. Header portals and the
    // gutter live in light DOM, while parsed hunk lines mount in shadow DOM.
    await waitFor(() => {
      const rendered = diffContainer.shadowRoot?.textContent ?? '';
      expect(rendered).toContain('const b = 2');
      expect(rendered).toContain('const b = 3');
    });
    const line = diffContainer.shadowRoot?.querySelector(
      '[data-line-type="change-addition"][data-line]',
    );
    if (!line) throw new Error('Expected an added line in the rendered diff');
    const pointerMove = new MouseEvent('pointermove', {
      bubbles: true,
      composed: true,
    });
    Object.defineProperty(pointerMove, 'pointerType', { value: 'mouse' });
    fireEvent(line, pointerMove);
    expect(
      diffContainer.shadowRoot?.querySelector('[data-gutter-utility-slot]'),
    ).toBeNull();
    expect(screen.queryByText('Comment on a line')).toBeNull();
  });

  test('opens a new turn comment from the keyboard line picker', async () => {
    render(
      <ObservedDiffPanel
        diff={SAMPLE_PATCH}
        observationKey="turn-review"
        turnReview={{
          comments: [],
          renderLine: (anchor, comments, open) =>
            open && (
              <textarea
                aria-label={`Comment on ${anchor.filePath} ${anchor.side} line ${anchor.lineNumber}`}
                defaultValue={comments[0]?.body}
              />
            ),
        }}
      />,
    );
    fireEvent.click(screen.getByText('Comment on a line'));
    const picker = screen.getByRole('combobox', { name: 'Patch line' });
    fireEvent.change(picker, { target: { value: '0:additions:2' } });
    expect(
      await screen.findByRole('textbox', {
        name: 'Comment on foo.ts additions line 2',
      }),
    ).toBeTruthy();
  });

  test('paints the real diff from Station variables, not literal theme pigments', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    const { container } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );
    const diffContainer = await waitFor(() => {
      const element = container.querySelector('diffs-container');
      expect(element?.shadowRoot).toBeTruthy();
      return element as HTMLElement;
    });
    // The surface, the change tones and the token colours all reach the
    // shadow root as var() references, so a palette or light/dark change on
    // <html> restyles the mounted diff through inheritance.
    await waitFor(() => {
      const html = diffContainer.shadowRoot?.innerHTML ?? '';
      expect(html).toContain('var(--diff-background)');
      expect(html).toContain('var(--diff-addition)');
      expect(html).toContain('var(--diff-deletion)');
      expect(html).toContain('color:var(--syntax-keyword)');
    });
    const html = diffContainer.shadowRoot?.innerHTML ?? '';
    // pierre-dark's surface and keyword pigments are gone.
    expect(html).not.toContain('#0a0a0a');
    expect(html).not.toMatch(/style="[^"]*color:#[0-9a-f]{6}/i);
  }, 30_000);

  test('marks the actual parsed diff layout commit without exposing patch content', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    const marks: unknown[] = [];
    const unsubscribe = subscribeInteractiveWorkspacePerformanceMarks((event) =>
      marks.push(event),
    );
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    await waitFor(() =>
      expect(marks).toEqual(
        expect.arrayContaining([
          {
            kind: 'diff-commit',
            mark: {
              workingDir: '/repo',
              patchBytes: new TextEncoder().encode(SAMPLE_PATCH).byteLength,
              fileCount: 1,
              committedEpochMs: expect.any(Number),
            },
          },
        ]),
      ),
    );
    expect(
      document.querySelector(
        '[data-station-performance-surface="worktree-diff"]',
      ),
    ).toBeTruthy();
    expect(JSON.stringify(marks)).not.toContain('const b = 3');
    unsubscribe();
  });
});

describe('DiffPanel change counts (rendered, station#3104)', () => {
  test('per-file and total counts render without expanding anything', () => {
    diffQueryResult = {
      data: MULTI_FILE_PATCH,
      isLoading: false,
      error: null,
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);

    // Panel-level total: 2 files, +3 additions, -2 deletions.
    expect(screen.getByText('2 files')).toBeTruthy();
    expect(screen.getByText('+3')).toBeTruthy();
    expect(screen.getByText('−2')).toBeTruthy();

    // Per-file counts for both files, present even though nothing was
    // clicked/expanded — foo.ts (+1/-1) and bar.ts (+2/-1).
    expect(screen.getAllByText('+1').length).toBeGreaterThan(0);
    expect(screen.getAllByText('+2').length).toBeGreaterThan(0);
    expect(screen.getAllByText('−1').length).toBeGreaterThan(0);
  });
});

describe('DiffPanel change counts — hunkless files (station#3170)', () => {
  // Scoped to the PER-FILE header-metadata slot (`.diff-file-stat`), not the
  // panel-level total bar (`.diff-stat`) — the total legitimately sums to
  // +0/−0 across an all-rename/all-binary diff (an accurate aggregate over
  // zero changed lines), which is a different claim than the per-file
  // header's "nothing changed" the issue is about.
  function perFileStatText(container: HTMLElement): string[] {
    return Array.from(container.querySelectorAll('.diff-file-stat')).map(
      (el) => el.textContent ?? '',
    );
  }

  test('a worktree conflict is separate from real changes and renames until resolved', () => {
    diffQueryResult = {
      data: SAMPLE_PATCH + COMBINED_PATCH + PURE_RENAME_PATCH,
      isLoading: false,
      error: null,
    };
    const { container, rerender } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );
    expect(screen.getByText('3 files')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Collapse renamed draft.md' }),
    ).toBeTruthy();
    expect(perFileStatText(container)).toEqual([
      '+1−1',
      'conflicted',
      'renamed',
    ]);
    expect(container.querySelector('.diff-stat__additions')).toBeNull();

    diffQueryResult.data = SAMPLE_PATCH + PURE_RENAME_PATCH;
    rerender(<DiffPanel workingDir="/repo" projectSlug="project" />);
    expect(screen.getByText('2 files')).toBeTruthy();
    expect(perFileStatText(container)).toEqual(['+1−1', 'renamed']);
    expect(container.querySelector('.diff-stat__additions')?.textContent).toBe(
      '+1',
    );
  });

  test('a combined historical patch makes no claim about current conflicts', () => {
    const { container } = render(
      <ObservedDiffPanel
        diff={COMBINED_PATCH.replace('--cc', '--combined')}
        observationKey="merge"
      />,
    );
    expect(perFileStatText(container)).toEqual(['combined']);
  });

  test('a pure rename does not display +0 −0', () => {
    diffQueryResult = {
      data: PURE_RENAME_PATCH,
      isLoading: false,
      error: null,
    };
    const { container } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );
    const stats = perFileStatText(container);
    expect(stats).toEqual(['renamed']);
    expect(stats.some((s) => s.includes('+0'))).toBe(false);
    expect(stats.some((s) => s.includes('−0'))).toBe(false);
  });

  test('a binary file does not display +0 −0', () => {
    diffQueryResult = { data: BINARY_PATCH, isLoading: false, error: null };
    const { container } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );
    const stats = perFileStatText(container);
    expect(stats).toEqual(['binary']);
    expect(stats.some((s) => s.includes('+0'))).toBe(false);
    expect(stats.some((s) => s.includes('−0'))).toBe(false);
  });

  test('a hunkless file that is neither a rename nor binary says so, not 0/0', () => {
    // A pure file-mode change: no hunks, a `change` type, no binary marker.
    diffQueryResult = { data: MODE_ONLY_PATCH, isLoading: false, error: null };
    const { container } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );
    expect(perFileStatText(container)).toEqual(['—']);
  });

  test('real hunk content beats a binary marker for the same file', () => {
    diffQueryResult = {
      data: BINARY_MARKED_WITH_HUNKS_PATCH,
      isLoading: false,
      error: null,
    };
    const { container } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );
    const [stat] = perFileStatText(container);
    expect(stat).toContain('+1');
    expect(stat).toContain('−1');
    expect(stat).not.toContain('binary');
  });

  test('files with hunks are unchanged — still render numeric +/− counts', () => {
    diffQueryResult = {
      data: `${SAMPLE_PATCH}${PURE_RENAME_PATCH}`,
      isLoading: false,
      error: null,
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);
    // foo.ts (has hunks) still shows its numeric stat...
    expect(screen.getAllByText('+1').length).toBeGreaterThan(0);
    expect(screen.getAllByText('−1').length).toBeGreaterThan(0);
    //...while the hunkless rename in the same diff shows its kind, not 0/0.
    expect(screen.getByText('renamed')).toBeTruthy();
  });
});

describe('what the diff view may keep between two patches', () => {
  const keyOf = (patch: string, index = 0) =>
    parseDiffFiles(patch)[index]!.cacheKey;

  test('a file that takes the place of a committed one is drawn anew', () => {
    const both = `${SAMPLE_PATCH}${SECOND_FILE_PATCH}`;
    // Commit foo.ts: bar.ts is now first, where foo.ts was drawn.
    expect(keyOf(SECOND_FILE_PATCH)).not.toBe(keyOf(both));
    expect(keyOf(both)).toBe(keyOf(both));
  });

  test('the same file with other contents is drawn anew', () => {
    expect(keyOf(SAMPLE_PATCH.replace('b = 3', 'b = 4'))).not.toBe(
      keyOf(SAMPLE_PATCH),
    );
  });
});

describe('DiffPanel collapse/expand (station#3104)', () => {
  test('collapse-all and expand-all work, and per-file state survives a re-render', () => {
    diffQueryResult = {
      data: MULTI_FILE_PATCH,
      isLoading: false,
      error: null,
    };
    const { rerender } = render(
      <DiffPanel workingDir="/repo" projectSlug="project" />,
    );

    // Per-file toggles are named after the file ("Collapse foo.ts"), distinct
    // from the "Collapse all files"/"Expand all files" toolbar buttons.
    const perFileToggleName = /^(Collapse|Expand) \S+\.ts$/;
    const toggles = screen.getAllByRole('button', { name: perFileToggleName });
    // Two per-file collapse toggles, both start expanded (small diffs, under
    // the default-collapse threshold).
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) {
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    }

    fireEvent.click(screen.getByRole('button', { name: 'Collapse all files' }));
    for (const toggle of screen.getAllByRole('button', {
      name: perFileToggleName,
    })) {
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    }

    // Re-render with the same props (no state reset) — per-file collapse
    // state must survive, not fall back to the size-based default.
    rerender(<DiffPanel workingDir="/repo" projectSlug="project" />);
    for (const toggle of screen.getAllByRole('button', {
      name: perFileToggleName,
    })) {
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
    }

    fireEvent.click(screen.getByRole('button', { name: 'Expand all files' }));
    for (const toggle of screen.getAllByRole('button', {
      name: perFileToggleName,
    })) {
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    }
  });

  test('toggling a single file collapse is keyboard-reachable and exposes aria-expanded', () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);

    const toggle = screen.getByRole('button', {
      name: 'Collapse foo.ts',
    }) as HTMLButtonElement;
    expect(toggle.type).toBe('button');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.focus();
    expect(document.activeElement).toBe(toggle);
    fireEvent.keyDown(toggle, { key: 'Enter' });
    // Browsers dispatch click for Enter/Space on native buttons; jsdom does
    // not, so simulate the resulting click directly (matches the pattern
    // used for ToolCallDisplay's disclosure toggle).
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Expand foo.ts' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Expand foo.ts' }));
    expect(
      screen
        .getByRole('button', { name: 'Collapse foo.ts' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  test('a file above the size threshold collapses by default and still shows its counts', () => {
    // Comfortably over LARGE_DIFF_COLLAPSE_THRESHOLD (2 * lineCount changed
    // lines) so this isn't a boundary-fragile fixture.
    const lineCount = Math.ceil(LARGE_DIFF_COLLAPSE_THRESHOLD / 2) + 50;
    const bigPatch = buildLargeFilePatch('big.ts', lineCount);
    diffQueryResult = {
      data: `${bigPatch}${SECOND_FILE_PATCH}`,
      isLoading: false,
      error: null,
    };
    render(<DiffPanel workingDir="/repo" projectSlug="project" />);

    const bigToggle = screen.getByRole('button', { name: 'Expand big.ts' });
    expect(bigToggle.getAttribute('aria-expanded')).toBe('false');
    // The small file (well under threshold) stays expanded by default.
    expect(
      screen
        .getByRole('button', { name: 'Collapse bar.ts' })
        .getAttribute('aria-expanded'),
    ).toBe('true');

    // Collapsed does not mean invisible: its counts are still on screen.
    const bigHeader = bigToggle.closest('diffs-container') ?? document.body;
    expect(
      within(bigHeader as HTMLElement).getByText(`+${lineCount}`),
    ).toBeTruthy();
    expect(
      within(bigHeader as HTMLElement).getByText(`−${lineCount}`),
    ).toBeTruthy();
  });
});

// archive#3159: @pierre/diffs' controlled CodeView withholds a per-item
// update entirely (annotations, header content) when `item.version` is
// unchanged (see CodeView.js's syncItemRecord, and the two further
// version-keyed dedupe checks upstream of it — areSlotSnapshotsEqual and
// areManagedSnapshotsEqual — that gate the exact same field before a
// controlled update ever reaches React). #3104 introduced a shared
// `itemsRevisionRef` bumped on every genuine `items` recompute; since
// `commentsByFile` and `composer` are both dependencies of that same
// `items` useMemo, any comment-path state change already recomputes
// `items` and gets a fresh version. These tests drive that seam
// end-to-end through the real @pierre/diffs CodeView (not a mock) to
// prove each comment path actually re-renders, rather than reasoning
// from the library source.
describe('DiffPanel inline comments after first render (station#3159)', () => {
  test('local and provider threads show relative time with the original stamp in a tooltip', async () => {
    const createdAt = '2026-06-28T12:00:00.000Z';
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-06-28T12:02:00.000Z'));
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    commentsQueryData = [
      {
        id: 'local',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'The local note',
        createdAt,
      },
    ];
    const expectStamp = (thread: Element) => {
      const stamp = thread.querySelector('time');
      expect(stamp?.textContent).toBe('2m');
      expect(stamp?.getAttribute('datetime')).toBe(createdAt);
      expect(stamp?.getAttribute('title')).toContain('2026');
    };
    try {
      const local = render(<DiffPanel workingDir="/repo" projectSlug="proj" />);
      expectStamp(
        (await screen.findByText('The local note')).closest('.diff-comment')!,
      );
      local.unmount();

      render(
        <ObservedDiffPanel
          diff={SAMPLE_PATCH}
          observationKey="pull-review"
          providerComments={[
            {
              id: 'provider',
              author: 'Reviewer',
              body: 'The provider note',
              createdAt,
              path: 'foo.ts',
              side: 'additions',
              subject: 'line',
              line: 2,
            },
          ]}
        />,
      );
      const provider = (
        await screen.findByText('The provider note')
      ).closest<HTMLElement>('.diff-comment')!;
      expectStamp(provider);
      expect(within(provider).getByText('Reviewer')).toBeTruthy();
      expect(
        within(provider).queryByRole('button', { name: 'Delete comment' }),
      ).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  test('a comment that arrives from a refetch after first render is rendered', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    commentsQueryData = [];
    const { rerender } = render(
      <DiffPanel workingDir="/repo" projectSlug="proj" />,
    );

    await waitFor(() =>
      expect(customElements.get('diffs-container')).toBeTruthy(),
    );
    expect(screen.queryByText('Hello from refetch')).toBeNull();

    // Simulate a TanStack Query refetch landing new data — same props,
    // only the (mocked) query's returned data changed, exactly like a real
    // cache update would re-render DiffPanel with a new `comments` array.
    commentsQueryData = [
      {
        id: 'c1',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'Hello from refetch',
        createdAt: new Date().toISOString(),
      },
    ];
    rerender(<DiffPanel workingDir="/repo" projectSlug="proj" />);

    await waitFor(() =>
      expect(screen.getByText('Hello from refetch')).toBeTruthy(),
    );
  });

  /**
   * #2065: deleting a diff comment was also reachable from the global review
   * queue, which this slice retires. The diff pane's own Delete is where the
   * action now lives, so the WIRING — not just `DiffCommentThread`'s
   * presentational `onDelete` callback, which `DiffCommentThread.test.tsx`
   * already covers — has to be pinned here, in the caller that owns the
   * project-scoped mutation.
   */
  test('the diff pane deletes the comment its own Delete names, in its own Project', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    // Two comments on one line: deleting "the first one" would pass against a
    // single-comment fixture whether or not the id is threaded through.
    commentsQueryData = [
      {
        id: 'c1',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'First comment',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'c2',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'Second comment',
        createdAt: new Date().toISOString(),
      },
    ];
    render(<DiffPanel workingDir="/repo" projectSlug="proj" />);

    const secondComment = await waitFor(() => {
      const body = screen.getByText('Second comment');
      const container = body.closest('.diff-comment');
      if (!container) throw new Error('comment container not rendered');
      return container as HTMLElement;
    });

    fireEvent.click(
      within(secondComment).getByRole('button', { name: 'Delete comment' }),
    );

    expect(deleteCommentCalls).toEqual([{ projectSlug: 'proj', id: 'c2' }]);
  });

  test('opening the composer after initial render shows the composer form', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    commentsQueryData = [
      {
        id: 'c1',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'Existing comment',
        createdAt: new Date().toISOString(),
      },
    ];
    render(<DiffPanel workingDir="/repo" projectSlug="proj" />);

    const replyButton = await waitFor(() =>
      screen.getByRole('button', { name: 'Reply' }),
    );
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();

    fireEvent.click(replyButton);

    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Comment' })).toBeTruthy(),
    );
  });

  test('closing the composer after opening it hides the composer form again', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    commentsQueryData = [
      {
        id: 'c1',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'Existing comment',
        createdAt: new Date().toISOString(),
      },
    ];
    render(<DiffPanel workingDir="/repo" projectSlug="proj" />);

    const replyButton = await waitFor(() =>
      screen.getByRole('button', { name: 'Reply' }),
    );
    fireEvent.click(replyButton);
    const textarea = await waitFor(() =>
      screen.getByRole('textbox', { name: 'Comment' }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reply' })).toBeTruthy(),
    );
    expect(textarea.isConnected).toBe(false);
  });

  test('an unfinished comment waits at its line while the panel is away, for its own folder only', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    commentsQueryData = [
      {
        id: 'c1',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'Existing comment',
        createdAt: new Date().toISOString(),
      },
    ];
    const first = render(<DiffPanel workingDir="/repo" projectSlug="proj" />, {
      wrapper: ConfirmedPerson,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Reply' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Comment' }), {
      target: { value: 'Half a thought' },
    });
    first.unmount();

    const copy = render(<DiffPanel workingDir="/copy" projectSlug="proj" />, {
      wrapper: ConfirmedPerson,
    });
    await screen.findByRole('button', { name: 'Reply' });
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();
    copy.unmount();

    render(<DiffPanel workingDir="/repo" projectSlug="proj" />, {
      wrapper: ConfirmedPerson,
    });
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', {
      name: 'Comment',
    });
    expect(field.value).toBe('Half a thought');
    // Cancel is the person's own no: nothing comes back after it.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reply' }));
    expect(
      (
        await screen.findByRole<HTMLTextAreaElement>('textbox', {
          name: 'Comment',
        })
      ).value,
    ).toBe('');
  });

  test('posting a comment closes the composer, and the synced comment renders once the query updates', async () => {
    diffQueryResult = { data: SAMPLE_PATCH, isLoading: false, error: null };
    commentsQueryData = [
      {
        id: 'c1',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'Existing comment',
        createdAt: new Date().toISOString(),
      },
    ];
    const { rerender } = render(
      <DiffPanel workingDir="/repo" projectSlug="proj" />,
    );

    const replyButton = await waitFor(() =>
      screen.getByRole('button', { name: 'Reply' }),
    );
    fireEvent.click(replyButton);
    const textarea = await waitFor(() =>
      screen.getByRole('textbox', { name: 'Comment' }),
    );
    fireEvent.change(textarea, { target: { value: 'A brand new reply' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));

    // The mutation's onSuccess fires synchronously in this mock (matching
    // DiffPanel's real onSuccess:  => setComposer(null)) — the composer
    // must close even though the comments list hasn't "synced" yet.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reply' })).toBeTruthy(),
    );
    expect(screen.queryByRole('textbox', { name: 'Comment' })).toBeNull();
    expect(createCommentCalls).toHaveLength(1);
    expect(createCommentCalls[0]?.input).toEqual({
      filePath: 'foo.ts',
      side: 'additions',
      lineNumber: 2,
      body: 'A brand new reply',
    });

    // Now simulate the query cache actually syncing the newly-created
    // comment in (a real invalidateQueries refetch) — composer state and
    // comment data both changed since first render, exercising both
    // `items` dependencies (`composer`, `commentsByFile`) through the same
    // version bump at once.
    commentsQueryData = [
      ...commentsQueryData,
      {
        id: 'c2',
        filePath: 'foo.ts',
        side: 'additions',
        lineNumber: 2,
        body: 'A brand new reply',
        createdAt: new Date().toISOString(),
      },
    ];
    rerender(<DiffPanel workingDir="/repo" projectSlug="proj" />);

    await waitFor(() =>
      expect(screen.getByText('A brand new reply')).toBeTruthy(),
    );
  });
});
