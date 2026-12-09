/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  getLegacyPathRedirect,
  resolveViewFromPath,
} from '../app-shell/routing';
import {
  DIALOG_HISTORY_KEY,
  registerDialogHistory,
} from '../components/dialog-history';
import {
  navigationStore,
  parseNavigationTarget,
  parseProjectSelectionFromPath,
} from '../contexts/navigation-store';
import { handleUiNavigate } from '../hooks/useServerEvents';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { normalizeDockMode } from '../types';

describe('workspace project selection and new chats', () => {
  afterEach(() => deviceSettingsStore.reset('chatDockProjectSlug'));

  test('follows a selected workspace without changing the open chat', () => {
    navigationStore.navigate('/projects/alpha', { chat: 'chat-from-alpha' });
    navigationStore.setProject('beta');
    expect(navigationStore.getSnapshot().selectedProject).toBe('beta');
    expect(navigationStore.getSnapshot().activeChat).toBe('chat-from-alpha');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('beta');
    deviceSettingsStore.set('chatDockProjectSlug', 'alpha');
    navigationStore.navigate('/projects/beta', { chat: 'new-alpha-chat' });
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('alpha');
    expect(navigationStore.getSnapshot().activeChat).toBe('new-alpha-chat');
    navigationStore.setProject('beta');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('beta');
  });

  test('a cancelled workspace navigation keeps the previous chat default', () => {
    navigationStore.navigate('/projects/alpha');
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dirty-project'),
      (_proceed, cancel) => cancel?.(),
    );
    try {
      navigationStore.setProject('beta');
      expect(window.location.pathname).toBe('/projects/alpha');
      expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('alpha');
    } finally {
      unregister();
    }
  });

  test('conversation layout navigation preserves the chat default after guard admission', () => {
    navigationStore.setProject('alpha');
    deviceSettingsStore.set('chatDockProjectSlug', 'gamma');
    let proceed!: () => void;
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dirty-conversation-layout'),
      (next) => {
        proceed = next;
      },
    );
    try {
      navigationStore.setLayout('beta', 'chat', {
        preserveChatProjectDefault: true,
      });
      expect(window.location.pathname).toBe('/projects/alpha');
      expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('gamma');
      proceed();
      expect(window.location.pathname).toBe('/projects/beta/layouts/chat');
      expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('gamma');
    } finally {
      unregister();
    }
    navigationStore.setProject('beta');
    expect(deviceSettingsStore.get('chatDockProjectSlug')).toBe('beta');
  });
});

describe('a replace navigation', () => {
  test('rewrites the current history entry instead of adding one, and keeps the entry index', () => {
    navigationStore.navigate('/automations');
    const before = window.history.length;
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    try {
      navigationStore.navigate(
        '/automations/digest?run=schedule%3Abuilt-in%3Adigest%3Arun-1',
        undefined,
        { replace: true },
      );
      expect(push).not.toHaveBeenCalled();
      expect(replace).toHaveBeenCalledTimes(1);
      expect(window.history.length).toBe(before);
      expect(window.location.pathname).toBe('/automations/digest');
      expect(new URLSearchParams(window.location.search).get('run')).toBe(
        'schedule:built-in:digest:run-1',
      );
      // An ordinary navigation still adds one.
      navigationStore.navigate('/automations');
      expect(push).toHaveBeenCalledTimes(1);
    } finally {
      push.mockRestore();
      replace.mockRestore();
    }
  });
});

