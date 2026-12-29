// @vitest-environment jsdom
/**
 * Home, installed but not signed in (first-run-03, first-run-04): Start reads
 * "Sign in and start", the message is kept while the engine's own sign-in runs,
 * and once the engine says it is signed in the message is handed to the chat dock
 * on that engine's Agent, which is also the default for new chats.
 *
 * The page is real (composer, engine rows, sign-in sheet, selection model). The
 * engine is a fake behind the SDK hooks: it is signed out until the code a
 * person pastes arrives, as the CLI's own login behaves, and the lists Station
 * reads show it signed in only once they are read again. Nothing signs a real
 * engine in or sends a turn to one.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createRef, useEffect, useRef } from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import {
  newChatDefaultReservedForTests,
  resetRecordNewChatDefaultForTests,
} from '../../../hooks/useRecordNewChatDefault';
import { resetStartChoicesForTests } from '../../../hooks/useStartSelection';
import { resetWaitingStartsForTests } from '../../../lib/waiting-start';
import { resetEngineState } from './fakeSignInEngine';

/** The fake engine, and what Station has read of it (shared with the dock's integration test). */
const {
  engine,
  useEngineVersion,
  withCodex,
  withOpenCode,
  connections,
  agents,
} = await vi.hoisted(() => import('./fakeSignInEngine'));

vi.mock('../../../contexts/AccountPreferencesContext', () => ({
  useAccountPreferences: () => ({
    status: 'account',
    saving: false,
    data: { schemaVersion: 1, values: {} },
  }),
}));
vi.mock('../../../contexts/ConfigContext', () => ({
  useConfig: () => {
    useEngineVersion();
    return engine.state.config;
  },
}));
vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: engine.state.authorityKey,
    isCurrent: () => true,
  }),
}));
vi.mock('../../../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({
    deviceClass: 'host',
    hostName: 'Studio Mac',
  }),
}));
vi.mock('../../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ data: { externalEngines: [] } }),
  useEngineRecheck: () => async () => ({ observed: false }),
}));
/** A chat that is opened in the dock takes the place of Home's box. */
const inDock = vi.hoisted(() => ({ chat: null as string | null }));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen: inDock.chat !== null,
    activeChat: inDock.chat,
    selectedProject: null,
    selectedProjectLayout: null,
    setDockState: vi.fn(),
  }),
}));
vi.mock('../../../contexts/ActiveChatsContext', () => ({
  activeChatsStore: { getSnapshot: () => ({}) },
}));
// Opening the sign-in page is the platform's job; the test records the link.
vi.mock('../../../platform/openExternalLink', () => ({
  openExternalLink: async (link: string) => {
    engine.state.opened.push(link);
  },
}));
vi.mock('@kontourai/station-sdk/authority-observation', () => ({
  getAuthorityObservation: async () => ({
    schemaVersion: 'station.authority-observation/v1',
    environmentId: 'env-sign-in',
    principal: { kind: 'human', id: 'owner' },
    grant: engine.state.grant,
  }),
}));

