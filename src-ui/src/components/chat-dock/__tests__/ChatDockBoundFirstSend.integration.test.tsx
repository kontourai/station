// @vitest-environment jsdom
/**
 * The real path from "Sign in and start" to the first-run default, with nothing
 * stood in for the dock's send.
 *
 * Home is real (composer, engine rows, sign-in sheet, selection model). The dock
 * is the real `ChatWorkspacePane` in the real `DockShell`: its overlay state
 * takes the intent Home dispatches, its `onSelect` opens the chat, its own
 * auto-send effect sends the held message through the real composer
 * (`useChatInput.handleSend`) and the real `useSendMessage`. What is faked is
 * only what lies outside Station: the engine behind the SDK hooks, the New Chat
 * picker's list UI (a probe that picks the held start's Agent exactly as the
 * picker's accepted start does), the transcript body, and the HTTP answer to the
 * first send (`sendExecutionMessage`): admitted, refused with the credential
 * refusal, or never answered. Nothing signs a real engine in or sends a turn.
 *
 * The question under test: the engine becomes the default for new chats when
 * Station admits the first send, and not when it refuses it or never answers.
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
import { ActiveChatsProvider } from '../../../contexts/ActiveChatsContext';
import { AuthorityPersistenceContext } from '../../../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { ConversationsProvider } from '../../../contexts/ConversationsContext';
import { KeyboardShortcutsProvider } from '../../../contexts/KeyboardShortcutsContext';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import { navigationStore } from '../../../contexts/navigation-store';
import { PaneRelationsProvider } from '../../../contexts/PaneRelationsContext';
import { RegionModelProvider } from '../../../contexts/RegionModelContext';
import { ToastProvider } from '../../../contexts/ToastContext';
import {
  newChatDefaultReservedForTests,
  resetRecordNewChatDefaultForTests,
} from '../../../hooks/useRecordNewChatDefault';
import { resetStartChoicesForTests } from '../../../hooks/useStartSelection';
import {
  _resetOutboundQueueStorage,
  _setOutboundQueueStorage,
  noteCurrentStation,
} from '../../../lib/outboundQueue';

/** The fake engine, and what Station has read of it. */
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
    /** The login ended on the host: a code is refused, and the next read says failed. */
    codeEnded: false,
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
    /** The attempt id each code was sent with. */
    codeAttemptIds: [] as Array<string | undefined>,
    cancels: 0,
    /** Whose login is running: an attempt id, or 'someone-else', or null. */
    loginOwner: null as null | string,
    /** The next start meets a login somebody else started. */
    meetForeign: false,
    /** What the accounts read says this caller may do; undefined = an older server. */
    allowed: undefined as undefined | boolean,
    /** The namespace the default account runs in now. */
    namespace: 'ns-default-0001',
    /** The accounts read fails. */
    accountsError: false,
    /** The answer the sheet has is one a row cached before it opened. */
    accountsCached: false,
    /** The first accounts read has not answered yet. */
    accountsHeld: false,
    /** A cancel that is still on its way: it settles when this does. */
    holdCancel: null as null | Promise<void>,
    /** Every start and cancel, with the Station it went to. */
    requests: [] as Array<{ kind: string; authorityKey: string }>,
    /** How many starts the server refused because the namespace had moved. */
    namespaceRefusals: 0,
    /** Every start, with the namespace it carried. */
    startNamespaces: [] as Array<string | undefined>,
    /** The terminal answer the accounts read gives; undefined = not said. */
    terminalSaid: true as undefined | boolean,
    signInUnavailable: undefined as
      | undefined
      | 'own-folder'
      | 'connect-through'
      | 'connection-key',
    /** The read made just before the send fails. */
    verifyThrows: false,
    /** The read made just before the send is still on its way. */
    holdVerify: null as null | Promise<void>,
    /** How many reads were made just before a send. */
    verifyReads: 0,
    /** The Station this page is connected to. */
    authorityKey: 'sign-in-and-start',
    /** What the link the engine printed is. */
    verificationUri:
      'https://claude.com/cai/oauth/authorize?state=S&code_challenge=C',
    /** The grant the authority observation reports. */
    grant: { kind: 'operator' } as Record<string, unknown>,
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
vi.mock('../../../contexts/ConfigContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConfig: () => {
    useEngineVersion();
    return engine.state.config;
  },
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

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
  useProjectLayoutsQuery: () => ({ data: [] }),
  useGitStatusQuery: () => ({ data: null }),
}));

