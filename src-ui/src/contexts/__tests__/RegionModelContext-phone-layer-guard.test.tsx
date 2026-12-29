/** @vitest-environment jsdom */

/**
 * A phone layer's exits ask the unsaved-changes guards. The pull request
 * review pane keeps its typed comment in component state behind
 * `useUnsavedGuard`, and the layer's restore unmounts it; `dialog-history`'s
 * Back and the "‹ Chat" control are not route changes, so without this a
 * single Back discarded the draft. Driven with the REAL review panel (its own
 * guard registration) under the real provider, navigation store and history.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RegionSurfaceHost } from '../../__tests__/fixtures/RegionSurfaceHost';

vi.mock('@kontourai/station-sdk/pull-request-review', () => ({
  getPullRequestReview: async () => ({
    available: true,
    effectiveCapabilities: {
      list: true,
      detail: true,
      open: false,
      comment: true,
      approve: false,
      merge: false,
      autoMerge: false,
    },
    data: {
      pullRequest: {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'kontourai', name: 'station' },
        ref: '2049',
        nativeId: '2049',
        url: 'https://github.com/kontourai/station/pull/2049',
        title: 'Open panes over Chat',
        body: 'Body',
        state: 'open',
        author: { login: 'author' },
        sourceBranch: 'fix',
        targetBranch: 'main',
        commits: 1,
        reviewStatus: 'NONE',
        comments: 0,
        mergeability: 'mergeable',
      },
      headSha: 'a'.repeat(40),
      baseSha: 'b'.repeat(40),
      observedAt: '2026-09-10T00:00:00Z',
      diff: { state: 'unavailable', reason: 'Not supplied.' },
      discussion: [],
      discussionPartial: false,
    },
  }),
  mergeReviewedPullRequest: vi.fn(),
  submitPullRequestReview: vi.fn(),
}));
vi.mock('../ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'test',
    isCurrent: () => true,
  }),
}));
vi.mock('../ActiveChatsContext', () => ({
  activeChatsStore: { getSnapshot: () => ({}) },
  useActiveChatActions: () => ({
    getDraft: () => '',
    setDraft: () => {},
    updateChat: () => {},
  }),
}));

import { flushHistoryTraversals } from '../../__tests__/fixtures/history-traversals';
import { PullRequestReviewPanel } from '../../components/coding-layout/PullRequestReviewPanel';
import { DIALOG_HISTORY_KEY } from '../../components/dialog-history';
import { MOBILE_MEDIA_QUERY } from '../../hooks/useIsMobile';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { KeyboardShortcutsProvider } from '../KeyboardShortcutsContext';
import { NavigationProvider, useNavigation } from '../NavigationContext';
import { navigationStore } from '../navigation-store';
import { RegionModelProvider, useRegionModel } from '../RegionModelContext';
import { UnsavedGuardOwnerContext } from '../UnsavedGuardOwnerContext';
import { settledStorageSnapshot } from './paneRelationsHarness';

const PR = 'pr:github.com/kontourai/station#2049';
let model: ReturnType<typeof useRegionModel> | null = null;

function Probe() {
  const value = useRegionModel();
  const { navigate } = useNavigation();
  useEffect(() => {
    model = value;
  }, [value]);
  return (
    <button type="button" onClick={() => navigate('/automations')}>
      Automations
    </button>
  );
}

function current() {
  if (!model) throw new Error('probe never rendered');
  return model;
}

function onLayerEntry(): boolean {
  const marker = (window.history.state as Record<string, unknown> | null)?.[
    DIALOG_HISTORY_KEY
  ];
  return typeof marker === 'string' && marker.startsWith('phone-pane-layer:');
}

async function mountWithDraft(draft = 'Half-written review') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <RegionModelProvider>
            <RegionSurfaceHost />
            <Probe />
            {/* As the region host renders it: the pane's guards belong to
                its surface (`RegionPaneHost`'s `ownedByPane`). */}
            <UnsavedGuardOwnerContext.Provider value={PR}>
              <PullRequestReviewPanel
                target={{
                  provider: 'github',
                  host: 'github.com',
                  owner: 'kontourai',
                  repository: 'station',
                  ref: '2049',
                  project: 'station',
                }}
              />
            </UnsavedGuardOwnerContext.Provider>
          </RegionModelProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(current().regions.bottom.visible).toBe(true));
  act(() => {
    current().openSurfaceInRegion(PR);
  });
  await waitFor(() => expect(onLayerEntry()).toBe(true));
  const comment = (await screen.findByLabelText(
    'Comment',
  )) as HTMLTextAreaElement;
  if (draft) fireEvent.change(comment, { target: { value: draft } });
  return comment;
}

