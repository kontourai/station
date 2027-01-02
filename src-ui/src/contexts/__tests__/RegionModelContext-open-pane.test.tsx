/** @vitest-environment jsdom */

/**
 * #2049: the two instance-keyed openers — `openPullRequestInRegion` and
 * `openFilePreviewInRegion` — through the real provider. What they own beyond
 * `openInRegion` is what this proves: the Project binding a refusal reports,
 * a pull request's identity being its id (so a second open is a reveal), and
 * a file preview's persisted state being written before the placement and
 * removed again when the model refuses.
 */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RegionSurfaceHost } from '../../__tests__/fixtures/RegionSurfaceHost';
import { InboxLinkedPullRequest } from '../../components/chat-dock/InboxLinkedPullRequest';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import {
  FILE_PREVIEW_PANE_STATE_STORAGE_PREFIX,
  readFilePreviewPaneState,
} from '../../workspace-panes/filePreviewPaneStateStorage';
import { KeyboardShortcutsProvider } from '../KeyboardShortcutsContext';
import { NavigationProvider } from '../NavigationContext';
import { RegionModelProvider, useRegionModel } from '../RegionModelContext';
import {
  useOpenFilePreviewInRegion,
  useOpenPullRequestInRegion,
} from '../useOpenInRegion';

const PR = {
  host: 'github.com',
  owner: 'kontourai',
  repository: 'station',
  ref: '2049',
};
const PR_ID = 'pr:github.com/kontourai/station#2049';
const PROJECT = { projectId: 'project-uuid', projectSlug: 'station' };

vi.mock('../ProjectsContext', () => ({
  useProjects: () => ({
    projects: [{ id: PROJECT.projectId, slug: PROJECT.projectSlug }],
  }),
}));

let model: ReturnType<typeof useRegionModel> | null = null;
/** The production openers a region-hosted pane reads, once a model is mounted. */
type RegionOpeners = {
  openPullRequest: NonNullable<ReturnType<typeof useOpenPullRequestInRegion>>;
  openFilePreview: NonNullable<ReturnType<typeof useOpenFilePreviewInRegion>>;
};
let panes: RegionOpeners | null = null;

function Probe() {
  const value = useRegionModel();
  const openPullRequest = useOpenPullRequestInRegion();
  const openFilePreview = useOpenFilePreviewInRegion();
  useEffect(() => {
    model = value;
    panes =
      openPullRequest && openFilePreview
        ? { openPullRequest, openFilePreview }
        : null;
  }, [value, openPullRequest, openFilePreview]);
  return null;
}

async function mount(innerWidth = 1024, children?: React.ReactNode) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: innerWidth,
  });
  render(
    <KeyboardShortcutsProvider>
      <NavigationProvider>
        <RegionModelProvider>
          <RegionSurfaceHost />
          <Probe />
          {children}
        </RegionModelProvider>
      </NavigationProvider>
    </KeyboardShortcutsProvider>,
  );
  await waitFor(() => expect(model).not.toBeNull());
  await waitFor(() => expect(panes).not.toBeNull());
}

function current() {
  if (!model || !panes) throw new Error('probe never rendered');
  return { model, panes };
}

/** The stored state of one held preview, read the way the pane reads it. */
function heldState(id: string) {
  const state = readFilePreviewPaneState(localStorage, id);
  if (!state) throw new Error(`no stored state for ${id}`);
  return state;
}

function previewStateKeys(): string[] {
  return Object.keys(localStorage).filter((key) =>
    key.startsWith(`${FILE_PREVIEW_PANE_STATE_STORAGE_PREFIX}:`),
  );
}