// What the first send's HTTP answer is, per test.
const firstSend = vi.hoisted(() => ({
  answer: 'admitted' as 'admitted' | 'refused' | 'unanswered',
  bodies: [] as Array<Record<string, any>>,
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-sdk/client')>();
  return {
    ...actual,
    sendExecutionMessage: async (_base: string, body: Record<string, any>) => {
      firstSend.bodies.push(body);
      if (firstSend.answer === 'refused')
        throw new actual.ChatHttpError(
          409,
          'The connection now goes through a saved proxy and would use its key, not the account you signed in to. Nothing was sent.',
          'execution_credential_changed',
        );
      if (firstSend.answer === 'unanswered')
        throw new TypeError('Failed to fetch');
      return {
        conversationId: body.conversationId,
        sessionId: body.conversationId,
        providerTurnId: 'provider-turn-1',
        target: { kind: 'agent', id: 'claude' },
        resolution: {},
      };
    },
    getTurnDelivery: async () => {
      throw new TypeError('Failed to fetch');
    },
  };
});

vi.mock('../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: engine.state.authorityKey,
    isCurrent: () => true,
  }),
}));
vi.mock('../../../contexts/ProjectsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({
    projects: [],
    isLoading: false,
    isConfirmedLoaded: true,
  }),
  useProject: () => ({ project: undefined, isLoading: false }),
  useScopedProjectRunLocationsQuery: () => ({ data: {} }),
}));
vi.mock('../../../contexts/AgentsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgents: () => agents(),
  useAgentsLoaded: () => true,
}));
vi.mock('../useAcknowledgeVisibleConversation', () => ({
  useAcknowledgeVisibleConversation: () => undefined,
}));
vi.mock('../../../hooks/useActiveChatSessions', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCancelMessage: () => vi.fn(),
  useRehydrateSessions: () => vi.fn(),
  useOpenConversation: () => vi.fn().mockResolvedValue(null),
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useConnections: () => ({ captureCredentialEvidence: () => null }),
}));
// The transcript and composer chrome are display-only here: the dock's own
// composer logic (`useChatInput`) is what sends.
vi.mock('../ChatDockBody', () => ({
  ChatDockBody: () => <div data-testid="active-chat-body" />,
}));
vi.mock('../ChatDockMobileHeader', () => ({
  ChatDockMobileHeader: () => null,
}));
/**
 * The picker's list UI is stood in for by a probe that does what the real
 * picker does for a held start whose account check passed: it picks the start's
 * Agent and hands it, with the held message, to the dock's own `onSelect`.
 */
vi.mock('../../modals/NewChatModal', async () => {
  const { useEffect: useMountEffect } = await import('react');
  return {
    NewChatModal: (props: Record<string, any>) => {
      useMountEffect(() => {
        if (!props.startWithDefault || !props.startBinding) return;
        const agent = props.agents.find(
          (entry: { slug: string }) =>
            entry.slug === props.startBinding.agentSlug,
        );
        if (agent)
          props.onSelect(
            agent,
            undefined,
            undefined,
            props.initialPrompt,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            true,
          );
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <section aria-label="New chat picker" />;
    },
  };
});

const { ChatWorkspacePane } = await import('../ChatDock');
const { DockShell } = await import('../DockShell');
const { HomeStartComposer, resetHeldHomeDraftsForTests } = await import(
  '../../home/HomeStartComposer'
);
const { FoundEngines, useFoundEngines } = await import(
  '../../home/FoundEngines'
);
const { FirstRunStartProvider } = await import('../../home/first-run-start');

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

function renderHomeAndDock() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{ status: 'verified', namespace: 'ns-1', observation: null }}
      >
        <KeyboardShortcutsProvider>
          <NavigationProvider>
            <ToastProvider>
              <ConversationsProvider>
                <ActiveChatsProvider>
                  <RegionModelProvider>
                    <PaneRelationsProvider>
                      <FirstRunHome />
                      <DockShell>
                        {(shellChrome) => (
                          <ChatWorkspacePane
                            placement="dock"
                            shellChrome={shellChrome}
                          />
                        )}
                      </DockShell>
                    </PaneRelationsProvider>
                  </RegionModelProvider>
                </ActiveChatsProvider>
              </ConversationsProvider>
            </ToastProvider>
          </NavigationProvider>
        </KeyboardShortcutsProvider>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
  );
}

