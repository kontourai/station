/** @vitest-environment jsdom */

/**
 * The phone layer through the real provider, navigation store and history:
 * on a phone (coarse pointer, 390px), a pane opened with no region — or with
 * a side region the fold does not offer — opens OVER Chat as a selected,
 * maximized tab of Chat's region, pushes one history entry, and Back (the
 * device's, or `closePhoneLayer`) returns to Chat with the region restored
 * and the minted tab removed. The pure rules are
 * `region-model-phone-layer.test.ts`; the "‹ Chat" control's wiring is
 * `RegionPaneHost.phoneLayer.test.tsx`; the chat link that starts it is the
 * last describe here.
 */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  entryState,
  flushHistoryTraversals,
  reportHistoryPositions,
} from '../../__tests__/fixtures/history-traversals';
import { RegionSurfaceHost } from '../../__tests__/fixtures/RegionSurfaceHost';
import { useChatDockOverlays } from '../../components/chat-dock/useChatDockOverlays';
import {
  DIALOG_HISTORY_KEY,
  registerDialogHistory,
} from '../../components/dialog-history';
import { MOBILE_MEDIA_QUERY } from '../../hooks/useIsMobile';
import { useSectionNavigation } from '../../hooks/useSectionNavigation';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { toRegionArrangementRecord } from '../../regions/region-arrangement-record';
import { KeyboardShortcutsProvider } from '../KeyboardShortcutsContext';
import { NavigationProvider, useNavigation } from '../NavigationContext';
import {
  isTranscriptChatLinkEntry,
  navigationEntryIndex,
  navigationStore,
  readerNavigationEntryIndex,
} from '../navigation-store';
import { RegionModelProvider, useRegionModel } from '../RegionModelContext';

// The anchor reads a pull request's forge state through the SDK; the link
// test below only needs it to answer "nothing known".
vi.mock('@kontourai/station-sdk', () => ({
  usePullRequestContextQuery: () => ({ data: undefined }),
}));

import { ChatMarkdownAnchor } from '../../components/chat/ChatMarkdownAnchor';
import { MarkdownLinkContext } from '../../components/chat/MarkdownLinkContext';

const PR = 'pr:github.com/kontourai/station#2049';
const OTHER_PR = 'pr:github.com/kontourai/station#2050';

let model: ReturnType<typeof useRegionModel> | null = null;

function Probe() {
  const value = useRegionModel();
  useEffect(() => {
    model = value;
  }, [value]);
  return null;
}

function current() {
  if (!model) throw new Error('probe never rendered');
  return model;
}