describe('parseProjectSelectionFromPath', () => {
  test.each(['navigate', 'popstate', 'aba'] as const)(
    'intervening %s supersedes delayed precommit',
    async (movement) => {
      navigationStore.navigate('/');
      navigationStore.navigate('/before-search');
      let settle!: (allowed: boolean) => void;
      const pending = navigationStore.navigateWithPrecommit(
        '/tasks/old-selection',
        {
          current: () => true,
          prepare: () =>
            new Promise<boolean>((resolve) => {
              settle = resolve;
            }),
          signal: new AbortController().signal,
        },
      );
      await vi.waitFor(() => expect(settle).toBeTypeOf('function'));
      if (movement === 'popstate') {
        window.history.back();
        await vi.waitFor(() => expect(window.location.pathname).toBe('/'));
      } else {
        navigationStore.navigate('/new-selection');
        if (movement === 'aba') navigationStore.navigate('/before-search');
      }
      const acceptedLocation = window.location.href;
      settle(true);
      expect(await pending).toBe(false);
      expect(window.location.href).toBe(acceptedLocation);
    },
  );
  test('a new dirty guard during prepare invalidates previous guard admission', async () => {
    navigationStore.navigate('/before-guard');
    let settle!: (allowed: boolean) => void;
    const pending = navigationStore.navigateWithPrecommit(
      '/tasks/old-selection',
      {
        current: () => true,
        prepare: () =>
          new Promise<boolean>((resolve) => {
            settle = resolve;
          }),
        signal: new AbortController().signal,
      },
    );
    await vi.waitFor(() => expect(settle).toBeTypeOf('function'));
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('new-dirty-owner'),
      () => {},
    );
    try {
      settle(true);
      expect(await pending).toBe(false);
      expect(window.location.pathname).toBe('/before-guard');
    } finally {
      unregister();
    }
  });
  test('precommit navigation waits for guards and rejects an obsolete authority', async () => {
    window.history.replaceState({}, '', '/');
    let continueNavigation!: () => void;
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('search-test'),
      (next) => {
        continueNavigation = next;
      },
    );
    let current = true;
    const prepare = vi.fn().mockResolvedValue(true);
    const controller = new AbortController();
    try {
      const pending = navigationStore.navigateWithPrecommit('/tasks/exact', {
        current: () => current,
        prepare,
        signal: controller.signal,
      });
      await vi.waitFor(() => expect(continueNavigation).toBeTypeOf('function'));
      expect(prepare).not.toHaveBeenCalled();
      current = false;
      continueNavigation();
      expect(await pending).toBe(false);
      expect(prepare).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe('/');
    } finally {
      unregister();
      controller.abort();
    }
  });
  test.each(['denied', 'superseded', 'cancelled', 'accepted'] as const)(
    'precommit navigation handles %s after the guard',
    async (outcome) => {
      window.history.replaceState({}, '', '/');
      let continueNavigation!: () => void;
      const unregister = navigationStore.registerNavigationGuard(
        Symbol('search-test'),
        (next) => {
          continueNavigation = next;
        },
      );
      let settle!: (allowed: boolean) => void;
      let current = true;
      const prepare = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            settle = resolve;
          }),
      );
      const controller = new AbortController();
      try {
        const pending = navigationStore.navigateWithPrecommit('/tasks/exact', {
          current: () => current,
          prepare,
          signal: controller.signal,
        });
        await vi.waitFor(() =>
          expect(continueNavigation).toBeTypeOf('function'),
        );
        continueNavigation();
        continueNavigation();
        expect(prepare).toHaveBeenCalledOnce();
        if (outcome === 'superseded') current = false;
        if (outcome === 'cancelled') controller.abort();
        settle(outcome !== 'denied');
        expect(await pending).toBe(outcome === 'accepted');
        expect(window.location.pathname).toBe(
          outcome === 'accepted' ? '/tasks/exact' : '/',
        );
      } finally {
        unregister();
        controller.abort();
      }
    },
  );
  test('an explicit dirty-guard cancel settles without invoking admission', async () => {
    window.history.replaceState({}, '', '/');
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('search-cancel'),
      (_next, cancel) => cancel?.(),
    );
    const prepare = vi.fn().mockResolvedValue(true);
    try {
      expect(
        await navigationStore.navigateWithPrecommit('/tasks/exact', {
          current: () => true,
          prepare,
          signal: new AbortController().signal,
        }),
      ).toBe(false);
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });
  test('keeps the new-project route outside project context', () => {
    expect(parseProjectSelectionFromPath('/projects/new')).toEqual({
      selectedProject: null,
      selectedProjectLayout: null,
    });
  });

  test.each([
    ['/projects/demo', 'demo', null],
    ['/projects/demo/edit', 'demo', null],
    ['/projects/demo/layouts/workbench', 'demo', 'workbench'],
    [
      '/projects/demo/layouts/workbench/panes/pane%3Abuiltin%3Acoding%3Afile-browser/files-1',
      'demo',
      'workbench',
    ],
  ])(
    'preserves project selection for %s',
    (pathname, selectedProject, selectedProjectLayout) => {
      expect(parseProjectSelectionFromPath(pathname)).toEqual({
        selectedProject,
        selectedProjectLayout,
      });
    },
  );
});

describe('navigationStore.wouldNavigationGuardBlock (#1418/#1419 review, MEDIUM)', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  test('answers false with no registered guard, whatever the target', () => {
    window.history.replaceState({}, '', '/here');
    expect(navigationStore.wouldNavigationGuardBlock('/there')).toBe(false);
    expect(navigationStore.wouldNavigationGuardBlock('/here')).toBe(false);
  });

  test('answers false for the SAME pathname even with a guard registered — navigate() never consults a guard for a same-pathname target', () => {
    window.history.replaceState({}, '', '/here');
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('same-pathname-guard'),
      () => {
        throw new Error('a same-pathname target must never run a guard');
      },
    );
    try {
      expect(navigationStore.wouldNavigationGuardBlock('/here')).toBe(false);
    } finally {
      unregister();
    }
  });

  test('answers true for a different pathname with a guard registered — the exact case navigate() itself would run guards for', () => {
    window.history.replaceState({}, '', '/here');
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('different-pathname-guard'),
      () => {},
    );
    try {
      expect(navigationStore.wouldNavigationGuardBlock('/there')).toBe(true);
    } finally {
      unregister();
    }
  });
});

