/**
 * The fake engine the sign-in-and-start tests share: what the CLI would say and
 * what Station has read of it, the connection and Agent rows built from that,
 * and the reset every test starts from. Nothing signs a real engine in or sends
 * a turn. The module holds no `vi` calls, so a `vi.mock` factory can reach it
 * through `vi.hoisted`.
 */
import { useSyncExternalStore } from 'react';

/** The fake engine, and what Station has read of it. */
export const engine = (() => {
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
})();

export function useEngineVersion() {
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
export const withOpenCode = { on: false };

/** A second engine that is signed out: Codex, after Claude Code in the fixed order. */
const CODEX_CONNECTION = {
  ...OPENCODE_CONNECTION,
  id: 'codex',
  type: 'codex',
  name: 'Codex',
  status: 'error',
  config: { engineId: 'codex' },
  prerequisites: [
    prerequisite('codex-cli', 'installed'),
    prerequisite('codex-auth', 'missing'),
  ],
};
const CODEX_AGENT = {
  ...OPENCODE_AGENT,
  slug: 'codex',
  name: 'Codex',
  engineId: 'codex',
  available: false,
  unavailableReason: 'Sign in to Codex.',
  execution: { agentConnectionId: 'codex' },
};
/** `onlyAgent`: Station is still updating its Agents, and only Codex is back. */
export const withCodex = { on: false, onlyAgent: false };

export const connections = () => [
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
  ...(withCodex.on ? [CODEX_CONNECTION] : []),
];
export const agents = () => [
  ...(withCodex.onlyAgent ? [] : [claudeAgent()]),
  ...(withOpenCode.on ? [OPENCODE_AGENT] : []),
  ...(withCodex.on ? [CODEX_AGENT] : []),
];

/** Every test starts from a signed-out engine on the default connection. */
export function resetEngineState() {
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
  withCodex.on = false;
  withCodex.onlyAgent = false;
}