/** The engine's own login for its default account, as the routes answer it. */
vi.mock('@kontourai/station-sdk/engine-accounts', () => {
  const accountsBody = (signedIn: boolean) => ({
    engine: 'claude',
    activeProfileRef: engine.state.activeProfileRef,
    ...(engine.state.allowed === undefined
      ? {}
      : { allowed: { signIn: engine.state.allowed } }),
    accounts: [
      {
        ref: null,
        label: 'Default account',
        namespace: engine.state.namespace,
        signInAllowed: engine.state.allowed ?? true,
        authState: signedIn ? 'authenticated' : 'unauthenticated',
        login: engine.state.mechanism,
        ...(engine.state.terminalSaid === undefined
          ? {}
          : { terminalSignIn: engine.state.terminalSaid }),
        ...(engine.state.signInUnavailable
          ? { signInUnavailable: engine.state.signInUnavailable }
          : {}),
      },
    ],
  });
  const isLive = (login: Record<string, unknown> | null) =>
    !!login &&
    ['starting', 'awaiting-code', 'awaiting-approval', 'verifying'].includes(
      String(login.phase),
    );
  const ownerOf = (attemptId: string) =>
    engine.state.loginOwner === attemptId
      ? 'yours'
      : isLive(engine.state.login)
        ? 'other'
        : 'none';
  type Action =
    | { kind: 'start'; attemptId?: string; namespace?: string }
    | { kind: 'code'; code: string; attemptId?: string }
    | { kind: 'cancel'; attemptId?: string };
  const run = async (action: Action, scope?: { authorityKey: string }) => {
    engine.state.requests.push({
      kind: action.kind,
      authorityKey: scope?.authorityKey ?? 'unknown',
    });
    if (action.kind === 'start')
      engine.state.startNamespaces.push(
        'namespace' in action ? action.namespace : undefined,
      );
    if (action.kind === 'cancel' && engine.state.holdCancel)
      await engine.state.holdCancel;
    if (action.kind === 'start') {
      if (action.attemptId) engine.state.attemptIds.push(action.attemptId);
      // The request is on its way: nothing is registered until it settles.
      if (engine.state.holdStart) await engine.state.holdStart;
      // A start whose attempt was cancelled meanwhile never starts anything.
      if (
        action.attemptId &&
        engine.state.cancelledAttemptIds.includes(action.attemptId)
      )
        return { login: null, attempt: 'none' };
      // The server compares the namespace the person was shown with the current one.
      if (
        action.kind === 'start' &&
        'namespace' in action &&
        action.namespace !== engine.state.namespace
      ) {
        engine.state.namespaceRefusals += 1;
        throw Object.assign(
          new Error(
            'Where this engine keeps its sign-in changed since you opened this. Open the sign-in again.',
          ),
          { code: 'sign_in_namespace_changed' },
        );
      }
      if (engine.state.meetForeign) {
        engine.state.meetForeign = false;
        engine.state.loginOwner = 'someone-else';
        engine.state.login = {
          engine: 'claude',
          mechanism: 'browser-code',
          phase: 'awaiting-code',
          verificationUri: engine.state.verificationUri,
        };
        engine.emit();
        return { login: engine.state.login, attempt: 'other' };
      }
    }
    if (action.kind === 'start' && engine.state.failNext) {
      engine.state.starts += 1;
      engine.state.failNext = false;
      engine.state.loginOwner = action.attemptId ?? null;
      engine.state.login = {
        engine: 'claude',
        mechanism: 'browser-code',
        phase: 'failed',
        reason: 'Claude Code stopped before it said you’re signed in.',
      };
    } else if (action.kind === 'start') {
      engine.state.starts += 1;
      engine.state.loginOwner = action.attemptId ?? null;
      engine.state.login =
        engine.state.mechanism === 'device-code'
          ? {
              engine: 'codex',
              mechanism: 'device-code',
              phase: 'awaiting-approval',
              verificationUri: 'https://auth.openai.com/codex/device',
              userCode: 'ABCD-1234',
            }
          : {
              engine: 'claude',
              mechanism: 'browser-code',
              phase: 'awaiting-code',
              verificationUri: engine.state.verificationUri,
            };
    } else if (action.kind === 'code') {
      engine.state.codeAttemptIds.push(action.attemptId);
      // A code goes to the login of the attempt that is waiting for it.
      if (
        !action.attemptId ||
        engine.state.loginOwner !== action.attemptId ||
        !isLive(engine.state.login) ||
        engine.state.codeEnded
      ) {
        if (engine.state.codeEnded)
          engine.state.login = {
            engine: 'claude',
            mechanism: 'browser-code',
            phase: 'failed',
            reason: 'Claude Code stopped before it said you’re signed in.',
          };
        engine.state.codeEnded = false;
        engine.emit();
        throw new Error('This sign-in is no longer accepting a code.');
      }
      if (engine.state.rejectCode)
        // The route's own sentence, raised as a plain error as the SDK raises it.
        throw new Error('Paste the code shown by Claude.');
      engine.state.codes.push(action.code);
      // The CLI exits and its status now says signed in.
      engine.state.signedIn = true;
      engine.state.login = {
        engine: 'claude',
        mechanism: 'browser-code',
        phase: 'completed',
      };
    } else {
      engine.state.cancels += 1;
      if (action.attemptId)
        engine.state.cancelledAttemptIds.push(action.attemptId);
      // Only the login that attempt started is stopped.
      if (!action.attemptId || engine.state.loginOwner === action.attemptId) {
        engine.state.login = {
          engine: 'claude',
          mechanism: 'browser-code',
          phase: 'cancelled',
        };
      }
    }
    engine.emit();
    return {
      login: engine.state.login,
      attempt:
        action.kind === 'start' && action.attemptId
          ? ownerOf(action.attemptId)
          : 'none',
    };
  };
  return {
    fetchEngineAccounts: async () => {
      engine.state.verifyReads += 1;
      if (engine.state.holdVerify) await engine.state.holdVerify;
      if (engine.state.verifyThrows) throw new Error('read failed');
      return accountsBody(engine.state.signedIn);
    },
    useEngineAccountsQuery: () => {
      useEngineVersion();
      return {
        // What the last read said. The sheet's own re-check is what reads the
        // engine again: nothing here publishes a sign-in by itself.
        data:
          engine.state.accountsError || engine.state.accountsHeld
            ? undefined
            : accountsBody(engine.state.accountsSeenSignedIn),
        isLoading: engine.state.accountsHeld,
        isError: engine.state.accountsError,
        // A cached answer is not a read this reader made: its own read is
        // still on its way.
        isSuccess:
          !engine.state.accountsError &&
          !engine.state.accountsHeld &&
          !engine.state.accountsCached,
        error: engine.state.accountsError ? new Error('Unavailable.') : null,
        refetch: async () => {
          engine.state.accountsSeenSignedIn = engine.state.signedIn;
          engine.emit();
          return {};
        },
      };
    },
    useEngineAccountUsageQuery: () => ({ data: undefined }),
    useEngineAccountLoginQuery: (
      _id: string,
      _ref: string | null,
      _scope: unknown,
      enabled: boolean,
    ) => {
      useEngineVersion();
      return {
        data: enabled ? engine.state.login : undefined,
        isLoading: false,
        isError: false,
        refetch: async () => ({}),
      };
    },
    useEngineAccountAttemptQuery: (
      _id: string,
      _scope: unknown,
      attemptId: string,
      enabled: boolean,
    ) => {
      useEngineVersion();
      return {
        data: enabled
          ? { login: engine.state.login, attempt: ownerOf(attemptId) }
          : undefined,
        isLoading: false,
        isError: false,
        refetch: async () => ({}),
      };
    },
    useEngineAccountLoginMutation: (
      _id: string,
      _ref: string | null,
      scope: { authorityKey: string },
    ) => ({
      isPending: false,
      reset: () => undefined,
      mutateAsync: (action: Action) => run(action, scope),
      mutate: (
        action: Action,
        options?: {
          onSuccess?: (result: unknown) => void;
          onSettled?: () => void;
          onError?: (error: unknown) => void;
        },
      ) => {
        void run(action, scope)
          .then((result) => options?.onSuccess?.(result))
          .catch((error: unknown) => options?.onError?.(error))
          .then(() => options?.onSettled?.());
      },
    }),
  };
});