function stubDevice({ phone }: { phone: boolean }) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: phone ? 390 : 1024,
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches:
      phone && (query === MOBILE_MEDIA_QUERY || query === '(pointer: coarse)'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

async function mount(children?: React.ReactNode) {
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
  // Chat reading, docked, before anything opens over it.
  await waitFor(() =>
    expect(current().regions.bottom).toMatchObject({
      panes: ['chat'],
      occupant: 'chat',
      visible: true,
      maximized: false,
    }),
  );
}

function onLayerEntry(): boolean {
  const state = window.history.state as Record<string, unknown> | null;
  const marker = state?.[DIALOG_HISTORY_KEY];
  return typeof marker === 'string' && marker.startsWith('phone-pane-layer:');
}

function maximizeParam(): string | null {
  return new URLSearchParams(window.location.search).get('maximize');
}

beforeEach(() => {
  model = null;
  localStorage.clear();
  sessionStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  window.history.replaceState({}, '', '/?dock=open');
  navigationStore.navigate('/', {
    dock: 'open',
    maximize: null,
    dockSlotPlacement: null,
  });
  stubDevice({ phone: true });
});

afterEach(async () => {
  cleanup();
  // Unmounting folds an open phone layer by travelling back. Let that Back
  // land before anything pushes history again: jsdom cancels a queued
  // traversal on the next `pushState`, which would leave the dialog-history
  // module waiting for it and every later layer in this file unpublished.
  await flushHistoryTraversals();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  navigationStore.navigate('/', { dock: null, dockSlotPlacement: null });
});

describe('a pane opened on a phone opens over Chat', () => {
  test('as a selected, maximized tab of Chat’s region, with one history entry', async () => {
    await mount();
    const pushes = vi.spyOn(window.history, 'pushState');
    let outcome: unknown;
    act(() => {
      outcome = current().openSurfaceInRegion(PR);
    });
    expect(outcome).toEqual({
      ok: true,
      region: 'bottom',
      surfaceId: PR,
      existing: false,
    });
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat', PR],
        occupant: PR,
        visible: true,
        maximized: true,
      }),
    );
    // No side region was taken and nothing was folded away.
    expect(current().regions.right.panes).toEqual([]);
    expect(current().phoneLayer).toEqual({ region: 'bottom', surfaceId: PR });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    expect(pushes).toHaveBeenCalledTimes(1);
    // The maximize is Chat's region's, so navigation mirrors it.
    await waitFor(() => expect(maximizeParam()).toBe('true'));
  });

  test('a side region the fold does not offer opens over Chat instead of being refused', async () => {
    await mount();
    let outcome: unknown;
    act(() => {
      outcome = current().openSurfaceInRegion(PR, { region: 'right' });
    });
    // Before the phone layer this was `region-unavailable`.
    expect(outcome).toMatchObject({ ok: true, region: 'bottom' });
    await waitFor(() => expect(current().regions.bottom.occupant).toBe(PR));
  });

  test('the device’s Back returns to Chat: selected, docked again, the minted tab gone', async () => {
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    act(() => window.history.back());
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        visible: true,
        maximized: false,
      }),
    );
    expect(current().phoneLayer).toBeNull();
    // The URL is the pre-layer one: no maximize, no marker.
    await waitFor(() => expect(maximizeParam()).toBeNull());
    expect(onLayerEntry()).toBe(false);
    expect(navigationStore.getSnapshot().isDockMaximized).toBe(false);
  });

  // Review L1: the layer's maximize is mirrored into `lastDockMaximized`.
  // "‹ Chat" wrote it back through the mirror; Back did not, so the next
  // `focusSession` reopened Chat Full after a single look at a pane.
  test('Back leaves the maximize memory as the layer found it, the same as "‹ Chat"', async () => {
    navigationStore.setDockState(true, false);
    await mount();
    expect(navigationStore.lastDockMaximized).toBe(false);
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    expect(navigationStore.lastDockMaximized).toBe(true);
    act(() => window.history.back());
    await waitFor(() => expect(current().regions.bottom.occupant).toBe('chat'));
    await waitFor(() => expect(navigationStore.lastDockMaximized).toBe(false));

    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    act(() => {
      void current().closePhoneLayer();
    });
    await waitFor(() => expect(current().regions.bottom.occupant).toBe('chat'));
    expect(navigationStore.lastDockMaximized).toBe(false);
  });

  /**
   * Simulates a reload with a layer open: a fresh provider mount ON the
   * layer's entry, with the entry beneath it the pre-layer one — the URL,
   * history state and session record exactly as the unloaded page left them.
   * The test's unmount, unlike a real reload, runs the layer's cleanup (which
   * travels Back over the entry and clears the record), so both are put back.
   */
  async function reloadOverLayer(
    rewriteRecord?: (record: Record<string, unknown>) => void,
  ) {
    const href = window.location.href;
    const state = window.history.state;
    const record = sessionStorage.getItem('station.phoneLayer.preLayerDock.v1');
    expect(record).toContain(
      (state as Record<string, string>)[DIALOG_HISTORY_KEY],
    );
    cleanup();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(
      sessionStorage.getItem('station.phoneLayer.preLayerDock.v1'),
    ).toBeNull();
    if (record) {
      const parsed = JSON.parse(record) as Record<string, unknown>;
      rewriteRecord?.(parsed);
      sessionStorage.setItem(
        'station.phoneLayer.preLayerDock.v1',
        JSON.stringify(parsed),
      );
    }
    // Back on the layer's entry, over the pre-layer one, and the store reading
    // its URL (two same-entry param writes, which keep the entry's state).
    window.history.pushState(state, '', href);
    navigationStore.updateParams({ maximize: null });
    navigationStore.updateParams({ maximize: 'true' });
    // The entries the reloaded page starts with: a restore adds none.
    const historyLength = window.history.length;
    model = null;
    render(
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <RegionModelProvider>
            <RegionSurfaceHost />
            <Probe />
          </RegionModelProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>,
    );
    await waitFor(() => expect(model).not.toBeNull());
    return { historyLength };
  }

  // Gap G1 kept its pre-layer state for the reload; the pane relationships
  // contract restores the exact child on top of it: the reader comes back to
  // the pane they were reading, on the entry they were on.
  test('a reload with a layer open restores that exact pane, and Back returns to the pre-layer dock', async () => {
    navigationStore.setDockState(true, false);
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    const entry = (window.history.state as Record<string, string>)[
      DIALOG_HISTORY_KEY
    ];

    const { historyLength } = await reloadOverLayer();
    await waitFor(() =>
      expect(current().phoneLayer).toEqual({ region: 'bottom', surfaceId: PR }),
    );
    expect(current().regions.bottom).toMatchObject({
      occupant: PR,
      visible: true,
      maximized: true,
    });
    // The same entry, adopted rather than pushed again.
    expect(
      (window.history.state as Record<string, string>)[DIALOG_HISTORY_KEY],
    ).toBe(entry);
    expect(window.history.length).toBe(historyLength);
    // The record is live again for the restored layer.
    expect(
      sessionStorage.getItem('station.phoneLayer.preLayerDock.v1'),
    ).toContain(PR);

    act(() => window.history.back());
    await waitFor(() => expect(current().phoneLayer).toBeNull());
    expect(current().regions.bottom).toMatchObject({
      occupant: 'chat',
      visible: true,
      maximized: false,
    });
    await waitFor(() => expect(maximizeParam()).toBeNull());
    expect(navigationStore.lastDockMaximized).toBe(false);
  });

  test('a reload whose layer pane no longer resolves lands in the pre-layer dock state', async () => {
    navigationStore.setDockState(true, false);
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    await reloadOverLayer((record) => {
      record.surfaceId = 'retired-surface';
    });
    expect(current().phoneLayer).toBeNull();
    expect(current().regions.bottom).toMatchObject({
      occupant: 'chat',
      visible: true,
      maximized: false,
    });
    await waitFor(() => expect(maximizeParam()).toBeNull());
    expect(navigationStore.getSnapshot().isDockMaximized).toBe(false);
    expect(navigationStore.lastDockMaximized).toBe(false);
  });

  test('a record an older build wrote, with no pane, keeps the pre-layer dock state', async () => {
    navigationStore.setDockState(true, false);
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await reloadOverLayer((record) => {
      delete record.surfaceId;
    });
    expect(current().phoneLayer).toBeNull();
    expect(current().regions.bottom.occupant).toBe('chat');
  });

  // G1's record names the layer's live entry exactly: a record found on any
  // OTHER entry — even another phone-layer entry (the tab unloaded mid-layer
  // and has navigated since) — must not override the URL.
  test('a stale pre-layer record on another entry leaves the URL’s dock state alone', async () => {
    sessionStorage.setItem(
      'station.phoneLayer.preLayerDock.v1',
      JSON.stringify({
        visible: true,
        maximized: false,
        dockMemory: false,
        entry: 'phone-pane-layer:earlier-1',
      }),
    );
    window.history.replaceState({}, '', '/?dock=open&maximize=true');
    navigationStore.navigate('/', { dock: 'open', maximize: 'true' });
    // The entry being loaded is a phone-layer entry, but not the record's.
    window.history.replaceState(
      {
        ...window.history.state,
        [DIALOG_HISTORY_KEY]: 'phone-pane-layer:earlier-2',
      },
      '',
      window.location.href,
    );
    render(
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <RegionModelProvider>
            <RegionSurfaceHost />
            <Probe />
          </RegionModelProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>,
    );
    await waitFor(() => expect(model).not.toBeNull());
    expect(current().regions.bottom.maximized).toBe(true);
    expect(maximizeParam()).toBe('true');
    expect(sessionStorage.getItem('station.phoneLayer.preLayerDock.v1')).toBe(
      null,
    );
  });

  test('the provider unmounting with a layer open removes the pre-layer record', async () => {
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() =>
      expect(
        sessionStorage.getItem('station.phoneLayer.preLayerDock.v1'),
      ).not.toBeNull(),
    );
    cleanup();
    expect(
      sessionStorage.getItem('station.phoneLayer.preLayerDock.v1'),
    ).toBeNull();
  });

  test('a Chat that was maximized comes back maximized', async () => {
    window.history.replaceState({}, '', '/?dock=open&maximize=true');
    navigationStore.navigate('/', { dock: 'open', maximize: 'true' });
    render(
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <RegionModelProvider>
            <RegionSurfaceHost />
            <Probe />
          </RegionModelProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>,
    );
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        occupant: 'chat',
        maximized: true,
      }),
    );
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    act(() => window.history.back());
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        maximized: true,
      }),
    );
    expect(maximizeParam()).toBe('true');
  });

  /**
   * A layer over a HIDDEN Chat region shows the region maximized and hides
   * it again on Back. The archive#945 close rule forwards the maximize a
   * region closes FROM as `lastDockMaximized`, which here would be the
   * layer's own — and the next `focusSession` would reopen Chat Full though
   * the user never asked for it. The memory the layer found must survive.
   */
  test('over a hidden Chat, Back hides the region again and leaves the maximize memory as it was', async () => {
    window.history.replaceState({}, '', '/');
    navigationStore.navigate('/', { dock: null, maximize: null });
    navigationStore.lastDockMaximized = false;
    render(
      <KeyboardShortcutsProvider>
        <NavigationProvider>
          <RegionModelProvider>
            <RegionSurfaceHost />
            <Probe />
          </RegionModelProvider>
        </NavigationProvider>
      </KeyboardShortcutsProvider>,
    );
    await waitFor(() => expect(model).not.toBeNull());
    expect(current().regions.bottom.visible).toBe(false);
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        occupant: PR,
        visible: true,
        maximized: true,
      }),
    );
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    act(() => window.history.back());
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        visible: false,
      }),
    );
    await waitFor(() =>
      expect(navigationStore.getSnapshot().isDockOpen).toBe(false),
    );
    expect(navigationStore.lastDockMaximized).toBe(false);
  });

  test('a second pane opened over the first replaces it, and one Back still returns to Chat', async () => {
    await mount();
    const pushes = vi.spyOn(window.history, 'pushState');
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    act(() => {
      current().openSurfaceInRegion(OTHER_PR);
    });
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat', OTHER_PR],
        occupant: OTHER_PR,
        maximized: true,
      }),
    );
    // One layer, one entry.
    expect(pushes).toHaveBeenCalledTimes(1);
    act(() => window.history.back());
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        maximized: false,
      }),
    );
    expect(current().phoneLayer).toBeNull();
  });

  test('closePhoneLayer (the "‹ Chat" control) is the same way back, and consumes the entry', async () => {
    await mount();
    const stateBefore = window.history.state;
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    act(() => {
      void current().closePhoneLayer();
    });
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        maximized: false,
      }),
    );
    await waitFor(() => expect(onLayerEntry()).toBe(false));
    expect(maximizeParam()).toBeNull();
    // Travelled back over the entry rather than collapsing it in place: the
    // live entry is the one before the layer's push, state and all (a
    // collapse would leave the marker's entry live, restamped with a new
    // navigation index, and a later Back would land on a duplicate).
    // The layer's own stamp on the entry beneath is the history owner's, not
    // part of the entry's identity here.
    expect(entryState(window.history.state)).toEqual(entryState(stateBefore));
  });

  test('switching to Chat from the menu dismisses the layer: minted tab removed, maximize undone, entry consumed', async () => {
    await mount();
    const stateBefore = window.history.state;
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    await waitFor(() => expect(maximizeParam()).toBe('true'));
    // The folded menu's "Show Chat in the dock" row is `toggleSurface`.
    act(() => current().toggleSurface('chat'));
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        maximized: false,
      }),
    );
    expect(current().phoneLayer).toBeNull();
    await waitFor(() => expect(onLayerEntry()).toBe(false));
    expect(maximizeParam()).toBeNull();
    // Consumed by travelling back, not collapsed into a residue entry.
    // The layer's own stamp on the entry beneath is the history owner's, not
    // part of the entry's identity here.
    expect(entryState(window.history.state)).toEqual(entryState(stateBefore));
  });

  // Review M1: the folded menu's "Hide <pane>" row is `toggleSurface`, whose
  // rule hides the folded region — which is Chat's. Hiding the layer's own
  // pane must be the way back to Chat instead.
  test('hiding the layer’s own pane returns to Chat rather than hiding Chat’s region', async () => {
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(onLayerEntry()).toBe(true));
    act(() => current().toggleSurface(PR));
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        panes: ['chat'],
        occupant: 'chat',
        visible: true,
        maximized: false,
      }),
    );
    expect(current().phoneLayer).toBeNull();
    await waitFor(() => expect(onLayerEntry()).toBe(false));
  });

  test('the layer is never persisted: the record holds the pre-layer arrangement', async () => {
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(current().regions.bottom.occupant).toBe(PR));
    // Past the persist debounce.
    await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    const stored = deviceSettingsStore.get('regionArrangement') as {
      bottom?: { panes?: string[] };
    } | null;
    expect(JSON.stringify(stored ?? {})).not.toContain(PR);
  });

  // Review M2: through the persisted record. A pane held in a hidden side
  // region is moved over Chat by the layer; the record written while the
  // layer is open, and after Back, must still hold it where it was.
  test('a pane from a hidden side region stays in that region in the record, during the layer and after Back', async () => {
    await mount();
    act(() => {
      current().placeSurface(PR, 'right');
      current().setRegion('right', { visible: false });
      current().selectPane('bottom', 'chat');
    });
    await waitFor(() =>
      expect(current().regions.right).toMatchObject({
        panes: [PR],
        visible: false,
      }),
    );
    const settle = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    await settle();
    const record = () =>
      JSON.stringify(deviceSettingsStore.get('regionArrangement'));
    const before = record();
    expect(before).toContain(PR);

    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(current().regions.bottom.occupant).toBe(PR));
    expect(current().regions.right.panes).toEqual([]);
    await settle();
    expect(record()).toBe(before);

    act(() => window.history.back());
    await waitFor(() => expect(current().regions.bottom.occupant).toBe('chat'));
    expect(current().regions.right).toMatchObject({
      panes: [PR],
      visible: false,
    });
    await settle();
    expect(record()).toBe(before);
  });

  // Review M3: a narrow fine-pointer window folds to one region too, and
  // widening it opens the fold. The layer must end there — no "‹ Chat" off a
  // fold — without unmounting the pane the user was reading.
  test('widening out of the fold ends the layer, keeping its pane as an ordinary tab', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 600,
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    await mount();
    act(() => {
      current().openSurfaceInRegion(PR);
    });
    await waitFor(() => expect(current().phoneLayer).not.toBeNull());
    await waitFor(() => expect(onLayerEntry()).toBe(true));

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1200,
    });
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(current().phoneLayer).toBeNull());
    expect(current().regions.bottom).toMatchObject({
      panes: ['chat', PR],
      occupant: PR,
      maximized: false,
    });
    await waitFor(() => expect(onLayerEntry()).toBe(false));
  });

  // Gap G4: when the fold opens, a pane the layer moved out of a hidden side
  // region goes BACK there — shown and selected, since the reader was looking
  // at it — unless its own unsaved-changes guard is dirty, in which case it
  // stays a tab of Chat's region (the move would remount it). Either way the
  // saved record is exactly the live arrangement.
  async function widenWithMovedPane(dirty: boolean) {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 600,
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    await mount();
    act(() => {
      current().placeSurface(PR, 'right');
      current().setRegion('right', { visible: false });
      current().selectPane('bottom', 'chat');
    });
    const settle = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    await settle();
    const record = () =>
      JSON.stringify(deviceSettingsStore.get('regionArrangement'));
    const before = record();
    expect(before).toContain(PR);

    act(() => {
      current().openSurfaceInRegion(PR);
    });
    const unregister = dirty
      ? navigationStore.registerNavigationGuard(
          Symbol('pane-draft'),
          (proceed) => proceed(),
          PR,
        )
      : () => {};
    await waitFor(() => expect(current().phoneLayer).not.toBeNull());
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1200,
    });
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(current().phoneLayer).toBeNull());
    await settle();
    unregister();
    expect(record()).toBe(
      JSON.stringify(toRegionArrangementRecord(current().regions)),
    );
    return before;
  }

  test('widening out of the fold returns a clean moved pane to its region, on screen', async () => {
    const before = await widenWithMovedPane(false);
    expect(current().regions.right).toMatchObject({
      panes: [PR],
      occupant: PR,
      visible: true,
    });
    expect(current().regions.bottom).toMatchObject({
      panes: ['chat'],
      occupant: 'chat',
      maximized: false,
    });
    expect(before).toContain(PR);
  });

  test('widening out of the fold leaves a pane with unsaved changes where it is', async () => {
    await widenWithMovedPane(true);
    expect(current().regions.bottom).toMatchObject({
      panes: ['chat', PR],
      occupant: PR,
      visible: true,
      maximized: false,
    });
    expect(current().regions.right.panes).toEqual([]);
  });

  // Round-4 review M1: a guard that never answers (its component unmounted
  // with the prompt up) left the Back decision set, and navigation's inbound
  // sync stood down for the rest of the session. Ending the layer — here the
  // fold opening — must end the decision too.
  test('a Back decision that never settles does not outlive the layer: ?dock still drives the regions', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 600,
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === MOBILE_MEDIA_QUERY,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
    await mount();
    // Owned by the layer's pane, as `RegionPaneHost` scopes it: only such a
    // guard is asked when the layer is left (gap G2).
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('never-answers'),
      () => {},
      PR,
    );
    try {
      act(() => {
        current().openSurfaceInRegion(PR);
      });
      await waitFor(() => expect(onLayerEntry()).toBe(true));
      const marker = () =>
        (window.history.state as Record<string, unknown> | null)?.[
          DIALOG_HISTORY_KEY
        ];
      const firstEntry = marker();
      act(() => window.history.back());
      // Reinstated under a FRESH entry while the (silent) guard "decides" —
      // waiting for the new marker proves the Back reached the guard rather
      // than reading the old entry before the traversal lands.
      await waitFor(() => {
        expect(onLayerEntry()).toBe(true);
        expect(marker()).not.toBe(firstEntry);
      });
      expect(current().phoneLayer).not.toBeNull();
    } finally {
      unregister();
    }
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1200,
    });
    act(() => window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(current().phoneLayer).toBeNull());

    act(() => navigationStore.setDockState(false));
    await waitFor(() => expect(current().regions.bottom.visible).toBe(false));
    act(() => navigationStore.setDockState(true, false));
    await waitFor(() => expect(current().regions.bottom.visible).toBe(true));
  });

  test('a fine-pointer desktop keeps its own rule: a side region, no layer, no history', async () => {
    stubDevice({ phone: false });
    await mount();
    const pushes = vi.spyOn(window.history, 'pushState');
    let outcome: unknown;
    act(() => {
      outcome = current().openSurfaceInRegion(PR);
    });
    expect(outcome).toMatchObject({ ok: true, region: 'right' });
    expect(current().phoneLayer).toBeNull();
    expect(pushes).not.toHaveBeenCalled();
  });
});