describe('navigationStore dialog history isolation', () => {
  test('does not carry a dialog Back marker into a new route entry', () => {
    window.history.replaceState({ [DIALOG_HISTORY_KEY]: 'new-chat' }, '', '/');

    navigationStore.navigate('/customize/providers');

    expect(window.location.pathname).toBe('/customize/providers');
    expect(window.history.state[DIALOG_HISTORY_KEY]).toBeUndefined();
  });

  // #5876: a layer stamps the entry beneath it and the fragment entries it
  // sees. A new route's entry says what that route is, not what the entry it
  // was made from sat under.
  test('does not carry entry stamps of a dialog layer into a new route entry', () => {
    window.history.replaceState(
      {
        __stationDialogBeneath: 'new-chat#1',
        __stationDialogFragment: 'new-chat#1',
        __stationDialogClosed: true,
        keep: 'this',
      },
      '',
      '/',
    );

    navigationStore.navigate('/customize/providers');

    expect(window.location.pathname).toBe('/customize/providers');
    expect(window.history.state.__stationDialogBeneath).toBeUndefined();
    expect(window.history.state.__stationDialogFragment).toBeUndefined();
    expect(window.history.state.__stationDialogClosed).toBeUndefined();
    expect(window.history.state.keep).toBe('this');
  });

  test('commits a same-route chat selection beyond the dialog Back marker', () => {
    window.history.replaceState(
      { [DIALOG_HISTORY_KEY]: 'new-chat' },
      '',
      '/projects/alpha?chat=conversation-old',
    );

    navigationStore.navigate('/projects/alpha', {
      chat: 'session-new',
    });

    expect(window.location.pathname).toBe('/projects/alpha');
    expect(new URLSearchParams(window.location.search).get('chat')).toBe(
      'session-new',
    );
    expect(window.history.state[DIALOG_HISTORY_KEY]).toBeUndefined();
  });
});