vi.mock('@kontourai/station-sdk', () => ({
  useNewChatDefaultCapability: () => ({ data: true }),
  useRecordNewChatDefaultMutation: () => ({
    mutate: (
      value: { agent: string; reason: string },
      options?: { onSettled?: () => void },
    ) => {
      engine.state.recorded.push(value);
      queueMicrotask(() => options?.onSettled?.());
      engine.state.config = { ...engine.state.config, newChatDefault: value };
      engine.emit();
    },
  }),
  useEngineConnectionsQuery: () => {
    useEngineVersion();
    return {
      data: connections(),
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: async () => {
        engine.read();
        return {};
      },
    };
  },
  useConnectAndMaterializeEngineMutation: () => ({ mutate: vi.fn() }),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'start-workspace-choice', enabled: project.workspacePreview }],
  }),
  useSshEnvironmentsQuery: () => ({
    data: [],
    isSuccess: true,
    isError: false,
  }),
  usePeerCredentialsQuery: () => ({
    data: [],
    isSuccess: true,
    isError: false,
  }),
  useAgentsQuery: () => {
    useEngineVersion();
    return {
      data: agents(),
      catalogState: withCodex.onlyAgent ? 'reconciling' : undefined,
      isFetching: false,
      isSuccess: true,
      isError: false,
      error: null,
      dataUpdatedAt: 0,
      refetch: async () => {
        engine.read();
        return {};
      },
    };
  },
  useProjectRunLocationsQuery: () => ({
    data: undefined,
    isFetching: false,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectsQuery: () => ({
    data: project.worktreeBase
      ? [
          {
            id: 'fixture-project',
            slug: 'example',
            name: 'Example',
            workingDirectory: '/project',
          },
        ]
      : [],
    isLoading: false,
    isFetching: false,
    isSuccess: true,
    isError: false,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectQuery: () => ({
    data: {},
    isFetching: false,
    isSuccess: true,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectChatDefaultsQuery: (slug: string) => {
    useEngineVersion();
    return {
      data:
        slug && project.worktreeBase
          ? {
              worktreeBase: project.worktreeBase,
              workspaceChoice: project.workspaceAvailable
                ? {
                    defaultMode: 'worktree',
                    locked: false,
                    worktreeBase: project.worktreeBase,
                  }
                : undefined,
              model: { selection: 'fixed', lastUsed: [] },
              approvalMode: {
                selection: 'fixed',
                resolved: { source: 'none' },
              },
            }
          : undefined,
      isFetching: false,
      isPending: false,
      refetch: async () => ({}),
    };
  },
  useModelPickerCatalogQuery: () => {
    useEngineVersion();
    return {
      data: { agentConnections: connections(), modelConnections: [] },
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: async () => {
        engine.read();
        return {};
      },
    };
  },
  useACPConnectionsQuery: () => ({
    data: [],
    isFetching: false,
    error: null,
    refetch: async () => ({}),
  }),
  useProjectLayoutQuery: () => ({ data: undefined }),
  useSkillExperienceInventoryQuery: () => ({
    data: { experiences: [], diagnostics: [] },
    isPending: false,
    error: null,
    refetch: vi.fn(),
  }),
  useMaterializeEngineAgentMutation: () => ({ mutateAsync: vi.fn() }),
  telemetry: { track: vi.fn() },
}));

const { sendBoundFirstMessage } = await import(
  '../../chat-dock/boundFirstSend'
);
const { useChatDockOverlays } = await import(
  '../../chat-dock/useChatDockOverlays'
);
const { admitBoundNewChatIntent, readNewChatIntent, stationIdentityKey } =
  await import('../../../lib/newChatIntent');
const { HomeStartComposer, resetHeldHomeDraftsForTests } = await import(
  '../HomeStartComposer'
);
const { FoundEngines, useFoundEngines } = await import('../FoundEngines');
const { FirstRunStartProvider } = await import('../first-run-start');

/** Home with nothing installed asks for an engine before anything is typed. */
const nothingInstalled = { on: false };
const project: {
  worktreeBase?: 'commit' | 'no-commits';
  workspacePreview: boolean;
  workspaceAvailable?: boolean;
} = { workspacePreview: false };

function FirstRunHome() {
  const found = useFoundEngines();
  return (
    <FirstRunStartProvider found={found} enabled>
      <HomeStartComposer
        firstSession
        chooseEngineFirst={nothingInstalled.on}
        projectSlug={project.worktreeBase ? 'example' : undefined}
        lede={found.lede}
      />
      <FoundEngines
        found={found}
        onAddProject={vi.fn()}
        onConnectElse={vi.fn()}
      />
    </FirstRunStartProvider>
  );
}

/** The dock, as ChatDock is: it takes the intent a start dispatches. */
const intents: Array<CustomEvent> = [];
/** What the stand-in dock does with a bound start it takes. */
const dockDecides = {
  result: 'verified' as 'verified' | 'refused',
  /** What had been recorded as the default when the dock decided. */
  recordedAtDecision: [] as Array<{ agent: string; reason: string }>,
};
/**
 * Use the real overlay state of the dock (`useChatDockOverlays`) in place of the
 * stand-in: it takes the intent through the real admission, opens the draft, and
 * closes it as started the way the dock's `onSelect` does once it has accepted.
 */
const realDock = {
  on: false,
  outcome: 'started' as 'started' | 'dismissed',
  // What Station says about the chat's first send.
  admission: 'accepted' as 'accepted' | 'not-invoked',
};
const dock = (event: Event) => {
  if (realDock.on) return;
  event.preventDefault();
  intents.push(event as CustomEvent);
  const detail = (event as CustomEvent).detail;
  dockDecides.recordedAtDecision = [...engine.state.recorded];
  detail.onBoundStart?.(dockDecides.result);
};

function RealOverlayDock() {
  const overlays = useChatDockOverlays({
    isMobile: false,
    composerMenuTriggerRef: createRef<HTMLButtonElement>(),
    setDeviceSetting: vi.fn(),
    setShowNewChatModalState: vi.fn(),
    hasConversationIntent: true,
    onReaderIntent: vi.fn(),
  });
  const latest = useRef(overlays);
  latest.current = overlays;
  useEffect(() => {
    const take = (event: Event) => {
      const intent = admitBoundNewChatIntent(
        readNewChatIntent(event),
        stationIdentityKey({
          apiBase: 'http://station.test',
          authorityKey: engine.state.authorityKey,
        }),
      );
      event.preventDefault();
      intents.push(event as CustomEvent);
      latest.current.setShowNewChatModal(true, intent);
      // The dock accepted the start and closes its draft: as started, or (the
      // refusal case) dismissed.
      // The dock takes the verdict when it starts the chat, closes its draft,
      // and reports the start only when the first send is answered.
      const taken = latest.current.takeNewChatBoundStart();
      queueMicrotask(() => {
        latest.current.setShowNewChatModal(false, undefined, realDock.outcome);
        if (realDock.outcome === 'started')
          void sendBoundFirstMessage(
            async (admit) => {
              // Station's answer arrives after the chat opened.
              await new Promise<void>((resolve) => setTimeout(resolve, 20));
              admit(realDock.admission);
              return realDock.admission === 'accepted';
            },
            (verdict) => taken?.(verdict),
          );
      });
    };
    window.addEventListener('station:open-new-chat', take);
    return () => window.removeEventListener('station:open-new-chat', take);
  }, []);
  return null;
}

function renderHome() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{ status: 'verified', namespace: 'ns-1', observation: null }}
      >
        <FirstRunHome />
        {realDock.on && <RealOverlayDock />}
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
  );
}

const DRAFT = 'Add a health check endpoint to the notes API and a test for it';
const message = () =>
  screen.getByRole('textbox', { name: 'What would you like done?' });

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  resetEngineState();
  inDock.chat = null;
  nothingInstalled.on = false;
  project.worktreeBase = undefined;
  project.workspacePreview = false;
  project.workspaceAvailable = false;
  intents.length = 0;
  dockDecides.result = 'verified';
  dockDecides.recordedAtDecision = [];
  realDock.on = false;
  realDock.outcome = 'started';
  realDock.admission = 'accepted';
  window.addEventListener('station:open-new-chat', dock);
  resetStartChoicesForTests();
  resetRecordNewChatDefaultForTests();
  resetHeldHomeDraftsForTests();
  // A previous Home can leave an unsent message in this tab on unmount.
  resetWaitingStartsForTests();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(async () => {
  window.removeEventListener('station:open-new-chat', dock);
  cleanup();
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
});