describe('a chat link on a phone opens its pane over Chat (supersedes #2049 B5)', () => {
  const LINK = {
    projectSlug: 'station',
    projectId: 'project-uuid',
    dockProjectSlug: 'station',
    openPathInMain: vi.fn(),
  };

  test('a pull request link opens the pull request pane, not the browser', async () => {
    await mount(
      <MarkdownLinkContext.Provider value={LINK}>
        <ChatMarkdownAnchor href="https://github.com/kontourai/station/pull/2049">
          #2049
        </ChatMarkdownAnchor>
      </MarkdownLinkContext.Provider>,
    );
    act(() => screen.getByRole('link', { name: /2049/ }).click());
    await waitFor(() =>
      expect(current().regions.bottom).toMatchObject({
        occupant: PR,
        maximized: true,
      }),
    );
    expect(current().phoneLayer).toEqual({ region: 'bottom', surfaceId: PR });
  });

  test('a path link opens a file preview pane, not the main route', async () => {
    await mount(
      <MarkdownLinkContext.Provider value={LINK}>
        <ChatMarkdownAnchor href="src/app.ts">src/app.ts</ChatMarkdownAnchor>
      </MarkdownLinkContext.Provider>,
    );
    act(() => screen.getByRole('link').click());
    await waitFor(() =>
      expect(current().regions.bottom.occupant).toMatch(/^file-preview:/),
    );
    expect(current().regions.bottom.maximized).toBe(true);
    expect(LINK.openPathInMain).not.toHaveBeenCalled();
  });
});

