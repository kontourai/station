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
import { useSyncExternalStore } from 'react';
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
import { resetRecordNewChatDefaultForTests } from '../../../hooks/useRecordNewChatDefault';
import { resetStartChoicesForTests } from '../../../hooks/useStartSelection';

/** The fake engine, and what Station has read of it. */
const engine = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    version: 0,
    /** What the CLI would say right now. */
    signedIn: false,
    /** What the lists Station reads last saw (they are read again on refetch). */
    seenSignedIn: false,
    /** The mechanism the CLI offers for the default account. */
    mechanism: 'browser-code' as 'browser-code' | 'device-code' | 'unavailable',
    login: null as null | Record<string, unknown>,
    starts: 0,
    /** The next login the CLI is asked to start ends at once, unsigned. */
    failNext: false,
    /** What the last read of the accounts answered (read again only on a refetch). */
    accountsSeenSignedIn: false,
    /** The next code Claude is given is not a code: the server says so. */
    rejectCode: false,
    /** The saved account chats run on, or null for the default account. */
    activeProfileRef: null as string | null,
    /** Whether the engine's bare command reaches the account the sheet checks. */
    terminalSignIn: true,
    /** The connection the Agent runs on once Station has read it again. */
    agentConnectionId: 'claude',
    /** A start that is still on its way: it settles when this does. */
    holdStart: null as null | Promise<void>,
    attemptIds: [] as string[],
    cancelledAttemptIds: [] as string[],
    codes: [] as string[],
    cancels: 0,
    /** The default for new chats once Station records one. */
    /** The app config as Home reads it: read, with no default for new chats yet. */
    config: {} as undefined | Record<string, unknown>,
    recorded: [] as Array<{ agent: string; reason: string }>,
    opened: [] as string[],
    /** Reads before this time still answer "signed out" (Station has not seen the sign-in yet). */
    staleUntil: 0,
  };
  const emit = () => {
    state.version += 1;
    for (const listener of listeners) listener();
  };
  return {
    state,
    emit,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read: () => {
      if (Date.now() < state.staleUntil) return;
      state.seenSignedIn = state.signedIn;
      emit();
    },
  };
});

function useEngineVersion() {
  useSyncExternalStore(
    engine.subscribe,
    () => engine.state.version,
    () => engine.state.version,
  );
}

const prerequisite = (id: string, status: 'installed' | 'missing') => ({
  id,
  name: id,
  description: id,
  status,
  category: 'required',
});
function claudeConnection() {
  const signedIn = engine.state.seenSignedIn;
  return {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: signedIn ? 'ready' : 'error',
    capabilities: ['agent-runtime'],
    config: { engineId: 'claude' },
    prerequisites: [
      prerequisite('claude-cli', 'installed'),
      prerequisite('claude-auth', signedIn ? 'installed' : 'missing'),
    ],
    setup: { state: 'ready', detected: true, configured: true },
  };
}
function claudeAgent() {
  const signedIn = engine.state.seenSignedIn;
  return {
    slug: 'claude',
    name: 'Claude Code',
    engineId: 'claude',
    engineDefault: true,
    available: signedIn,
    ...(signedIn ? {} : { unavailableReason: 'Sign in to Claude Code.' }),
    model: 'opus',
    modelOptions: [{ id: 'opus', name: 'Opus' }],
    execution: { agentConnectionId: engine.state.agentConnectionId },
  };
}
const OPENCODE_CONNECTION = {
  id: 'opencode',
  kind: 'agent',
  type: 'acp',
  name: 'OpenCode',
  enabled: true,
  status: 'ready',
  capabilities: ['agent-runtime'],
  config: { engineId: 'opencode' },
  prerequisites: [prerequisite('opencode-cli', 'installed')],
  setup: { state: 'ready', detected: true, configured: true },
};
const OPENCODE_AGENT = {
  slug: 'opencode',
  name: 'OpenCode',
  engineId: 'opencode',
  engineDefault: true,
  available: true,
  model: 'default',
  modelOptions: [{ id: 'default', name: 'Default' }],
  execution: { agentConnectionId: 'opencode' },
};
const withOpenCode = { on: false };