describe('navigationStore query updates under an open dialog layer', () => {
  test('an updateParams made while a dialog is open outlives the dialog close', async () => {
    window.history.replaceState({}, '', '/projects/alpha?chat=session-old');
    const close = vi.fn();
    const dispose = registerDialogHistory('switcher-probe', close);

    // `updateParams` rewrites whichever entry is live — the dialog's own —
    // and spreads its state, so the layer's marker rides along with the new
    // URL. Closing the dialog must not take the URL back with the layer.
    navigationStore.updateParams({ chat: 'session-new' });
    expect(window.history.state[DIALOG_HISTORY_KEY]).toBe('switcher-probe');

    dispose();
    // Settle on the marker leaving, whichever way cleanup removes it: dropping
    // it in place is synchronous, but travelling back is a jsdom task. Reading
    // the URL before that task lands would pass on a close that does revert it.
    for (let tick = 0; tick < 50; tick += 1) {
      if (window.history.state[DIALOG_HISTORY_KEY] === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(window.history.state[DIALOG_HISTORY_KEY]).toBeUndefined();

    expect(new URLSearchParams(window.location.search).get('chat')).toBe(
      'session-new',
    );
    expect(window.history.state.__stationNavigationIndex).toEqual(
      expect.any(Number),
    );
    expect(close).not.toHaveBeenCalled();
  });

  test('the collapsed layer takes its own navigation index, not the one beneath it', async () => {
    // Establish both entries through the store so the indices are the ones it
    // really assigns, rather than a hand-written pair that agrees by luck.
    navigationStore.navigate('/projects/alpha', { chat: 'session-old' });
    const beneathIndex = window.history.state.__stationNavigationIndex;

    const dispose = registerDialogHistory('index-probe', vi.fn());
    navigationStore.updateParams({ chat: 'session-new' });
    dispose();
    for (let tick = 0; tick < 50; tick += 1) {
      if (window.history.state[DIALOG_HISTORY_KEY] === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    // The residue holds a URL the entry beneath does not, so it must not also
    // hold that entry's index: equal indices are the delta-0 the store reads
    // as "nothing traversed".
    expect(window.history.state.__stationNavigationIndex).toBe(
      beneathIndex + 1,
    );
  });

  test('a Back off the collapsed layer consults the unsaved-changes guard', async () => {
    navigationStore.navigate('/projects/alpha', { chat: 'session-old' });

    const dispose = registerDialogHistory('guard-probe', vi.fn());
    navigationStore.updateParams({ chat: 'session-new' });
    dispose();
    for (let tick = 0; tick < 50; tick += 1) {
      if (window.history.state[DIALOG_HISTORY_KEY] === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    // Registered the way `useUnsavedGuard` registers one. A guard that is
    // never consulted is how a dirty editor gets abandoned silently, so this
    // asserts the call, not the destination.
    const guard = vi.fn((continueNavigation: () => void) =>
      continueNavigation(),
    );
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('dialog-collapse-draft'),
      guard,
    );
    try {
      window.history.back();
      for (let tick = 0; tick < 60; tick += 1) {
        if (guard.mock.calls.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(guard).toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  test('a history write that throws leaves the store index where it was', async () => {
    navigationStore.navigate('/projects/alpha', { chat: 'session-old' });
    const beneathIndex = window.history.state.__stationNavigationIndex;

    const dispose = registerDialogHistory('throwing-probe', vi.fn());
    navigationStore.updateParams({ chat: 'session-new' });

    // WebKit rate-limits history mutations with a SecurityError. The store
    // must not be left one ahead of a write that never landed.
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    const replaceState = vi
      .spyOn(window.history, 'replaceState')
      .mockImplementation(() => {
        throw new Error('SecurityError: history rate limit');
      });
    dispose();
    await new Promise((resolve) => setTimeout(resolve, 20));
    replaceState.mockRestore();
    process.off('uncaughtException', onUncaught);

    // The next entry this store pushes reports where its bookkeeping actually
    // stood; a commit that ran anyway would show up here as a skipped index.
    navigationStore.navigate('/projects/beta');
    expect(window.history.state.__stationNavigationIndex).toBe(
      beneathIndex + 1,
    );
  });

  test('a reused dialog id survives a collapse, so its next Back reaches its own entry', async () => {
    navigationStore.navigate('/projects/alpha', { chat: 'session-old' });

    const dispose = registerDialogHistory('reused-id', vi.fn());
    navigationStore.updateParams({ chat: 'session-new' });
    dispose();
    for (let tick = 0; tick < 50; tick += 1) {
      if (window.history.state[DIALOG_HISTORY_KEY] === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    // Reopening under the same id is the ordinary case, not an edge one —
    // 'mobile-task-switcher' is a constant. A collapse that armed an orphan
    // for the id would make this entry get skipped rather than landed on.
    const disposeAgain = registerDialogHistory('reused-id', vi.fn());
    expect(window.history.state[DIALOG_HISTORY_KEY]).toBe('reused-id');

    // Somewhere beyond the dialog, so the next Back lands ON its entry rather
    // than on the one beneath it.
    window.history.pushState(
      { __stationNavigationIndex: 99 },
      '',
      '/projects/alpha?chat=session-new&probe=1',
    );

    window.history.back();
    for (let tick = 0; tick < 60; tick += 1) {
      if (!window.location.search.includes('probe=1')) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(window.history.state[DIALOG_HISTORY_KEY]).toBe('reused-id');

    disposeAgain();
    for (let tick = 0; tick < 50; tick += 1) {
      if (window.history.state[DIALOG_HISTORY_KEY] === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });

  test('a dialog-mediated param change leaves one entry, so Back returns to the previous selection', async () => {
    navigationStore.navigate('/projects/alpha', { chat: 'session-old' });

    const dispose = registerDialogHistory('residue-probe', vi.fn());
    navigationStore.updateParams({ chat: 'session-new' });
    dispose();
    for (let tick = 0; tick < 50; tick += 1) {
      if (window.history.state[DIALOG_HISTORY_KEY] === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(new URLSearchParams(window.location.search).get('chat')).toBe(
      'session-new',
    );

    // The deliberate asymmetry: the switch cost one entry, so the phone Back
    // gesture returns to the chat the user came from instead of leaving the
    // surface entirely.
    window.history.back();
    for (let tick = 0; tick < 60; tick += 1) {
      if (navigationStore.getSnapshot().activeChat === 'session-old') break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(new URLSearchParams(window.location.search).get('chat')).toBe(
      'session-old',
    );
    expect(navigationStore.getSnapshot().activeChat).toBe('session-old');
  });
});

describe('navigationStore Settings query history', () => {
  test('retains the index through query normalization, exempts Settings Back, and guards route leave', async () => {
    window.history.replaceState({}, '', '/settings');
    window.dispatchEvent(new PopStateEvent('popstate'));
    navigationStore.updateParams({ dock: 'open' });
    expect(window.history.state.__stationNavigationIndex).toEqual(
      expect.any(Number),
    );

    navigationStore.navigate('/settings?dock=open&view=system');
    navigationStore.navigate('/settings?dock=open&view=appearance');
    const guard = vi.fn((continueNavigation: () => void) =>
      continueNavigation(),
    );
    const unregister = navigationStore.registerNavigationGuard(
      Symbol('settings-draft'),
      guard,
    );
    const restored = new Promise<void>((resolve) => {
      const unsubscribe = navigationStore.subscribe(() => {
        if (window.location.search.includes('view=system')) {
          unsubscribe();
          resolve();
        }
      });
    });

    window.history.back();
    await restored;
    expect(guard).not.toHaveBeenCalled();
    expect(window.location.search).toContain('view=system');
    navigationStore.navigate('/connections');
    expect(guard).toHaveBeenCalledOnce();
    unregister();
  });
});

describe('navigationStore legacy Activity canonicalization', () => {
  // #928: the store rewrites BEFORE deriving state, which is what keeps
  // `useUrlSelection` from ever seeing a retired pathname. Both retired
  // spellings now land on the surface's canonical deep link, so the derived
  // pathname is `/` and the surface travels in the query.
  test.each([
    '/sessions?session=x&anything=y',
    '/activity?session=x&anything=y',
  ])('rewrites %s before deriving navigation state', (legacy) => {
    window.history.replaceState({}, '', legacy);

    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(window.location.pathname + window.location.search).toBe(
      '/?surface=chat&session=x',
    );
    expect(navigationStore.getSnapshot().pathname).toBe('/');
  });
});

describe('navigationStore shell surface intents', () => {
  test('parses a surface intent and carries its shell params across route changes', () => {
    window.history.replaceState(
      {},
      '',
      '/?surface=chat&session=thread%2Falpha&focus=evidence',
    );
    window.dispatchEvent(new PopStateEvent('popstate'));

    expect(navigationStore.getSnapshot().surfaceIntent).toEqual({
      surfaceId: 'chat',
      sessionId: 'thread/alpha',
      focus: 'evidence',
    });

    navigationStore.navigate('/agents');
    expect(window.location.pathname + window.location.search).toBe(
      '/agents?surface=chat&session=thread%2Falpha&focus=evidence',
    );
  });
});

describe('navigationStore Workspace Pane selection history', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/projects/demo/layouts/workbench');
    navigationStore.navigate('/projects/demo/layouts/workbench', {
      pane: null,
    });
  });

  test('deep links, selections, Back, and Forward update the same snapshot', async () => {
    const listener = vi.fn();
    const unsubscribe = navigationStore.subscribe(listener);
    navigationStore.setActiveWorkspacePane('one', 'project:demo:workbench');
    navigationStore.setActiveWorkspacePane('two', 'project:demo:workbench');
    expect(navigationStore.getSnapshot().activeWorkspacePane).toBe('two');
    await new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      window.history.back();
    });
    expect(navigationStore.getSnapshot().activeWorkspacePane).toBe('one');
    await new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      window.history.forward();
    });
    expect(navigationStore.getSnapshot().activeWorkspacePane).toBe('two');
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  test('keeps a layout-qualified pane route out of the layout tab selection', () => {
    navigationStore.navigate(
      '/projects/demo/layouts/workbench/panes/pane%3Abuiltin%3Acoding%3Aterminal/workspace-coding-terminal',
    );

    expect(navigationStore.getSnapshot()).toMatchObject({
      selectedProject: 'demo',
      selectedProjectLayout: 'workbench',
      selectedLayout: 'workbench',
      activeTab: null,
    });
  });

  test('restores a layout-qualified Coding pane through browser history', async () => {
    const panePath =
      '/projects/demo/layouts/workbench/panes/pane%3Abuiltin%3Acoding/coding-1';
    navigationStore.navigate(panePath);
    navigationStore.navigate('/projects/demo');

    await new Promise<void>((resolve) => {
      window.addEventListener('popstate', () => resolve(), { once: true });
      window.history.back();
    });

    expect(navigationStore.getSnapshot()).toMatchObject({
      pathname: panePath,
      selectedProject: 'demo',
      selectedProjectLayout: 'workbench',
      selectedLayout: 'workbench',
      activeTab: null,
    });
  });
});

describe('navigationStore File Preview intent', () => {
  test('parses and serializes the canonical exact path and range', () => {
    navigationStore.navigate('/projects/demo/layouts/workbench', {
      previewPath: 'src/App.tsx',
      previewLineStart: '12',
      previewLineEnd: '18',
    });
    expect(navigationStore.getSnapshot().openFilePreviewIntent).toEqual({
      projectSlug: 'demo',
      path: 'src/App.tsx',
      lineRange: { start: 12, end: 18 },
    });

    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: {
        projectSlug: 'demo',
        path: 'src/App.tsx',
        lineRange: { start: 12, end: 18 },
      },
    });
    expect(new URL(window.location.href).search).toContain(
      'previewPath=src%2FApp.tsx',
    );
  });

  test('choosing a file in the layout already on screen replaces the entry; reaching another layout with one pushes', () => {
    navigationStore.navigate('/projects/demo/layouts/workbench', {
      previewPath: null,
      previewLineStart: null,
      previewLineEnd: null,
    });
    const index = navigationStore.getHistoryIndex();
    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/one.ts' },
    });
    expect(navigationStore.getHistoryIndex()).toBe(index);
    expect(new URL(window.location.href).search).toContain(
      'previewPath=src%2Fone.ts',
    );
    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/two.ts' },
    });
    expect(navigationStore.getHistoryIndex()).toBe(index);
    expect(new URL(window.location.href).search).toContain(
      'previewPath=src%2Ftwo.ts',
    );
    // Another layout is a page.
    navigationStore.setLayout('demo', 'scratchpad', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/two.ts' },
    });
    expect(navigationStore.getHistoryIndex()).toBe(index + 1);
    expect(window.location.pathname).toBe('/projects/demo/layouts/scratchpad');
  });

  test('a preview intent remembers who wrote it: the Files pane’s own write stays the pane’s through a later params write; a link’s or a re-read one is a link’s', () => {
    navigationStore.navigate('/projects/demo/layouts/workbench', {
      previewPath: null,
      previewLineStart: null,
      previewLineEnd: null,
    });
    expect(navigationStore.getSnapshot().openFilePreviewIntentFrom).toBe(
      'link',
    );
    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/own.ts' },
      from: 'pane',
    });
    expect(navigationStore.getSnapshot().openFilePreviewIntentFrom).toBe(
      'pane',
    );
    // The pane's selection written beside it keeps the name.
    navigationStore.updateParams({ pane: 'file-preview:x', paneScope: 's' });
    expect(navigationStore.getSnapshot().openFilePreviewIntent?.path).toBe(
      'src/own.ts',
    );
    expect(navigationStore.getSnapshot().openFilePreviewIntentFrom).toBe(
      'pane',
    );
    // A link to another file is a link's.
    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/link.ts' },
    });
    expect(navigationStore.getSnapshot().openFilePreviewIntentFrom).toBe(
      'link',
    );
    // So is the same path written by a link after the pane wrote it.
    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/own.ts' },
      from: 'pane',
    });
    navigationStore.setLayout('demo', 'workbench', {
      openFilePreviewIntent: { projectSlug: 'demo', path: 'src/own.ts' },
    });
    expect(navigationStore.getSnapshot().openFilePreviewIntentFrom).toBe(
      'link',
    );
  });
});