const noop = () => {};
const linkContext = {
  projectSlug: null,
  projectId: null,
  dockProjectSlug: null,
  openPathInMain: null,
};

// Mount the dock's reader state with the provider's real surface intents
// and history layer. The transcript body only needs to show their result.
function Reader() {
  const { activeChat, setActiveChat } = useNavigation();
  const {
    importedSessionId,
    mobileInboxOpen,
    setImportedSessionId,
    setMobileInboxOpen,
  } = useChatDockOverlays({
    isMobile: true,
    composerMenuTriggerRef: useRef(null),
    setDeviceSetting: noop,
    setShowNewChatModalState: noop,
    hasConversationIntent: Boolean(activeChat),
    transcriptChatLink: isTranscriptChatLinkEntry(),
    onReaderIntent: noop,
  });
  const chat = !mobileInboxOpen && (importedSessionId ?? activeChat);
  const reading = Boolean(chat);
  useLayoutEffect(() => {
    if (activeChat) setMobileInboxOpen(false);
  }, [activeChat, setMobileInboxOpen]);
  useLayoutEffect(() => {
    if (!reading) return;
    return registerDialogHistory(
      'station-mobile-reader:fixture',
      (reason) => {
        if (reason !== 'back') return;
        setImportedSessionId(null);
        setMobileInboxOpen(true);
        setActiveChat(null);
      },
      null,
      { adoptLiveEntry: true },
    );
  }, [reading, setActiveChat, setImportedSessionId, setMobileInboxOpen]);

  const nextChat =
    chat === 'Chat A' ? 'Chat B' : chat === 'Chat B' ? 'Chat C' : null;
  if (!chat) {
    return (
      <button
        type="button"
        onClick={() => {
          setActiveChat('Chat A');
          setMobileInboxOpen(false);
        }}
      >
        Open Chat A
      </button>
    );
  }
  return (
    <section aria-label="Chat reader">
      <h2>{chat}</h2>
      <button
        type="button"
        onClick={() => {
          setActiveChat(null);
          setImportedSessionId(null);
          setMobileInboxOpen(true);
        }}
      >
        Close reader
      </button>
      {nextChat && (
        <MarkdownLinkContext.Provider value={linkContext}>
          <ChatMarkdownAnchor
            href={`/?surface=chat&${new URLSearchParams({ session: nextChat })}`}
          >
            Read {nextChat}
          </ChatMarkdownAnchor>
        </MarkdownLinkContext.Provider>
      )}
    </section>
  );
}