const DRAFT = 'Add a health check endpoint to the notes API and a test for it';
const message = () =>
  screen.getByRole('textbox', { name: 'What would you like done?' });

const hostStation = {
  apiBase: 'http://station.test',
  authorityNamespace: 'ns-1',
  host: true,
};
function memoryOutbox() {
  noteCurrentStation(hostStation);
  const values = new Map<string, unknown>();
  _setOutboundQueueStorage({
    getItem: async (key) => values.get(key),
    setItem: async (key, next) => {
      values.set(key, next);
    },
    updateItem: async (key, updater) => {
      values.set(key, updater(values.get(key)));
    },
  });
}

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
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: [] })),
  );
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
    codeAttemptIds: [],
    codeEnded: false,
    cancels: 0,
    loginOwner: null,
    meetForeign: false,
    allowed: undefined,
    namespace: 'ns-default-0001',
    accountsError: false,
    accountsCached: false,
    accountsHeld: false,
    holdCancel: null,
    requests: [],
    namespaceRefusals: 0,
    startNamespaces: [],
    terminalSaid: true,
    signInUnavailable: undefined,
    verifyThrows: false,
    holdVerify: null,
    verifyReads: 0,
    authorityKey: 'sign-in-and-start',
    verificationUri:
      'https://claude.com/cai/oauth/authorize?state=S&code_challenge=C',
    grant: { kind: 'operator' },
    config: {},
    recorded: [],
    opened: [],
    staleUntil: 0,
  });
  withOpenCode.on = false;
  firstSend.bodies.length = 0;
  firstSend.answer = 'admitted';
  memoryOutbox();
  resetStartChoicesForTests();
  resetRecordNewChatDefaultForTests();
  resetHeldHomeDraftsForTests();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(async () => {
  _resetOutboundQueueStorage();
  noteCurrentStation(undefined);
  cleanup();
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  // The chat the held start opened, and where the page navigated to.
  for (const id of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(id);
  navigationStore.navigate('/', { chat: null, dock: null });
});

/** Sign in from Home with the message held, then let the dock take it. */
async function signInAndStart() {
  renderHomeAndDock();
  fireEvent.change(message(), { target: { value: DRAFT } });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Sign in and start' }),
  );
  const sheet = await screen.findByRole('dialog', {
    name: /Sign in to Claude Code/,
  });
  fireEvent.change(
    await within(sheet).findByLabelText(/Code from Claude Code/),
    { target: { value: 'AUTH#STATE' } },
  );
  fireEvent.click(
    within(sheet).getByRole('button', { name: 'Finish sign-in' }),
  );
  // The dock's own auto-send makes the request.
  await waitFor(() => expect(firstSend.bodies).toHaveLength(1), {
    timeout: 15_000,
  });
}

describe('the first-run default follows the dock’s first send', () => {
  test('an admitted first send records the engine as the default, for the account that was signed in to', async () => {
    firstSend.answer = 'admitted';
    await signInAndStart();

    // The real dock carried the account Home was bound to on that send.
    expect(firstSend.bodies[0]?.target?.expectedCredential).toEqual({
      profileRef: null,
      namespace: 'ns-default-0001',
    });
    expect(firstSend.bodies[0]?.message).toBe(DRAFT);
    await waitFor(() =>
      expect(engine.state.recorded).toEqual([
        { agent: 'claude', reason: 'first-signed-in' },
      ]),
    );
    expect(engine.state.config?.newChatDefault).toEqual({
      agent: 'claude',
      reason: 'first-signed-in',
    });
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('a first send Station refuses with the credential refusal records no default', async () => {
    firstSend.answer = 'refused';
    await signInAndStart();
    // Time for the verdict, and for the ordinary first-signed-in observer to
    // act if it were let to.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 800)));

    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
    expect(newChatDefaultReservedForTests()).toBe(false);
  });

  test('a first send Station never answers records no default', async () => {
    firstSend.answer = 'unanswered';
    await signInAndStart();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 800)));

    expect(engine.state.recorded).toEqual([]);
    expect(engine.state.config?.newChatDefault).toBeUndefined();
    expect(newChatDefaultReservedForTests()).toBe(false);
  });
});
