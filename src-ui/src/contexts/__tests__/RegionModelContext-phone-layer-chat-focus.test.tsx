/** @vitest-environment jsdom */

/**
 * Review M4: a chat-focus intent — `focusSession`, `openChatForAgent`,
 * opening a conversation — shows Chat, so a pane open OVER Chat on a phone
 * must get out of the way. Driven through the real `useChatDockActions`
 * under the real provider and navigation store; only the chat-session
 * plumbing it reaches past the dock (API base, chat store, session create)
 * is stood in for.
 */

import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RegionSurfaceHost } from '../../__tests__/fixtures/RegionSurfaceHost';

vi.mock('../ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../ActiveChatsContext', () => ({
  useActiveChatActions: () => ({ updateChat: vi.fn(), removeChat: vi.fn() }),
}));
vi.mock('../../hooks/useActiveChatSessions', () => ({
  useCreateChatSession: () => vi.fn(),
  useOpenConversation: () => vi.fn(),
}));

import { flushHistoryTraversals } from '../../__tests__/fixtures/history-traversals';
import { useChatDockActions } from '../../hooks/useChatDockActions';
import { MOBILE_MEDIA_QUERY } from '../../hooks/useIsMobile';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import { KeyboardShortcutsProvider } from '../KeyboardShortcutsContext';
import { NavigationProvider } from '../NavigationContext';
import { navigationStore } from '../navigation-store';
import { RegionModelProvider, useRegionModel } from '../RegionModelContext';

const PR = 'pr:github.com/kontourai/station#2049';
let model: ReturnType<typeof useRegionModel> | null = null;
let actions: ReturnType<typeof useChatDockActions> | null = null;

function Probe() {
  const value = useRegionModel();
  const chat = useChatDockActions({
    sessions: [],
    agents: [],
    activeSessionId: null,
    setActiveSessionId: () => {},
  } as unknown as Parameters<typeof useChatDockActions>[0]);
  useEffect(() => {
    model = value;
    actions = chat;
  }, [value, chat]);
  return null;
}

function current() {
  if (!model || !actions) throw new Error('probe never rendered');
  return { model, actions };
}

beforeEach(() => {
  model = null;
  actions = null;
  localStorage.clear();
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

describe('focusing a chat while a pane is open over Chat', () => {
  // Delta review High: the dismissal ran the unsaved-changes guards on EVERY
  // chat focus, layer or not — a dirty form anywhere got a "Discard?" whose
  // answer did nothing. With no layer, no guard may be asked.
  test('with no layer, focusing a chat asks no unsaved-changes guard', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1280,
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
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
    await waitFor(() => expect(current().model).not.toBeNull());
    const guard = vi.fn((proceed: () => void) => proceed());
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dirty-settings-form'),
      guard,
    );
    try {
      act(() => current().actions.focusSession('session-1'));
      expect(current().model.phoneLayer).toBeNull();
      expect(guard).toHaveBeenCalledTimes(0);
    } finally {
      unregister();
    }
  });

  test('focusSession dismisses the layer: Chat is shown, the minted tab gone', async () => {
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
      expect(current().model.regions.bottom.visible).toBe(true),
    );
    act(() => {
      current().model.openSurfaceInRegion(PR);
    });
    await waitFor(() =>
      expect(current().model.regions.bottom.occupant).toBe(PR),
    );

    act(() => current().actions.focusSession('session-1'));

    await waitFor(() => expect(current().model.phoneLayer).toBeNull());
    expect(current().model.regions.bottom).toMatchObject({
      panes: ['chat'],
      occupant: 'chat',
      visible: true,
    });
  });
});