function SectionPush() {
  const { navigateToSection } = useSectionNavigation(
    ['workspace', 'layouts'],
    'workspace',
    { scrollOnNavigate: false },
  );
  return (
    <>
      <a href="#workspace">Jump to workspace</a>
      <button type="button" onClick={() => navigateToSection('layouts')}>
        Layouts
      </button>
    </>
  );
}

describe('fragment navigation in the phone chat reader', () => {
  async function openReader(withSection = false) {
    await mount(
      <>
        <Reader />
        {withSection && <SectionPush />}
      </>,
    );
    act(() => screen.getByRole('button', { name: 'Open Chat A' }).click());
    expect(screen.queryByRole('heading', { name: 'Chat A' })).not.toBeNull();
  }

  async function followTranscriptLink(chat = 'Chat B') {
    act(() => screen.getByRole('link', { name: `Read ${chat}` }).click());
    expect(screen.queryByRole('heading', { name: chat })).not.toBeNull();
  }

  async function addFragment(fragment = 'anything') {
    act(() => {
      window.location.hash = fragment;
    });
    await flushHistoryTraversals();
  }

  async function back() {
    act(() => window.history.back());
    await flushHistoryTraversals();
  }

  test.each([true, false])(
    'keeps the linked chat through a fragment and three Back presses (entry positions: %s)',
    async (positions) => {
      const reporting = positions ? reportHistoryPositions() : undefined;
      try {
        await openReader();
        await followTranscriptLink();
        const linkedUrl = window.location.href;
        const linkedIndex = navigationStore.getHistoryIndex();
        const write = vi.spyOn(window.history, 'replaceState');

        await addFragment();
        expect(window.location.href).toBe(`${linkedUrl}#anything`);
        // The first write must already carry the route index. A layer stamp
        // on its own gives the entry state before the store can adopt it.
        expect(navigationEntryIndex(write.mock.calls[0][0])).toBe(
          linkedIndex + 1,
        );
        expect(write.mock.calls[0][0]).toMatchObject({
          [DIALOG_HISTORY_KEY]: 'station-mobile-reader:fixture',
        });
        expect(
          screen.queryByRole('heading', { name: 'Chat B' }),
        ).not.toBeNull();
        expect(isTranscriptChatLinkEntry()).toBe(true);
        expect(navigationEntryIndex(window.history.state)).toBe(
          linkedIndex + 1,
        );
        expect(navigationStore.getHistoryIndex()).toBe(linkedIndex + 1);

        await back();
        expect(window.location.href).toBe(linkedUrl);
        expect(navigationStore.getHistoryIndex()).toBe(linkedIndex);
        expect(
          screen.queryByRole('heading', { name: 'Chat B' }),
        ).not.toBeNull();
        await back();
        expect(
          screen.queryByRole('heading', { name: 'Chat A' }),
        ).not.toBeNull();
        await back();
        expect(
          screen.queryByRole('button', { name: 'Open Chat A' }),
        ).not.toBeNull();
      } finally {
        reporting?.stop();
      }
    },
  );

  test('a second transcript link after a fragment keeps both earlier chats in the reader history', async () => {
    const reporting = reportHistoryPositions();
    try {
      await openReader();
      await followTranscriptLink();
      await addFragment();
      await followTranscriptLink('Chat C');

      await back();
      expect(window.location.hash).toBe('#anything');
      expect(screen.queryByRole('heading', { name: 'Chat B' })).not.toBeNull();
      await back();
      expect(window.location.hash).toBe('');
      expect(screen.queryByRole('heading', { name: 'Chat B' })).not.toBeNull();
      await back();
      expect(screen.queryByRole('heading', { name: 'Chat A' })).not.toBeNull();
      await back();
      expect(
        screen.queryByRole('button', { name: 'Open Chat A' }),
      ).not.toBeNull();
    } finally {
      reporting.stop();
    }
  });

  test.each([false, true])(
    'closing the linked reader keeps one index for the entry (fragment: %s)',
    async (fragment) => {
      await openReader();
      await followTranscriptLink();
      if (fragment) await addFragment();
      const index = navigationStore.getHistoryIndex();
      act(() => screen.getByRole('button', { name: 'Close reader' }).click());
      await flushHistoryTraversals();
      expect(
        screen.queryByRole('button', { name: 'Open Chat A' }),
      ).not.toBeNull();
      expect(window.history.state?.[DIALOG_HISTORY_KEY]).toBeUndefined();
      expect(navigationEntryIndex(window.history.state)).toBe(index);
      expect(navigationStore.getHistoryIndex()).toBe(index);

      await back();
      expect(window.location.hash).toBe('');
      expect(navigationStore.getHistoryIndex()).toBe(index - 1);
      expect(
        screen.queryByRole('heading', { name: fragment ? 'Chat B' : 'Chat A' }),
      ).not.toBeNull();
    },
  );

  test.each([false, true])(
    'Back consults a guard after a section push and reader close (fragment: %s)',
    async (fragment) => {
      await openReader(true);
      await followTranscriptLink();
      if (fragment) await addFragment();
      act(() => screen.getByRole('button', { name: 'Layouts' }).click());
      const section = window.history.state;
      expect(readerNavigationEntryIndex(section)).toBe(
        navigationEntryIndex(section),
      );
      act(() => screen.getByRole('button', { name: 'Close reader' }).click());
      await flushHistoryTraversals();
      const guard = vi.fn();
      const unregister = navigationStore.registerNavigationGuard(
        Symbol(),
        guard,
      );
      try {
        await back();
        expect(guard).toHaveBeenCalledOnce();
      } finally {
        unregister();
      }
    },
  );

  test('Back and Forward keep the reader over a Project Settings fragment and section push', async () => {
    const projectSettings = '/projects/example/settings';
    act(() => navigationStore.navigate(projectSettings, { dock: 'open' }));
    await openReader(true);
    act(() => screen.getByRole('link', { name: 'Jump to workspace' }).click());
    await flushHistoryTraversals();
    const fragmentUrl = window.location.href;
    expect(window.location.pathname).toBe(projectSettings);
    expect(window.location.hash).toBe('#workspace');
    expect(screen.getByRole('heading', { name: 'Chat A' })).toBeTruthy();

    act(() => screen.getByRole('button', { name: 'Layouts' }).click());
    const sectionUrl = window.location.href;
    expect(new URL(sectionUrl).searchParams.get('section')).toBe('layouts');
    await back();
    expect(window.location.href).toBe(fragmentUrl);
    expect(screen.getByRole('heading', { name: 'Chat A' })).toBeTruthy();

    act(() => window.history.forward());
    await flushHistoryTraversals();
    expect(screen.getByRole('heading', { name: 'Chat A' })).toBeTruthy();
    expect(window.location.href).toBe(sectionUrl);
  });

  test.each([
    { positions: true, lastChat: 'Chat B' },
    { positions: false, lastChat: 'Chat A' },
  ])(
    'Back, Forward, Back after a fragment close ends on $lastChat (entry positions: $positions)',
    async ({ positions, lastChat }) => {
      const reporting = positions ? reportHistoryPositions() : undefined;
      try {
        await openReader();
        const sourceUrl = window.location.href;
        await followTranscriptLink();
        const linkedUrl = window.location.href;
        await addFragment();
        act(() => screen.getByRole('button', { name: 'Close reader' }).click());
        await flushHistoryTraversals();
        const closedUrl = window.location.href;

        await back();
        expect(window.location.href).toBe(linkedUrl);
        expect(
          screen.queryByRole('heading', { name: 'Chat B' }),
        ).not.toBeNull();
        act(() => window.history.forward());
        await flushHistoryTraversals();
        expect(window.location.href).toBe(closedUrl);
        expect(
          screen.queryByRole('button', { name: 'Open Chat A' }),
        ).not.toBeNull();
        await back();
        expect(window.location.href).toBe(positions ? linkedUrl : sourceUrl);
        expect(screen.getByRole('heading', { name: lastChat })).toBeTruthy();
      } finally {
        reporting?.stop();
      }
    },
  );

  test('a new linked fragment after Back removes discarded forward destinations', async () => {
    const reporting = reportHistoryPositions();
    try {
      await openReader();
      await followTranscriptLink();
      await addFragment('first');
      await addFragment('second');
      await back();
      await back();
      expect(navigationStore.adjacentLocation(1)).not.toBeNull();

      await addFragment('replacement');
      expect(window.navigation?.canGoForward).toBe(false);
      expect(navigationStore.adjacentLocation(1)).toBeNull();
    } finally {
      reporting.stop();
    }
  });

  test.each([false, true])(
    'a dialog over a linked reader keeps its own fragment (query rewritten: %s)',
    async (rewrite) => {
      await openReader();
      await followTranscriptLink();
      const index = navigationStore.getHistoryIndex();
      const closeDialog = vi.fn();
      const release = registerDialogHistory('reader-settings', closeDialog);
      try {
        if (rewrite)
          act(() => navigationStore.updateParams({ fontSize: '18' }));
        await addFragment();
        expect(closeDialog).not.toHaveBeenCalled();
        expect(isTranscriptChatLinkEntry()).toBe(false);
        expect(navigationStore.getHistoryIndex()).toBe(index);
        expect(screen.queryByRole('heading', { name: 'Chat B' })).toBeNull();
        await back();
        expect(closeDialog).not.toHaveBeenCalled();
        expect(isTranscriptChatLinkEntry()).toBe(true);
      } finally {
        release();
        await flushHistoryTraversals();
      }
    },
  );

  test('an ordinary reader keeps its fragment without adopting a navigation entry', async () => {
    await openReader();
    const index = navigationStore.getHistoryIndex();
    await addFragment();
    expect(screen.queryByRole('heading', { name: 'Chat A' })).not.toBeNull();
    expect(window.location.hash).toBe('#anything');
    expect(entryState(window.history.state)).toBeNull();
    expect(navigationStore.getHistoryIndex()).toBe(index);

    await back();
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('heading', { name: 'Chat A' })).not.toBeNull();
    await back();
    expect(
      screen.queryByRole('button', { name: 'Open Chat A' }),
    ).not.toBeNull();
  });

  test('a rejected linked fragment write leaves the navigation index at the linked chat', async () => {
    await openReader();
    await followTranscriptLink();
    const index = navigationStore.getHistoryIndex();
    const write = vi
      .spyOn(window.history, 'replaceState')
      .mockImplementationOnce(() => {
        throw new DOMException('History write rejected', 'SecurityError');
      });
    await addFragment();
    expect(write).toHaveBeenCalled();
    expect(navigationEntryIndex(write.mock.calls[0][0])).toBe(index + 1);
    expect(window.location.hash).toBe('#anything');
    expect(navigationStore.getHistoryIndex()).toBe(index);
  });
});