describe('normalizeDockMode (legacy persisted-value migration, #1043)', () => {
  test('passes current modes through', () => {
    expect(normalizeDockMode('left')).toBe('left');
    expect(normalizeDockMode('bottom')).toBe('bottom');
    expect(normalizeDockMode('right')).toBe('right');
  });

  test("maps the retired 'bottom-inline' name to 'bottom'", () => {
    expect(normalizeDockMode('bottom-inline')).toBe('bottom');
  });

  test('rejects junk, null, and undefined', () => {
    expect(normalizeDockMode('floating')).toBeNull();
    expect(normalizeDockMode('')).toBeNull();
    expect(normalizeDockMode(null)).toBeNull();
    expect(normalizeDockMode(undefined)).toBeNull();
  });
});

/**
 * archive#settings-revamp (docs/design/settings-architecture.md §3
 * "Chat/session", §6): `parseUrl`'s `dockMode` resolution gains
 * a device-scope fallback, and `setDockMode` (the convergence point for
 * both ⌘⇧M and the chat settings panel) writes it on every explicit choice.
 * Precedence pinned here: URL param > device setting > registry default.
 */
describe('navigationStore dockMode device-scope fallback', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    navigationStore.navigate('/', { dockSlotPlacement: null });
  });

  afterEach(() => {
    deviceSettingsStore.reset('dockSlotPlacement');
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  test('falls back to the remembered dock-slot placement when no URL param is present', () => {
    deviceSettingsStore.set('dockSlotPlacement', 'right');

    navigationStore.navigate('/', {});

    expect(navigationStore.getSnapshot().dockMode).toBe('right');
  });

  test('an explicit URL param wins over the device-scope setting', () => {
    deviceSettingsStore.set('dockSlotPlacement', 'right');

    navigationStore.navigate('/', { dockSlotPlacement: 'bottom' });

    expect(navigationStore.getSnapshot().dockMode).toBe('bottom');
  });

  test('falls back to "bottom" when neither a URL param nor a device setting is present', () => {
    navigationStore.navigate('/', {});

    expect(navigationStore.getSnapshot().dockMode).toBe('bottom');
  });

  test('setDockMode() writes both the URL param (existing behavior) and the device-scope default', () => {
    navigationStore.setDockMode('right');

    expect(navigationStore.getSnapshot().dockMode).toBe('right');
    expect(
      new URL(window.location.href).searchParams.get('dockSlotPlacement'),
    ).toBe('right');
    expect(deviceSettingsStore.get('dockSlotPlacement')).toBe('right');
  });

  test('persists left as a first-class URL and device preference', () => {
    navigationStore.setDockMode('left');

    expect(navigationStore.getSnapshot().dockMode).toBe('left');
    expect(
      new URL(window.location.href).searchParams.get('dockSlotPlacement'),
    ).toBe('left');
    expect(deviceSettingsStore.get('dockSlotPlacement')).toBe('left');
  });

  test('a later navigation with no URL param and no in-memory override picks up the persisted device default (last-set-wins-across-sessions)', () => {
    navigationStore.setDockMode('right');

    // Simulate a fresh navigation with no explicit URL param (e.g. a reload).
    navigationStore.navigate('/', { dockSlotPlacement: null });

    expect(navigationStore.getSnapshot().dockMode).toBe('right');
  });
});