describe('Nothing installed', () => {
  test('the composer waits for a choice: Start is disabled with its reason beside it, nothing is sent, and the message is kept', async () => {
    nothingInstalled.on = true;
    const { container } = renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });

    const start = (await screen.findByRole('button', {
      name: 'Start',
    })) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    const reason = screen.getByText('Choose an engine above to start');
    expect(start.getAttribute('aria-describedby')).toBe(reason.id);
    // Typed words stay, the heading is the cards', and no engine can be picked here.
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Chat setup' })).toBeNull();
    // Even an Enter in the field starts nothing.
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
  });

  test('without that, the same page starts as it always did', async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    expect(screen.queryByText('Choose an engine above to start')).toBeNull();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Start your first conversation',
      }),
    ).toBeTruthy();
  });
});

describe('Sign in and start', () => {
  test('Start becomes "Sign in and start", names what signing in decides, and keeps the message', async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });

    const button = await screen.findByRole('button', {
      name: 'Sign in and start',
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    // The hint says the message is kept and that the default will be set.
    expect(
      screen.getByText(/Your message is kept while you sign in\./).textContent,
    ).toContain('Claude Code becomes the default for new chats');
    // Nothing is decided or sent by looking.
    expect(engine.state.starts).toBe(0);
    expect(intents).toHaveLength(0);
  });

  test.each([
    ['nothing saved', {}, 'Checking which Agent will start'],
    [
      'Claude Code saved',
      { newChatDefault: { agent: 'claude', reason: 'chosen' } },
      'Checking Claude Code…',
    ],
  ])(
    'no engine is offered for sign-in before every Agent is back, then the right one (%s)',
    async (_saved, config, checking) => {
      engine.state.config = config;
      // Codex comes back first; Claude Code is the one to sign in to.
      withCodex.on = true;
      withCodex.onlyAgent = true;
      renderHome();
      fireEvent.change(message(), { target: { value: DRAFT } });
      const form = screen.getByRole('form', { name: 'Start work' });
      expect(
        await within(form).findByRole('status', { name: checking }),
      ).toBeTruthy();
      expect(
        within(form).queryByRole('button', { name: 'Sign in and start' }),
      ).toBeNull();
      expect(form.textContent).not.toContain('Codex');

      withCodex.onlyAgent = false;
      act(() => engine.emit());
      await within(form).findByRole('button', { name: 'Sign in and start' });
      expect(form.textContent).toContain('Claude Code');
      expect(form.textContent).not.toContain('Codex');
      expect(within(form).queryByRole('status', { name: checking })).toBeNull();
      expect(engine.state.starts).toBe(0);
      expect(intents).toHaveLength(0);
    },
  );

  test('a Start pressed too early goes to no Agent that needs a sign-in, also behind another chat', async () => {
    withCodex.on = true;
    withCodex.onlyAgent = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
    inDock.chat = 'chat-7';
    act(() => engine.emit());
    // Its answer comes while the person is in that chat.
    withCodex.onlyAgent = false;
    act(() => engine.emit());
    await act(() => new Promise<void>((done) => setTimeout(done, 300)));
    expect(intents).toHaveLength(0);
    expect(engine.state.starts).toBe(0);
    inDock.chat = null;
    act(() => engine.emit());
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    await screen.findByRole('button', { name: 'Sign in and start' });
  });

  test('with nothing typed there is nothing to sign in and start', async () => {
    renderHome();
    const button = await screen.findByRole('button', {
      name: 'Sign in and start',
    });
    expect((message() as HTMLTextAreaElement).value).toBe('');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole('form', { name: 'Start work' }));
    expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull();
    expect(newChatDefaultReservedForTests()).toBe(false);
    expect(engine.state.starts).toBe(0);
    expect(intents).toHaveLength(0);
  });

  test('signs in from the held message and sends it on the engine just signed in, now the default', async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );

    // The sheet starts the engine's own sign-in, shows the waiting state, opens
    // the page to approve in, and keeps the message.
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    await within(sheet).findByText('Finish in your browser');
    expect(engine.state.starts).toBe(1);
    expect(engine.state.opened).toEqual([
      'https://claude.com/cai/oauth/authorize?state=S&code_challenge=C',
    ]);
    expect(within(sheet).getByText('Your message is kept.')).toBeTruthy();
    expect(within(sheet).getByText('claude auth login')).toBeTruthy();
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    expect(intents).toHaveLength(0);

    // The person approves in the browser and pastes the code Claude shows.
    fireEvent.change(within(sheet).getByLabelText(/Code from Claude Code/), {
      target: { value: 'AUTH#STATE' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );
    expect(engine.state.codes).toEqual(['AUTH#STATE']);

    // The sheet closes by itself, and the message goes to the dock on Claude Code.
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull();
    const sent = intents[0].detail;
    expect(sent.initialPrompt).toBe(DRAFT);
    expect(sent.startWithDefault).toBe(true);
    expect(sent.selection).toMatchObject({ agentSlug: 'claude' });
    // And Claude Code is now the default for new chats, as the hint said.
    expect(engine.state.recorded).toEqual([
      { agent: 'claude', reason: 'first-signed-in' },
    ]);
  });

  test('waits for Station to see the sign-in and sends the latest visible edit once', async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    await within(sheet).findByLabelText(/Code from Claude Code/);
    // The lists Station reads keep answering "signed out" for a while yet.
    engine.state.staleUntil = Date.now() + 3000;
    fireEvent.change(within(sheet).getByLabelText(/Code from Claude Code/), {
      target: { value: 'AUTH#STATE' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );

    // While it waits, Start reads "Starting…" and the message is still there.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull(),
    );
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    // The sheet has closed, but the engine is not ready. Home still owns
    // the text until it hands a message to the dock.
    const draft = message() as HTMLTextAreaElement;
    expect(draft.readOnly).toBe(false);
    expect(draft.disabled).toBe(false);
    const edited = DRAFT + ' and include the HTTP status';
    fireEvent.change(draft, { target: { value: edited } });
    expect(draft.value).toBe(edited);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 15_000 });
    expect(intents[0].detail.initialPrompt).toBe(edited);
    expect(intents[0].detail.selection).toMatchObject({ agentSlug: 'claude' });
    // One message, sent once.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(intents).toHaveLength(1);
  });

  test('Cancel leaves the message where it was and stops the engine’s login', async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    await within(sheet).findByText('Finish in your browser');

    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));

    expect(engine.state.cancels).toBe(1);
    expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull();
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    expect(intents).toHaveLength(0);
    // Still signed out, so Start is still "Sign in and start".
    expect(
      screen.getByRole('button', { name: 'Sign in and start' }),
    ).toBeTruthy();
  });

  test('a login that fails says so, keeps the message, and Try again starts it once more', async () => {
    engine.state.failNext = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    await within(sheet).findByText(
      'Claude Code stopped before it said you’re signed in.',
    );
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);

    fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));

    // The second login runs and waits for the approval, as the first would have.
    await within(sheet).findByText('Finish in your browser');
    expect(engine.state.starts).toBe(2);
    expect(intents).toHaveLength(0);
  });

  test('a sign-in done in the person’s own terminal ends the wait by itself', async () => {
    engine.state.mechanism = 'unavailable';
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    // Station cannot run this CLI's login: the command is the way, and it says so.
    expect(engine.state.starts).toBe(0);
    expect(
      within(sheet).getByText(/Sign in with the command below/),
    ).toBeTruthy();
    expect(
      within(sheet).getByText(/Station checks again on its own/),
    ).toBeTruthy();

    // The person runs `claude auth login` themselves. Nothing is published:
    // only the sheet's own re-check reads the engine again and finds out.
    engine.state.signedIn = true;
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 15_000 });
    expect(intents[0].detail.initialPrompt).toBe(DRAFT);
    expect(intents[0].detail.selection).toMatchObject({ agentSlug: 'claude' });
  });
});