beforeEach(() => {
  model = null;
  panes = null;
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('opening an instance-keyed pane in a region (#2049)', () => {
  test.each(['keyboard', 'pointer'] as const)(
    '%s opens a linked PR beside Chat and closing returns to its row',
    async (input) => {
      await mount(
        1280,
        <div className="inbox-row">
          <button type="button" className="inbox-row__open">
            Linked chat
          </button>
          <InboxLinkedPullRequest
            projectSlug={PROJECT.projectSlug}
            links={[
              {
                provider: 'github',
                host: PR.host,
                repository: { owner: PR.owner, name: PR.repository },
                ref: PR.ref,
                source: 'explicit',
                observedAt: '2026-11-25T15:00:00Z',
                status: {
                  state: 'current',
                  title: 'Improve linked pull requests',
                  pullRequestState: 'OPEN',
                  checks: 'failing',
                },
              },
            ]}
          />
        </div>,
      );
      const user = userEvent.setup();
      const row = screen.getByRole('button', { name: 'Linked chat' });
      const chip = screen.getByRole('button', {
        name: 'Open pull request #2049 · Failing',
      });
      if (input === 'keyboard') {
        row.focus();
        await user.tab();
        expect(document.activeElement).toBe(chip);
        await user.keyboard('{Enter}');
      } else {
        await user.click(chip);
      }
      expect(current().model.regions.right.panes).toContain(PR_ID);
      act(() => {
        current().model.removePane('right', PR_ID);
      });
      expect(current().model.regions.right.panes).not.toContain(PR_ID);
      expect(document.activeElement).toBe(row);
    },
  );

  test('a pull request opens as a tab and a second open reveals the same one', async () => {
    await mount();
    const { panes: openers } = current();
    let outcome!: ReturnType<typeof openers.openPullRequest>;
    act(() => {
      outcome = openers.openPullRequest(PR, PROJECT.projectId, {
        region: 'right',
      });
    });
    expect(outcome).toEqual({
      ok: true,
      region: 'right',
      surfaceId: PR_ID,
      existing: false,
    });
    expect(current().model.regions.right.panes).toEqual([PR_ID]);
    expect(current().model.regions.right.occupant).toBe(PR_ID);
    expect(current().model.regions.right.visible).toBe(true);

    act(() => {
      outcome = current().panes.openPullRequest(
        // The same pull request spelled differently: one pane, revealed.
        { ...PR, host: 'GitHub.com', owner: 'Kontourai' },
        PROJECT.projectId,
      );
    });
    expect(outcome).toEqual({
      ok: true,
      region: 'right',
      surfaceId: PR_ID,
      existing: true,
    });
    expect(current().model.regions.right.panes).toEqual([PR_ID]);
  });

  test('without a project nothing is placed and the refusal says which', async () => {
    await mount();
    const before = current().model.regions;
    let pr: unknown;
    let preview: unknown;
    act(() => {
      pr = current().panes.openPullRequest(PR, null);
      preview = current().panes.openFilePreview({
        projectId: null,
        projectSlug: null,
        path: 'src/app.ts',
      });
    });
    expect(pr).toEqual({ ok: false, reason: 'unsupplied' });
    expect(preview).toEqual({ ok: false, reason: 'unsupplied' });
    // A refusal is not a state change: the arrangement keeps its identity and
    // nothing was written for a pane that never opened.
    expect(current().model.regions).toBe(before);
    expect(previewStateKeys()).toEqual([]);
  });

  test('a file preview writes its state, and a second click on the same file focuses that tab', async () => {
    await mount();
    let outcome: { ok: boolean } | undefined;
    act(() => {
      outcome = current().panes.openFilePreview(
        { ...PROJECT, path: 'src/app.ts' },
        { region: 'right' },
      );
    });
    expect(outcome).toMatchObject({ ok: true, region: 'right' });
    const placed = current().model.regions.right.panes;
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatch(/^file-preview:[0-9a-f]{32}$/);
    expect(previewStateKeys()).toHaveLength(1);

    act(() => {
      outcome = current().panes.openFilePreview({
        ...PROJECT,
        path: 'src/app.ts',
      });
    });
    // One nonce, one state record, one tab — the identity of a preview is the
    // file, even though its id is opaque.
    expect(outcome).toMatchObject({ existing: true, surfaceId: placed[0] });
    expect(current().model.regions.right.panes).toEqual(placed);
    expect(previewStateKeys()).toHaveLength(1);

    act(() => {
      current().panes.openFilePreview(
        { ...PROJECT, path: 'src/other.ts' },
        { region: 'right' },
      );
    });
    expect(current().model.regions.right.panes).toHaveLength(2);
    expect(previewStateKeys()).toHaveLength(2);
  });

  test('the same path in a session worktree and in the checkout are two previews (#2476)', async () => {
    await mount();
    act(() => {
      current().panes.openFilePreview(
        { ...PROJECT, path: 'src/app.ts' },
        { region: 'right' },
      );
    });
    act(() => {
      current().panes.openFilePreview(
        { ...PROJECT, path: 'src/app.ts', thread: 'thread-7' },
        { region: 'right' },
      );
    });
    const placed = current().model.regions.right.panes;
    expect(placed).toHaveLength(2);
    // The session is stored with the preview, so the pane reads its worktree.
    expect(placed.map((id) => heldState(id).thread)).toEqual([
      undefined,
      'thread-7',
    ]);
    act(() => {
      current().panes.openFilePreview({
        ...PROJECT,
        path: 'src/app.ts',
        thread: 'thread-7',
      });
    });
    expect(current().model.regions.right.panes).toEqual(placed);
  });

  test('a refused open leaves no preview state behind', async () => {
    // A split is refused on every device — and the state written a moment
    // earlier must not survive a click that placed nothing. (This used to
    // drive the refusal with a side region on a bottom-only device; since
    // the phone layer that open SUCCEEDS, over Chat, so it can no longer
    // stand in for a refusal. Still on a bottom-only width, so the phone
    // layer is proven not to swallow the refusal.)
    await mount(600);
    const before = current().model.regions;
    let outcome: unknown;
    act(() => {
      outcome = current().panes.openFilePreview(
        { ...PROJECT, path: 'src/app.ts' },
        { region: 'right', placement: 'split' },
      );
    });
    expect(outcome).toEqual({ ok: false, reason: 'unsupported-placement' });
    expect(current().model.regions).toBe(before);
    expect(previewStateKeys()).toEqual([]);
  });

  /**
   * Review M3. The dedupe matches on project and path only, so `#L400` on a
   * file already open at `#L5` reveals that tab — and before this it revealed
   * it still showing line 5, with nothing saying the requested line had been
   * dropped. Removing the range write reds the second assertion; writing it
   * unconditionally (clearing on a range-less open) reds the third; skipping
   * the rollback reds the fourth.
   */
  test('revealing a held preview carries a newly requested line range, keeps one with none requested, and rolls back a refusal', async () => {
    await mount();
    act(() => {
      current().panes.openFilePreview(
        { ...PROJECT, path: 'src/app.ts', lineRange: { start: 5, end: 5 } },
        { region: 'right' },
      );
    });
    const [held] = current().model.regions.right.panes as [string];
    expect(heldState(held).lineRange).toEqual({ start: 5, end: 5 });

    let outcome: { ok: boolean } | undefined;
    act(() => {
      outcome = current().panes.openFilePreview({
        ...PROJECT,
        path: 'src/app.ts',
        lineRange: { start: 400, end: 412 },
      });
    });
    expect(outcome).toMatchObject({ ok: true, existing: true });
    expect(current().model.regions.right.panes).toEqual([held]);
    expect(heldState(held).lineRange).toEqual({ start: 400, end: 412 });
    // `wrap` is the user's, not the opener's: a reveal must not reset it.
    expect(heldState(held).wrap).toBe(true);

    // An href with no line anchor names the file and says nothing about
    // lines, so it does not mean "forget the line".
    act(() => {
      current().panes.openFilePreview({ ...PROJECT, path: 'src/app.ts' });
    });
    expect(heldState(held).lineRange).toEqual({ start: 400, end: 412 });

    // A refused reveal leaves the stored range exactly as it was, the same
    // rule the mint path's rollback follows.
    act(() => {
      outcome = current().panes.openFilePreview(
        {
          ...PROJECT,
          path: 'src/app.ts',
          lineRange: { start: 900, end: 901 },
        },
        { placement: 'split' },
      );
    });
    expect(outcome).toEqual({ ok: false, reason: 'unsupported-placement' });
    expect(heldState(held).lineRange).toEqual({ start: 400, end: 412 });
  });
});