/**
 * archive#settings-revamp: `parseUrl` only ran
 * at navigation time, so an external device-store change (Settings →
 * Import, or a cross-tab write) never reached a mounted view's `dockMode`
 * until the next unrelated navigation happened to re-run it. `navigationStore`
 * now subscribes to `deviceSettingsStore` directly (see the constructor and
 * `handleDeviceSettingsChange`) — these tests drive that subscription with
 * NO navigation in between the store write and the assertion.
 */
describe('navigationStore dockMode subscribes to live device-store changes (slice 4 review finding 1)', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
    navigationStore.navigate('/', { dockSlotPlacement: null });
  });

  afterEach(() => {
    deviceSettingsStore.reset('dockSlotPlacement');
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  test('a device-store change updates the resolved dockMode with NO navigation, when no URL param governs', () => {
    expect(navigationStore.getSnapshot().dockMode).toBe('bottom');

    deviceSettingsStore.set('dockSlotPlacement', 'right');

    expect(navigationStore.getSnapshot().dockMode).toBe('right');
  });

  test('a device-store change is a no-op when an explicit URL param already governs', () => {
    navigationStore.navigate('/', { dockSlotPlacement: 'bottom' });
    expect(navigationStore.getSnapshot().dockMode).toBe('bottom');

    deviceSettingsStore.set('dockSlotPlacement', 'right');

    expect(navigationStore.getSnapshot().dockMode).toBe('bottom');
  });

  test('a later device-settings change takes effect after navigating away from an earlier URL placement', () => {
    navigationStore.setDockMode('right');
    navigationStore.navigate('/', { dockSlotPlacement: null });
    deviceSettingsStore.set('dockSlotPlacement', 'left');

    expect(navigationStore.getSnapshot().dockMode).toBe('left');
  });

  test('a cross-tab storage event for the device envelope updates the resolved dockMode', () => {
    expect(navigationStore.getSnapshot().dockMode).toBe('bottom');

    const externalEnvelope = {
      version: 2,
      values: { dockSlotPlacement: 'right' },
    };
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify(externalEnvelope),
    );
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'station-device-settings-v1',
        newValue: JSON.stringify(externalEnvelope),
        storageArea: localStorage,
      }),
    );

    expect(navigationStore.getSnapshot().dockMode).toBe('right');
  });

  test('a same-value device-store change does not notify subscribers (no-op propagates from the store)', () => {
    // Registry default is already 'bottom' — set is a true no-op.
    const listener = vi.fn();
    const unsubscribe = navigationStore.subscribe(listener);

    deviceSettingsStore.set('dockSlotPlacement', 'bottom');

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe('navigationStore route-change query hygiene (6-OPS-30)', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    navigationStore.navigate('/');
  });

  test('drops the source route’s params when the pathname changes', () => {
    // Measured, three independent instances in one run:
    //   /settings?view=notifications  → /notifications?view=notifications
    //   /settings?view=knowledge      → /connections/knowledge?view=knowledge
    //   /settings?view=developer-tools → ⌘K → a surface?view=developer-tools
    // Harmless only while the destination ignores what it inherited;
    // /notifications already reads ?category= from the URL.
    window.history.replaceState({}, '', '/settings?view=notifications');
    navigationStore.navigate('/notifications');
    expect(window.location.pathname + window.location.search).toBe(
      '/notifications',
    );

    window.history.replaceState({}, '', '/settings?view=developer-tools');
    navigationStore.navigate('/agents');
    expect(window.location.search).toBe('');
  });

  test('keeps a param the caller supplies for the destination', () => {
    window.history.replaceState({}, '', '/settings?view=appearance');
    navigationStore.navigate('/agents', { session: 'thread-1' });
    expect(window.location.pathname + window.location.search).toBe(
      '/agents?session=thread-1',
    );
  });

  test('keeps shell-scoped params, which describe the dock and not the route', () => {
    // The chat dock is persistent chrome: it does not close, un-maximize or
    // change font size because the page behind it changed.
    window.history.replaceState(
      {},
      '',
      '/settings?view=appearance&dock=open&maximize=true&fontSize=15',
    );
    navigationStore.navigate('/agents');
    const params = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toBe('/agents');
    expect(params.get('dock')).toBe('open');
    expect(params.get('maximize')).toBe('true');
    expect(params.get('fontSize')).toBe('15');
    expect(params.get('view')).toBeNull();
  });

  test('strips a surface intent fragment without its surface on route changes', () => {
    window.history.replaceState({}, '', '/settings?session=x&focus=evidence');
    navigationStore.navigate('/projects');
    expect(window.location.pathname + window.location.search).toBe('/projects');
  });

  test('carries a complete surface intent on route changes', () => {
    window.history.replaceState(
      {},
      '',
      '/settings?surface=chat&session=x&focus=evidence',
    );
    navigationStore.navigate('/projects');
    expect(window.location.pathname + window.location.search).toBe(
      '/projects?surface=chat&session=x&focus=evidence',
    );
  });

  test('does not retain a surface intent fragment when the caller clears its surface', () => {
    window.history.replaceState({}, '', '/projects?surface=chat&session=x');
    navigationStore.navigate('/settings', { surface: null });
    expect(window.location.pathname + window.location.search).toBe('/settings');
  });

  // Swapping one surface for another is the same loss of ownership as clearing
  // it: Activity's session/focus must not be re-attached to Chat. Asserting
  // only that *a* surface survives cannot tell these apart.
  test('drops a surface intent fragment when the target pathname carries a different surface', () => {
    window.history.replaceState(
      {},
      '',
      '/projects?surface=chat&session=x&focus=evidence',
    );
    navigationStore.navigate('/?surface=home');
    const params = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toBe('/');
    expect(params.get('surface')).toBe('home');
    expect(params.get('session')).toBeNull();
    expect(params.get('focus')).toBeNull();
  });

  test('drops a surface intent fragment when structured params carry a different surface', () => {
    window.history.replaceState(
      {},
      '',
      '/projects?surface=chat&session=x&focus=evidence',
    );
    navigationStore.navigate('/settings', { surface: 'home' });
    const params = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toBe('/settings');
    expect(params.get('surface')).toBe('home');
    expect(params.get('session')).toBeNull();
    expect(params.get('focus')).toBeNull();
  });

  test('keeps a surface intent fragment when the target pathname restates the same surface', () => {
    window.history.replaceState(
      {},
      '',
      '/projects?surface=chat&session=x&focus=evidence',
    );
    navigationStore.navigate('/settings?surface=chat');
    const params = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toBe('/settings');
    expect(params.get('surface')).toBe('chat');
    expect(params.get('session')).toBe('x');
    expect(params.get('focus')).toBe('evidence');
  });

  test('leaves the query alone when only params change on the same route', () => {
    window.history.replaceState({}, '', '/settings?view=appearance');
    navigationStore.navigate('/settings', { highlight: 'theme' });
    const params = new URLSearchParams(window.location.search);
    expect(params.get('view')).toBe('appearance');
    expect(params.get('highlight')).toBe('theme');
  });

  test.each([
    ['web', 'http://localhost/agents/new'],
    ['Tauri', 'tauri://localhost/agents/new'],
  ])(
    'keeps an internal query target out of the pathname on %s',
    (_platform, base) => {
      const target = parseNavigationTarget(
        '/connections?section=engines',
        base,
      );
      expect(target.pathname).toBe('/connections');
      expect(target.searchParams.get('section')).toBe('engines');
    },
  );

  test.each([
    ['web', 'http://localhost/agents/new'],
    ['Tauri', 'tauri://localhost/agents/new'],
  ])('preserves repeated destination params on %s', (_platform, base) => {
    const target = parseNavigationTarget(
      '/notifications?category=a&category=b',
      base,
    );
    expect(target.searchParams.getAll('category')).toEqual(['a', 'b']);
  });

  test('preserves repeated params through direct navigation and ui:navigate', () => {
    navigationStore.navigate('/notifications?category=a&category=b');
    expect(
      new URL(window.location.href).searchParams.getAll('category'),
    ).toEqual(['a', 'b']);

    handleUiNavigate({ path: '/notifications?category=c&category=d' });
    expect(
      new URL(window.location.href).searchParams.getAll('category'),
    ).toEqual(['c', 'd']);
  });

  test('structured params deliberately override every repeated destination value', () => {
    navigationStore.navigate('/notifications?category=a&category=b', {
      category: 'override',
    });
    expect(
      new URL(window.location.href).searchParams.getAll('category'),
    ).toEqual(['override']);
  });

  test('routes the old Agent editor engine setup target to the Engines item', () => {
    navigationStore.navigate('/connections?section=engines');

    expect(window.location.pathname + window.location.search).toBe(
      '/customize/engines',
    );
    expect(navigationStore.getSnapshot().pathname).toBe('/customize/engines');
    expect(
      resolveViewFromPath(
        getLegacyPathRedirect('/connections?section=engines')!,
      ),
    ).toEqual({ type: 'connections-engines' });
  });
});