describe('A code Claude rejects', () => {
  test('shows the server’s sentence on the code field, with no Try again, and keeps the field for another paste', async () => {
    engine.state.rejectCode = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    const field = await within(sheet).findByLabelText(/Code from Claude Code/);
    // The field is masked, never autocompleted, and bounded.
    expect(field.getAttribute('type')).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('off');
    expect(field.getAttribute('maxlength')).toBe('2048');

    fireEvent.change(field, { target: { value: 'not-the-code' } });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );

    // The sentence is the field's own error; the login is still waiting.
    expect(
      await within(sheet).findByText('Paste the code shown by Claude.'),
    ).toBeTruthy();
    expect(within(sheet).queryByText('The sign-in did not finish')).toBeNull();
    expect(
      within(sheet).queryByRole('button', { name: 'Try again' }),
    ).toBeNull();
    expect(within(sheet).getByText('Finish in your browser')).toBeTruthy();
    // Cleared when sent: the rejected code is not left in the field, and the
    // draft is untouched.
    expect((field as HTMLInputElement).value).toBe('');
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    expect(engine.state.codes).toEqual([]);
    expect(intents).toHaveLength(0);

    // Editing the field clears the error, and another paste goes through.
    engine.state.rejectCode = false;
    fireEvent.change(field, { target: { value: 'AUTH#STATE' } });
    expect(
      within(sheet).queryByText('Paste the code shown by Claude.'),
    ).toBeNull();
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );
    await waitFor(() => expect(engine.state.codes).toEqual(['AUTH#STATE']));
  });

  test('a login that has ended says "The sign-in did not finish", with Try again', async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    const field = await within(sheet).findByLabelText(/Code from Claude Code/);
    // The login ended on the host before this sheet had heard: the server's
    // own refusal when the code arrives, and the next read says it failed.
    engine.state.codeEnded = true;
    fireEvent.change(field, { target: { value: 'AUTH#STATE' } });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );
    expect(
      await within(sheet).findByText('The sign-in did not finish'),
    ).toBeTruthy();
    expect(
      within(sheet).getByText('This sign-in is no longer accepting a code.'),
    ).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: 'Try again' }),
    ).toBeTruthy();
  });
});