const connections = () => [
  claudeConnection(),
  // The Agent rebound to another connection, which is ready.
  ...(engine.state.agentConnectionId === 'claude'
    ? []
    : [
        {
          ...claudeConnection(),
          id: engine.state.agentConnectionId,
          status: 'ready',
          prerequisites: [
            prerequisite('claude-cli', 'installed'),
            prerequisite('claude-auth', 'installed'),
          ],
        },
      ]),
  ...(withOpenCode.on ? [OPENCODE_CONNECTION] : []),
];
const agents = () => [
  claudeAgent(),
  ...(withOpenCode.on ? [OPENCODE_AGENT] : []),
];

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
    authorityKey: 'sign-in-and-start',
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
}));
vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    isDockOpen: false,
    activeChat: null,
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
    grant: { kind: 'operator' },
  }),
}));

/** The engine's own login for its default account, as the routes answer it. */
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => {
    useEngineVersion();
    return {
      data: {
        engine: 'claude',
        activeProfileRef: engine.state.activeProfileRef,
        accounts: [
          {
            ref: null,
            label: 'Default account',
            // What the last read said. The sheet's own re-check is what reads
            // the engine again: nothing here publishes a sign-in by itself.
            authState: engine.state.accountsSeenSignedIn
              ? 'authenticated'
              : 'unauthenticated',
            login: engine.state.mechanism,
            terminalSignIn: engine.state.terminalSignIn,
          },
        ],
      },
      isLoading: false,
      isError: false,
      refetch: async () => {
        engine.state.accountsSeenSignedIn = engine.state.signedIn;
        engine.emit();
        return {};
      },
    };
  },
  useEngineAccountUsageQuery: () => ({ data: undefined }),
  useEngineAccountLoginQuery: () => {
    useEngineVersion();
    return {
      data: engine.state.login,
      isLoading: false,
      isError: false,
      refetch: async () => ({}),
    };
  },
  useEngineAccountLoginMutation: () => {
    const run = async (
      action:
        | { kind: 'start'; attemptId?: string }
        | { kind: 'code'; code: string }
        | { kind: 'cancel'; attemptId?: string },
    ) => {
      if (action.kind === 'start') {
        if (action.attemptId) engine.state.attemptIds.push(action.attemptId);
        // The request is on its way: nothing is registered until it settles.
        if (engine.state.holdStart) await engine.state.holdStart;
        // A start whose attempt was cancelled meanwhile never starts anything.
        if (
          action.attemptId &&
          engine.state.cancelledAttemptIds.includes(action.attemptId)
        )
          return;
      }
      if (action.kind === 'start' && engine.state.failNext) {
        engine.state.starts += 1;
        engine.state.failNext = false;
        engine.state.login = {
          engine: 'claude',
          mechanism: 'browser-code',
          phase: 'failed',
          reason: 'Sign-in did not complete. Start again.',
        };
      } else if (action.kind === 'start') {
        engine.state.starts += 1;
        engine.state.login =
          engine.state.mechanism === 'device-code'
            ? {
                engine: 'codex',
                mechanism: 'device-code',
                phase: 'awaiting-approval',
                verificationUri: 'https://auth.example.com/device',
                userCode: 'ABCD-1234',
              }
            : {
                engine: 'claude',
                mechanism: 'browser-code',
                phase: 'awaiting-code',
                verificationUri:
                  'https://claude.com/cai/oauth/authorize?state=S&code_challenge=C',
              };
      } else if (action.kind === 'code' && engine.state.rejectCode) {
        // The route's own sentence, raised as a plain error as the SDK raises it.
        throw new Error('Paste the code shown by Claude.');
      } else if (action.kind === 'code') {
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
        engine.state.login = {
          engine: 'claude',
          mechanism: 'browser-code',
          phase: 'cancelled',
        };
      }
      engine.emit();
    };
    return {
      isPending: false,
      reset: () => undefined,
      mutateAsync: run,
      mutate: (
        action:
          | { kind: 'start'; attemptId?: string }
          | { kind: 'code'; code: string }
          | { kind: 'cancel'; attemptId?: string },
        options?: {
          onSettled?: () => void;
          onError?: (error: unknown) => void;
        },
      ) => {
        void run(action)
          .catch((error: unknown) => options?.onError?.(error))
          .then(() => options?.onSettled?.());
      },
    };
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useNewChatDefaultCapability: () => ({ data: true }),
  useRecordNewChatDefaultMutation: () => ({
    mutate: (value: { agent: string; reason: string }) => {
      engine.state.recorded.push(value);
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
  useFeaturePreviewsQuery: () => ({ data: [] }),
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
    data: [],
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
  useProjectChatDefaultsQuery: () => ({
    data: undefined,
    isFetching: false,
    isPending: false,
  }),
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

const { HomeStartComposer, resetHeldHomeDraftsForTests } = await import(
  '../HomeStartComposer'
);
const { FoundEngines, useFoundEngines } = await import('../FoundEngines');
const { FirstRunStartProvider } = await import('../first-run-start');

function FirstRunHome() {
  const found = useFoundEngines();
  return (
    <FirstRunStartProvider found={found} enabled>
      <HomeStartComposer firstSession lede={found.lede} />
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
const dock = (event: Event) => {
  event.preventDefault();
  intents.push(event as CustomEvent);
};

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
  Object.assign(engine.state, {
    signedIn: false,
    seenSignedIn: false,
    mechanism: 'browser-code',
    login: null,
    starts: 0,
    failNext: false,
    accountsSeenSignedIn: false,
    rejectCode: false,
    activeProfileRef: null,
    terminalSignIn: true,
    agentConnectionId: 'claude',
    holdStart: null,
    attemptIds: [],
    cancelledAttemptIds: [],
    codes: [],
    cancels: 0,
    config: {},
    recorded: [],
    opened: [],
    staleUntil: 0,
  });
  withOpenCode.on = false;
  intents.length = 0;
  window.addEventListener('station:open-new-chat', dock);
  resetStartChoicesForTests();
  resetRecordNewChatDefaultForTests();
  resetHeldHomeDraftsForTests();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(async () => {
  window.removeEventListener('station:open-new-chat', dock);
  cleanup();
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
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

  test('with nothing typed there is nothing to sign in and start', async () => {
    renderHome();
    const button = await screen.findByRole('button', {
      name: 'Sign in and start',
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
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
    await within(sheet).findByText('Finish signing in in your browser');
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

  test('waits for Station to see the sign-in before it sends, then sends once', async () => {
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
    await waitFor(() => expect(intents).toHaveLength(1), { timeout: 15_000 });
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
    await within(sheet).findByText('Finish signing in in your browser');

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
    await within(sheet).findByText('Sign-in did not complete. Start again.');
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);

    fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));

    // The second login runs and waits for the approval, as the first would have.
    await within(sheet).findByText('Finish signing in in your browser');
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
  test('shows the server’s own sentence under "The sign-in did not finish" with Try again, and keeps the message', async () => {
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

    expect(
      await within(sheet).findByText('Paste the code shown by Claude.'),
    ).toBeTruthy();
    expect(within(sheet).getByText('The sign-in did not finish')).toBeTruthy();
    expect(
      within(sheet).getByRole('button', { name: 'Try again' }),
    ).toBeTruthy();
    // Cleared when sent: the rejected code is not left in the field, and the
    // draft is untouched.
    expect((field as HTMLInputElement).value).toBe('');
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
    expect(engine.state.codes).toEqual([]);
    expect(intents).toHaveLength(0);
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
    expect(engine.state.login).toMatchObject({ phase: 'cancelled' });
    expect(intents).toHaveLength(0);
    expect((message() as HTMLTextAreaElement).value).toBe(DRAFT);
  });

  test('Try again cancels the failed attempt by its id and starts a new one with its own', async () => {
    engine.state.failNext = true;
    const sheet = await openSheet();
    await within(sheet).findByText('Sign-in did not complete. Start again.');
    const [first] = engine.state.attemptIds;

    fireEvent.click(within(sheet).getByRole('button', { name: 'Try again' }));
    await within(sheet).findByText('Finish signing in in your browser');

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
    engine.state.terminalSignIn = false;
    const sheet = await openSheet();

    expect(
      within(sheet).getByText(
        /keeps its sign-in for this connection in a folder/,
      ),
    ).toBeTruthy();
    expect(within(sheet).queryByText('claude auth login')).toBeNull();
    expect(within(sheet).queryByText(/Prefer your own terminal/)).toBeNull();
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

    fireEvent.click(screen.getByRole('button', { name: 'Use OpenCode' }));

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