describe('the Customize page by address', () => {
  /** Waits for the store to settle on a popstate-driven path. */
  async function settleOn(pathname: string) {
    for (let tick = 0; tick < 60; tick += 1) {
      if (navigationStore.getSnapshot().pathname === pathname) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  const ITEMS = [
    ['/customize', { type: 'customize' }],
    ['/agents', { type: 'agents' }],
    ['/guidance?tab=skills', { type: 'guidance', tab: 'skills' }],
    ['/customize/engines', { type: 'connections-engines' }],
    ['/customize/providers', { type: 'connections-models' }],
    ['/customize/tools', { type: 'connections-tools' }],
    ['/customize/knowledge', { type: 'connections-knowledge' }],
  ] as const;
  const here = () => `${window.location.pathname}${window.location.search}`;

  /** Waits for a popstate-driven move to land on `address`. */
  async function settleAt(address: string) {
    for (let tick = 0; tick < 60; tick += 1) {
      if (here() === address) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  test('opens each item by address, and Back and Forward walk one item per press', async () => {
    navigationStore.navigate('/');
    for (const [address, view] of ITEMS) {
      navigationStore.navigate(address);
      expect(here()).toBe(address);
      expect(resolveViewFromPath(here())).toEqual(view);
    }
    for (let index = ITEMS.length - 2; index >= 0; index -= 1) {
      const [address, view] = ITEMS[index]!;
      window.history.back();
      await settleAt(address);
      expect(here()).toBe(address);
      await settleOn(address.split('?')[0]!);
      expect(resolveViewFromPath(here())).toEqual(view);
    }
    for (let index = 1; index < ITEMS.length; index += 1) {
      const [address, view] = ITEMS[index]!;
      window.history.forward();
      await settleAt(address);
      expect(here()).toBe(address);
      expect(resolveViewFromPath(here())).toEqual(view);
    }
  });

  test.each([
    ['/connections', '/customize'],
    ['/connections/models', '/customize/providers'],
    ['/connections/providers/openai', '/customize/providers/openai'],
    ['/connections/engines/claude', '/customize/engines/claude'],
    ['/connections/tools', '/customize/tools'],
    ['/connections/knowledge', '/customize/knowledge'],
  ])(
    'an old Connections address %s lands on %s in one history entry',
    async (legacy, current) => {
      navigationStore.navigate('/notifications');
      navigationStore.navigate(legacy);
      expect(window.location.pathname).toBe(current);
      expect(navigationStore.getSnapshot().pathname).toBe(current);
      // The redirect replaced the old address rather than stacking on it, so
      // Back leaves the item instead of bouncing through the redirect.
      window.history.back();
      await settleOn('/notifications');
      expect(navigationStore.getSnapshot().pathname).toBe('/notifications');
    },
  );
});