function expectLayerOpen() {
  expect(current().phoneLayer).toEqual({ region: 'bottom', surfaceId: PR });
  expect(current().regions.bottom).toMatchObject({
    occupant: PR,
    visible: true,
  });
}

beforeEach(() => {
  model = null;
  localStorage.clear();
  sessionStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  window.history.replaceState({}, '', '/?dock=open');
  navigationStore.navigate('/', { dock: 'open', maximize: null });
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 390,
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === MOBILE_MEDIA_QUERY || query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});

afterEach(async () => {
  cleanup();
  // Unmounting folds an open phone layer by travelling back. Let that Back
  // land before anything pushes history again: jsdom cancels a queued
  // traversal on the next `pushState`, which would leave the dialog-history
  // module waiting for it and every later layer in this file unpublished.
  await flushHistoryTraversals();
  vi.unstubAllGlobals();
  localStorage.clear();
  navigationStore.navigate('/', { dock: null, dockSlotPlacement: null });
});

describe('leaving a phone layer asks before discarding a review draft', () => {
  test.each(['Project', 'page'])(
    'selecting the current %s asks before closing a dirty phone pane',
    async (destination) => {
      if (destination === 'Project') navigationStore.setProject('station');
      else navigationStore.navigate('/automations', { dock: 'open' });
      const comment = await mountWithDraft();
      const location = window.location.href;
      const revisit = () => {
        if (destination === 'Project')
          act(() => navigationStore.setProject('station'));
        else
          fireEvent.click(screen.getByRole('button', { name: 'Automations' }));
      };

      revisit();
      await screen.findByRole('dialog', { name: /Unsaved Changes/ });
      expectLayerOpen();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(onLayerEntry()).toBe(true));
      expectLayerOpen();
      expect(comment.value).toBe('Half-written review');
      expect(window.location.href).toBe(location);

      revisit();
      await screen.findByRole('dialog', { name: /Unsaved Changes/ });
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(current().phoneLayer).toBeNull());
      expect(current().regions.bottom.occupant).toBe('chat');
    },
  );

  test.each(['replacement layer', 'new owner guard', 'caller withdrawn'])(
    'a pending explicit close is superseded by %s',
    async (change) => {
      const comment = await mountWithDraft();
      const afterClose = vi.fn();
      let admitted = true;
      let unregister = () => {};
      const newGuard = vi.fn();
      try {
        act(() => {
          void current().closePhoneLayer(afterClose, () => admitted);
        });
        await screen.findByRole('dialog', { name: /Unsaved Changes/ });
        act(() => {
          if (change === 'replacement layer')
            current().openSurfaceInRegion('workspace-agents');
          if (change === 'new owner guard')
            unregister = navigationStore.registerNavigationGuard(
              Symbol('new layer draft'),
              newGuard,
              PR,
            );
          if (change === 'caller withdrawn') admitted = false;
        });
        const arrangement = structuredClone(current().regions);
        const layer = current().readPhoneLayer();
        const before = await settledStorageSnapshot();
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
        await waitFor(() =>
          expect(
            screen.queryByRole('dialog', { name: /Unsaved Changes/ }),
          ).toBeNull(),
        );
        expect(current().readPhoneLayer()).toEqual(layer);
        expect(current().regions).toEqual(arrangement);
        expect(await settledStorageSnapshot()).toEqual(before);
        expect(comment.value).toBe('Half-written review');
        expect(afterClose).not.toHaveBeenCalled();
        expect(newGuard).not.toHaveBeenCalled();
      } finally {
        unregister();
      }
    },
  );

  test('Back asks; Cancel keeps the pane, its draft and a live history entry; Discard returns to Chat', async () => {
    const comment = await mountWithDraft();

    act(() => window.history.back());
    const dialog = await screen.findByRole('dialog', {
      name: /Unsaved Changes/,
    });
    expect(dialog).toBeTruthy();
    expectLayerOpen();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    expectLayerOpen();
    await waitFor(() => expect(current().regions.bottom.maximized).toBe(true));
    expect(comment.value).toBe('Half-written review');

    // The re-pushed entry is live: a second Back asks again.
    act(() => window.history.back());
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        maximized: false,
      }),
    );
    expect(current().phoneLayer).toBeNull();
  });

  // Delta review (browser-verified): Back dropped `?maximize` before the
  // prompt, so the pane shrank to the half sheet behind it while "‹ Chat"
  // kept it full screen. The layer stays as it was until the answer.
  test('while Back’s prompt is up the layer stays maximized, the same as for "‹ Chat"', async () => {
    await mountWithDraft();
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('maximize')).toBe(
        'true',
      ),
    );
    act(() => window.history.back());
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('maximize')).toBe(
        'true',
      ),
    );
    expectLayerOpen();
    expect(current().regions.bottom.maximized).toBe(true);
    expect(onLayerEntry()).toBe(true);
  });

  // Delta review LOW: with no layer entry while the prompt was up, a second
  // Back travelled to the page BEFORE the layer, and every cancelled Back
  // pushed another entry. A Back now always lands on the layer's own entry,
  // and repeated Back→Cancel leaves the history no longer than it was.
  test('repeated Back→Cancel neither grows the history nor leaves the layer’s page', async () => {
    window.history.replaceState(
      window.history.state,
      '',
      '/?dock=open&page=before',
    );
    window.history.pushState(window.history.state, '', '/?dock=open');
    await mountWithDraft();
    const length = window.history.length;
    for (let round = 0; round < 3; round += 1) {
      act(() => window.history.back());
      await screen.findByRole('dialog', { name: /Unsaved Changes/ });
      // A second Back while the prompt is up stays on the layer's page.
      act(() => window.history.back());
      await waitFor(() => expect(onLayerEntry()).toBe(true));
      expect(new URLSearchParams(window.location.search).get('page')).toBe(
        null,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', { name: /Unsaved Changes/ }),
        ).toBeNull(),
      );
      expectLayerOpen();
    }
    expect(window.history.length).toBeLessThanOrEqual(length);
  });

  // Round-4 review L3: a second Back while the prompt is up starts a new
  // decision, and the guard cancels the first. The superseded decision's
  // answer must change nothing — if it cleared the live decision, the second
  // Back would never reinstate the layer's entry, and Discard would have no
  // entry to travel back over.
  test('Back, Back, Discard: the superseded decision changes nothing, and Discard travels back over the one live entry', async () => {
    await mountWithDraft();
    act(() => window.history.back());
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    const marker = () =>
      (window.history.state as Record<string, unknown> | null)?.[
        DIALOG_HISTORY_KEY
      ];
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    const firstReinstated = marker();

    act(() => window.history.back());
    // The second decision reinstated its own entry: a new marker, live.
    await waitFor(() => {
      expect(onLayerEntry()).toBe(true);
      expect(marker()).not.toBe(firstReinstated);
    });
    expectLayerOpen();
    expect(current().regions.bottom.maximized).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(current().phoneLayer).toBeNull());
    expect(current().regions.bottom).toMatchObject({
      panes: ['chat'],
      occupant: 'chat',
    });
    // Travelled back over the reinstated entry rather than leaving it.
    await waitFor(() => expect(onLayerEntry()).toBe(false));
    expect(
      screen.queryByRole('dialog', { name: /Unsaved Changes/ }),
    ).toBeNull();
  });

  // Gap G2: leaving the layer asked EVERY registered guard app-wide, so an
  // unrelated dirty form elsewhere prompted — and decided — on Back and
  // "‹ Chat". Only the layer pane's own guards are asked now.
  test('an unrelated dirty guard elsewhere is not asked on Back or "‹ Chat"', async () => {
    const unrelated = vi.fn();
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dirty-settings-form'),
      unrelated,
    );
    try {
      await mountWithDraft('');
      act(() => window.history.back());
      await waitFor(() => expect(current().phoneLayer).toBeNull());
      expect(current().regions.bottom.occupant).toBe('chat');

      act(() => {
        current().openSurfaceInRegion(PR);
      });
      await waitFor(() => expect(onLayerEntry()).toBe(true));
      act(() => {
        void current().closePhoneLayer();
      });
      await waitFor(() => expect(current().phoneLayer).toBeNull());
      expect(unrelated).not.toHaveBeenCalled();
      expect(
        screen.queryByRole('dialog', { name: /Unsaved Changes/ }),
      ).toBeNull();
    } finally {
      unregister();
    }
  });

  // Gap G3: the layer's entry was re-pushed from an effect after the Back
  // that asked, so two history.back() calls in the same tick traversed the
  // entry before the layer too — leaving the conversation. The re-push is
  // synchronous in the popstate that asks, so the second Back lands on it.
  test('two history.back() calls in the same tick while the prompt is up stay on the layer', async () => {
    window.history.replaceState(
      window.history.state,
      '',
      '/?dock=open&page=before',
    );
    window.history.pushState(window.history.state, '', '/?dock=open');
    await mountWithDraft();
    act(() => window.history.back());
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    await waitFor(() => expect(onLayerEntry()).toBe(true));

    // The mechanism, observed deterministically: by the time the popstate
    // that asks has been handled, the layer's entry is already live again.
    // A second traversal queued in the same tick runs after this dispatch,
    // so it can only land on that entry. (jsdom happens to flush React's
    // effects between two queued traversals, so the double Back below
    // passes even with an effect-deferred re-push; this listener does not.)
    const liveAfterPopstate: boolean[] = [];
    const observe = () => liveAfterPopstate.push(onLayerEntry());
    window.addEventListener('popstate', observe);
    act(() => {
      window.history.back();
      window.history.back();
    });
    // Let both traversals land.
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    window.removeEventListener('popstate', observe);
    expect(liveAfterPopstate.length).toBeGreaterThan(0);
    expect(liveAfterPopstate.every(Boolean)).toBe(true);
    expect(new URLSearchParams(window.location.search).get('page')).toBe(null);
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    expectLayerOpen();
    expect(
      screen.getByRole('dialog', { name: /Unsaved Changes/ }),
    ).toBeTruthy();
  });

  // Delta review LOW: G1's record names the layer's LIVE entry, and a
  // cancelled Back replaces that entry (G3's synchronous re-push). The record
  // must follow it, or a reload on the new entry would not restore the
  // pre-layer dock state.
  test('after Back→Cancel the pre-layer record names the re-pushed entry', async () => {
    const record = () =>
      JSON.parse(
        sessionStorage.getItem('station.phoneLayer.preLayerDock.v1') ?? 'null',
      ) as { entry?: string } | null;
    const marker = () =>
      (window.history.state as Record<string, unknown> | null)?.[
        DIALOG_HISTORY_KEY
      ];
    await mountWithDraft();
    await waitFor(() => expect(record()?.entry).toBe(marker()));
    const firstEntry = record()?.entry;

    act(() => window.history.back());
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    expect(marker()).not.toBe(firstEntry);
    expect(record()?.entry).toBe(marker());
  });

  test('"‹ Chat" asks too; Cancel keeps the layer, Discard closes it', async () => {
    const comment = await mountWithDraft();

    act(() => {
      void current().closePhoneLayer();
    });
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: /Unsaved Changes/ }),
      ).toBeNull(),
    );
    expectLayerOpen();
    expect(onLayerEntry()).toBe(true);
    expect(comment.value).toBe('Half-written review');

    act(() => {
      void current().closePhoneLayer();
    });
    await screen.findByRole('dialog', { name: /Unsaved Changes/ });
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(current().phoneLayer).toBeNull());
    expect(current().regions.bottom.occupant).toBe('chat');
  });
});