describe('Cancelling and binding', () => {
  const openSheet = async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    return screen.findByRole('dialog', { name: /Sign in to Claude Code/ });
  };

  test('closing before the start has answered still cancels that attempt by its id, and nothing is sent', async () => {
    let release: () => void = () => undefined;
    engine.state.holdStart = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sheet = await openSheet();
    await waitFor(() => expect(engine.state.attemptIds).toHaveLength(1));
    // No login is registered yet: the start request is still on its way.
    expect(engine.state.login).toBeNull();

    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(engine.state.cancelledAttemptIds).toEqual(engine.state.attemptIds),
    );
    release();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

    // The start that was on its way never started a login, and the draft stays.
    expect(engine.state.starts).toBe(0);
    expect(engine.state.login).toBeNull();
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
  });

  test('Try again cancels the failed attempt by its id and starts a new one with its own', async () => {
    engine.state.failNext = true;
    const sheet = await openSheet();
    await within(sheet).findByText(
      'Claude Code stopped before it said you’re signed in.',
    );
    const [first] = engine.state.attemptIds;

    fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
    await within(sheet).findByText('Finish in your browser');

    expect(engine.state.cancelledAttemptIds).toContain(first);
    expect(engine.state.attemptIds).toHaveLength(2);
    expect(engine.state.attemptIds[1]).not.toBe(first);
  });

  test('a message is not sent to a different connection than the one signed in to', async () => {
    const sheet = await openSheet();
    await within(sheet).findByLabelText(/Code from Claude Code/);
    // Between pressing the button and the engine saying so, the Agent was
    // rebound to another connection.
    engine.state.agentConnectionId = 'another-connection';
    fireEvent.change(within(sheet).getByLabelText(/Code from Claude Code/), {
      target: { value: 'AUTH#STATE' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );

    await screen.findByText(/your message was not sent/);
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    // And it stays unsent: nothing goes later.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 3000)));
    expect(intents).toHaveLength(0);
  });

  test('a message is not sent when chats on that engine run on a saved account, not the one signed in', async () => {
    engine.state.activeProfileRef = 'work';
    const sheet = await openSheet();
    await within(sheet).findByLabelText(/Code from Claude Code/);
    fireEvent.change(within(sheet).getByLabelText(/Code from Claude Code/), {
      target: { value: 'AUTH#STATE' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );

    await screen.findByText(/run on a saved account/);
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
  });

  test('a connection with a sign-in folder of its own gets no terminal command, since it would sign in another account', async () => {
    engine.state.mechanism = 'unavailable';
    engine.state.terminalSaid = false;
    engine.state.signInUnavailable = 'own-folder';
    const sheet = await openSheet();

    expect(
      within(sheet).getByText(
        'Claude Code keeps this connection’s sign-in in a folder of its own, so Station can’t sign it in from here.',
      ),
    ).toBeTruthy();
    expect(
      within(sheet).getByText(
        'Sign in to Claude Code the way this connection was set up on Studio Mac. This closes by itself once Claude Code says you’re signed in.',
      ),
    ).toBeTruthy();
    expect(within(sheet).queryByText('claude auth login')).toBeNull();
    expect(within(sheet).queryByText(/Prefer your own terminal/)).toBeNull();
  });
});

describe('the sheet says why Station cannot sign this connection in', () => {
  test.each([
    [
      'connect-through',
      [
        'This connection takes Claude Code through a saved proxy, so its chats use the proxy’s key, not a Claude Code sign-in.',
        'To use your Claude Code account instead, choose Claude subscription under Runs through in Customize › Engines.',
      ],
    ],
    [
      'connection-key',
      [
        'This connection’s custom settings give Claude Code a key of its own, so its chats don’t use a Claude Code sign-in.',
        'To use your Claude Code account instead, choose Claude subscription under Runs through in Customize › Engines.',
      ],
    ],
  ] as const)(
    '%s: the two lines, no promise that the sheet closes by itself, no terminal command',
    async (reason, lines) => {
      engine.state.mechanism = 'unavailable';
      engine.state.terminalSaid = false;
      engine.state.signInUnavailable = reason;
      renderHome();
      fireEvent.change(message(), { target: { value: DRAFT } });
      fireEvent.click(
        await screen.findByRole('button', { name: 'Sign in and start' }),
      );
      const sheet = await screen.findByRole('dialog', {
        name: /Sign in to Claude Code/,
      });

      for (const line of lines)
        expect(await within(sheet).findByText(line)).toBeTruthy();
      expect(within(sheet).queryByText(/closes by itself/)).toBeNull();
      expect(within(sheet).queryByText(/folder of its own/)).toBeNull();
      expect(within(sheet).queryByText('claude auth login')).toBeNull();
      expect(
        within(sheet).queryByRole('button', { name: 'Sign in' }),
      ).toBeNull();
      expect(within(sheet).getByText('Your message is kept.')).toBeTruthy();
    },
  );

  test('Station’s app home (terminalSignIn: false, signed in from here): a failed attempt shows the failure and Try again, never the own-folder lines', async () => {
    // The bare command misses the account, but Station signs it in: no reason.
    engine.state.terminalSaid = false;
    engine.state.signInUnavailable = undefined;
    engine.state.failNext = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    const sheet = await screen.findByRole('dialog', {
      name: /Sign in to Claude Code/,
    });

    expect(
      await within(sheet).findByText(
        'Claude Code stopped before it said you’re signed in.',
      ),
    ).toBeTruthy();
    expect(within(sheet).getByText('The sign-in did not finish')).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: 'Try again' }),
    ).toBeTruthy();
    expect(within(sheet).queryByText(/folder of its own/)).toBeNull();
    expect(within(sheet).queryByText(/closes by itself/)).toBeNull();
  });
});

describe('Every step is bound to the attempt and what was asked for', () => {
  const openSheet = async () => {
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    return screen.findByRole('dialog', { name: /Sign in to Claude Code/ });
  };
  const pasteCode = async (sheet: HTMLElement) => {
    fireEvent.change(
      await within(sheet).findByLabelText(/Code from Claude Code/),
      {
        target: { value: 'AUTH#STATE' },
      },
    );
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Finish sign-in' }),
    );
  };

  test('the start carries the namespace the sheet read when it opened, and so does Try again', async () => {
    engine.state.failNext = true;
    const sheet = await openSheet();
    await within(sheet).findByText(
      'Claude Code stopped before it said you’re signed in.',
    );
    fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
    await within(sheet).findByText('Finish in your browser');
    expect(engine.state.startNamespaces).toEqual([
      'ns-default-0001',
      'ns-default-0001',
    ]);
  });

  test('the namespace moving after the sheet opened refuses the start with the server’s sentence', async () => {
    engine.state.accountsHeld = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    await screen.findByRole('dialog', { name: /Sign in to Claude Code/ });
    // The read that opened the sheet answers one namespace...
    engine.state.accountsHeld = false;
    engine.emit();
    const sheet = screen.getByRole('dialog', {
      name: /Sign in to Claude Code/,
    });
    await within(sheet).findByText('Finish in your browser');
    // ...and Retry later meets another.
    engine.state.failNext = false;
    engine.state.login = {
      engine: 'claude',
      mechanism: 'browser-code',
      phase: 'failed',
      reason: 'Claude Code stopped before it said you’re signed in.',
    };
    engine.state.namespace = 'ns-moved-9999';
    engine.emit();
    fireEvent.click(
      await within(sheet).findByRole('button', { name: 'Try again' }),
    );

    await within(sheet).findByText(
      /Where this engine keeps its sign-in changed since you opened this/,
    );
    expect(engine.state.namespaceRefusals).toBe(1);
    expect(
      within(sheet).queryByRole('button', { name: 'Try again' }),
    ).toBeNull();
    expect(engine.state.starts).toBe(1);
  });

  test('the code goes to the attempt this sheet started, by its id', async () => {
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(engine.state.codes).toHaveLength(1));
    expect(engine.state.attemptIds).toHaveLength(1);
    expect(engine.state.codeAttemptIds).toEqual(engine.state.attemptIds);
  });

  test('a start that meets a sign-in somebody else started says one is already running, with no code field and nothing of theirs cancelled', async () => {
    engine.state.meetForeign = true;
    const sheet = await openSheet();

    expect(
      await within(sheet).findByText(
        /A sign-in is already running for Claude Code on Studio Mac/,
      ),
    ).toBeTruthy();
    expect(within(sheet).queryByLabelText(/Code from Claude Code/)).toBeNull();
    expect(within(sheet).queryByText('Finish in your browser')).toBeNull();
    // Their page is not opened for them either.
    expect(engine.state.opened).toEqual([]);

    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    // Closing sends no cancel, and their login is still running.
    expect(engine.state.cancels).toBe(0);
    expect(engine.state.login).toMatchObject({ phase: 'awaiting-code' });
    expect(intents).toHaveLength(0);
  });

  test('"Starting sign-in…" shows while the start is on its way', async () => {
    engine.state.holdStart = new Promise<void>(() => undefined);
    const sheet = await openSheet();
    expect(await within(sheet).findByText('Starting sign-in…')).toBeTruthy();
    expect(within(sheet).queryByLabelText(/Code from Claude Code/)).toBeNull();
  });

  test('a caller who may not sign in is told so and nothing is started; the command stays', async () => {
    engine.state.allowed = false;
    const sheet = await openSheet();
    expect(
      await within(sheet).findByText(
        'Sign-in access is disabled for this device.',
      ),
    ).toBeTruthy();
    expect(engine.state.starts).toBe(0);
    expect(engine.state.attemptIds).toEqual([]);
    expect(within(sheet).getByText('claude auth login')).toBeTruthy();
  });

  test('with no say from the server, the grant decides: a device without engine:login starts nothing', async () => {
    engine.state.allowed = undefined;
    engine.state.grant = {
      kind: 'device',
      grantedScopes: ['orchestration:read'],
    };
    const sheet = await openSheet();
    expect(
      await within(sheet).findByText(
        'Sign-in access is disabled for this device.',
      ),
    ).toBeTruthy();
    expect(engine.state.starts).toBe(0);
  });

  test('no terminal command is shown until the server has said the command reaches this account', async () => {
    engine.state.terminalSaid = undefined;
    const sheet = await openSheet();
    await within(sheet).findByText('Finish in your browser');
    expect(within(sheet).queryByText('claude auth login')).toBeNull();
    expect(within(sheet).queryByText(/Prefer your own terminal/)).toBeNull();
  });

  test('when the accounts read fails there is a retry and no command to run', async () => {
    engine.state.accountsError = true;
    const sheet = await openSheet();
    expect(
      await within(sheet).findByText(
        /Station could not check Claude Code’s sign-in/,
      ),
    ).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Retry' })).toBeTruthy();
    // The read's own reason, not "Try again." above a Retry button.
    expect(within(sheet).getByText('Unavailable.')).toBeTruthy();
    expect(within(sheet).queryByText('Try again.')).toBeNull();
    expect(within(sheet).queryByText('claude auth login')).toBeNull();
    expect(within(sheet).queryByText(/below/)).toBeNull();
  });

  test.each([
    [
      'another host that merely starts with a provider name',
      'https://claude.com.evil.example/oauth/authorize',
    ],
    [
      'the provider origin on another port',
      'https://claude.com:8443/oauth/authorize',
    ],
    [
      'the provider origin at a path that is not a sign-in entry',
      'https://claude.com/settings',
    ],
    ['plain http', 'http://claude.com/oauth/authorize'],
  ])('a link to %s is neither opened nor offered', async (_name, uri) => {
    engine.state.verificationUri = uri;
    const sheet = await openSheet();
    await within(sheet).findByText('Finish in your browser');
    expect(engine.state.opened).toEqual([]);
    expect(
      within(sheet).queryByRole('button', {
        name: 'Open the sign-in page again',
      }),
    ).toBeNull();
  });

  test('the engine’s own device page opens at its entry path', async () => {
    engine.state.mechanism = 'device-code';
    const sheet = await openSheet();
    await within(sheet).findByText('ABCD-1234');
    expect(engine.state.opened).toEqual([
      'https://auth.openai.com/codex/device',
    ]);
  });

  test('a reconnect to another Station while the sheet is open closes it: nothing more goes to the new Station and the message is kept', async () => {
    const sheet = await openSheet();
    await within(sheet).findByLabelText(/Code from Claude Code/);
    // "current" means whichever Station the page talks to: it is another one now.
    engine.state.authorityKey = 'another-station';
    engine.emit();

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull(),
    );
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    // What the sheet still had to stop went to the Station it started on.
    expect(
      engine.state.requests.filter(
        (r) => r.authorityKey !== 'sign-in-and-start',
      ),
    ).toEqual([]);
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('a reconnect while the sheet is still waiting for its first read starts nothing on the new Station', async () => {
    engine.state.accountsHeld = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    await screen.findByRole('dialog', { name: /Sign in to Claude Code/ });
    engine.state.authorityKey = 'another-station';
    engine.emit();
    // The read the sheet was waiting for answers now.
    engine.state.accountsHeld = false;
    engine.emit();

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull(),
    );
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(engine.state.starts).toBe(0);
    expect(engine.state.attemptIds).toEqual([]);
    expect(engine.state.requests).toEqual([]);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
  });

  test('closing the sheet while Try again is still stopping the failed attempt never starts another', async () => {
    engine.state.failNext = true;
    const sheet = await openSheet();
    await within(sheet).findByText(
      'Claude Code stopped before it said you’re signed in.',
    );
    const [first] = engine.state.attemptIds;
    let release: () => void = () => undefined;
    engine.state.holdCancel = new Promise<void>((resolve) => {
      release = resolve;
    });

    fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
    // The stop of the failed attempt is on its way; the person dismisses the sheet.
    await waitFor(() =>
      expect(engine.state.cancelledAttemptIds).not.toContain(first),
    );
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    release();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));

    expect(engine.state.attemptIds).toEqual([first]);
    expect(engine.state.starts).toBe(1);
    expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull();
  });

  test('an answer a row cached is not enough: the command waits for a read made since the sheet opened', async () => {
    engine.state.accountsCached = true;
    const sheet = await openSheet();
    expect(within(sheet).queryByText('claude auth login')).toBeNull();
    expect(engine.state.starts).toBe(0);
  });

  test('the account is read again at the send: a read that fails keeps the message', async () => {
    const sheet = await openSheet();
    await within(sheet).findByLabelText(/Code from Claude Code/);
    engine.state.verifyThrows = true;
    await pasteCode(sheet);

    await screen.findByText(
      /your message was not sent: Station could not confirm the sign-in/,
    );
    expect(intents).toHaveLength(0);
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('the start carries what it was bound to, and nothing is recorded before the dock has checked it', async () => {
    const sheet = await openSheet();
    // Held while the sign-in runs: nothing is recorded yet.
    expect(newChatDefaultReservedForTests()).toBe(true);
    await pasteCode(sheet);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    expect(intents[0].detail.binding).toEqual({
      stationKey: JSON.stringify(['http://station.test', 'sign-in-and-start']),
      station: 'current',
      connectionId: 'claude',
      agentSlug: 'claude',
      account: 'default',
      namespace: 'ns-default-0001',
    });
    // Nothing had been recorded when the dock decided, though the engine was
    // already signed in; the dock said it checked and took the start, and now it is.
    expect(dockDecides.recordedAtDecision).toEqual([]);
    expect(engine.state.recorded).toEqual([
      { agent: 'claude', reason: 'first-signed-in' },
    ]);
    await waitFor(() => expect(newChatDefaultReservedForTests()).toBe(false));
  });

  test('a start the dock refuses records no default and gives the reservation back', async () => {
    dockDecides.result = 'refused';
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    // Still nothing recorded when the dock refused; the reservation is given
    // back and the ordinary first-signed-in rule is all that is left.
    expect(dockDecides.recordedAtDecision).toEqual([]);
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('through the real dock close ordering, an accepted start records the durable default; a dismissed one records nothing', async () => {
    realDock.on = true;
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    // The close that follows acceptance did not decline the reservation first:
    // the default is written, for the engine that was signed in to.
    await waitFor(() =>
      expect(engine.state.config?.newChatDefault).toEqual({
        agent: 'claude',
        reason: 'first-signed-in',
      }),
    );
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('a held start whose first send Station refused leaves no default recorded, now or by the ordinary rule', async () => {
    realDock.on = true;
    realDock.admission = 'not-invoked';
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    // Time for the first send's answer, and for the ordinary first-signed-in
    // observer to act if it were let to.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('through the real dock close ordering, a draft that is dismissed leaves the durable default empty', async () => {
    realDock.on = true;
    realDock.outcome = 'dismissed';
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
  });

  test('after a refused start the durable preference stays empty, even though the engine is signed in and the ordinary rule keeps looking', async () => {
    dockDecides.result = 'refused';
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
    // Time for the ordinary first-signed-in observer to act, if it were let to.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 600)));

    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('after leaving Home with a start still held the durable preference stays empty on the next visit', async () => {
    // Station keeps answering "signed out" for a while: the start is held.
    engine.state.staleUntil = Date.now() + 60_000;
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull(),
    );
    expect(intents).toHaveLength(0);

    // Home goes away with the message still waiting for its engine.
    cleanup();
    expect(newChatDefaultReservedForTests()).toBe(false);
    engine.state.staleUntil = 0;
    renderHome();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 800)));

    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
  });

  test.each([false, true])(
    'carries the workspace choice from Home through sign-in with the preview %s',
    async (enabled) => {
      project.worktreeBase = 'commit';
      project.workspaceAvailable = true;
      project.workspacePreview = enabled;
      renderHome();
      fireEvent.change(message(), { target: { value: DRAFT } });
      if (enabled) {
        fireEvent.click(
          await screen.findByRole('button', {
            name: 'Workspace, Separate copy',
          }),
        );
        fireEvent.click(
          await screen.findByRole('menuitemradio', {
            name: 'The folder',
            checked: false,
          }),
        );
        expect(
          screen.getByRole('button', { name: 'Workspace, The folder' }),
        ).toBeTruthy();
      } else {
        expect(
          screen.queryByRole('button', { name: /^Workspace,/ }),
        ).toBeNull();
      }
      fireEvent.click(
        await screen.findByRole('button', { name: 'Sign in and start' }),
      );
      await pasteCode(
        await screen.findByRole('dialog', { name: /Sign in to Claude Code/ }),
      );
      await waitFor(() => expect(intents).toHaveLength(1), { timeout: 10_000 });
      const selection = intents[0].detail.selection;
      if (enabled) expect(selection).toHaveProperty('workspaceMode', 'shared');
      else expect(selection).not.toHaveProperty('workspaceMode');
    },
  );

  test('Home keeps a sign-in message if the commit disappears before it resumes the start', async () => {
    project.worktreeBase = 'commit';
    let release = () => {};
    engine.state.holdVerify = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(engine.state.verifyReads).toBeGreaterThan(0), {
      timeout: 10_000,
    });

    project.worktreeBase = 'no-commits';
    act(() => engine.read());
    await screen.findByText(/Make a first commit/);
    await act(async () => release());

    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('leaving Home while its own read before the send is still on its way sends nothing and records nothing, now or on the next visit', async () => {
    let release: () => void = () => undefined;
    engine.state.holdVerify = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sheet = await openSheet();
    await pasteCode(sheet);
    await waitFor(() => expect(engine.state.verifyReads).toBeGreaterThan(0), {
      timeout: 10_000,
    });

    // Home goes away while the read is pending, then the read answers.
    cleanup();
    release();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));
    expect(intents).toHaveLength(0);
    expect(newChatDefaultReservedForTests()).toBe(false);

    engine.state.holdVerify = null;
    renderHome();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 800)));
    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
  });

  test('a wait that runs out with the message unsent is declined like a refusal: nothing is recorded, and a chat started by hand later can set the default', async () => {
    // Station never sees the engine ready within the wait.
    engine.state.staleUntil = Date.now() + 120_000;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sheet = await openSheet();
      await pasteCode(sheet);
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: /Sign in to/ })).toBeNull(),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      await screen.findByText(/isn’t ready yet/);
      expect(intents).toHaveLength(0);
      expect(newChatDefaultReservedForTests()).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(engine.state.recorded).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('Cancel gives the reservation back, and so does leaving Home', async () => {
    const sheet = await openSheet();
    expect(newChatDefaultReservedForTests()).toBe(true);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(newChatDefaultReservedForTests()).toBe(false);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    );
    await screen.findByRole('dialog', { name: /Sign in to Claude Code/ });
    expect(newChatDefaultReservedForTests()).toBe(true);
    cleanup();
    expect(newChatDefaultReservedForTests()).toBe(false);
  });
});

describe('Use an engine Station cannot check', () => {
  test('"Use OpenCode" makes it the engine for this message, and Start is plain Start', async () => {
    withOpenCode.on = true;
    renderHome();
    fireEvent.change(message(), { target: { value: DRAFT } });
    expect(
      await screen.findByRole('button', { name: 'Sign in and start' }),
    ).toBeTruthy();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Use OpenCode' }),
    );

    const start = await screen.findByRole('button', { name: 'Start' });
    expect(
      screen.queryByRole('button', { name: 'Sign in and start' }),
    ).toBeNull();
    fireEvent.click(start);
    expect(intents).toHaveLength(1);
    expect(intents[0].detail.selection).toMatchObject({
      agentSlug: 'opencode',
    });
    // No sign-in was started and nothing was recorded as a default.
    expect(engine.state.starts).toBe(0);
    expect(engine.state.recorded).toEqual([]);
  });
});
