import {
  parseManagedPolicyDocument,
  summarizeManagedPolicy,
} from '@kontourai/station-contracts/managed-policy';
import { ENGINE_SIGN_IN_REQUIRED_CODE } from '@kontourai/station-contracts/provider';
import { afterEach, expect, test, vi } from 'vitest';
import * as agentRegistry from '../../../domain/agent-registry.js';
import { installManagedEngineLimits } from '../../../security/managed-engine-limits.js';
import * as descriptors from '../../../services/acp/acp-engine-descriptors.js';
import * as auth from '../../../services/acp/engine-auth-status.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import {
  inboxEngineDecision,
  inboxEngineReadiness,
} from '../inbox-engine-readiness.js';

const saved = {
  id: 'notes',
  name: 'Notes helper',
  command: 'notes',
  enabled: true,
};
afterEach(() => {
  vi.restoreAllMocks();
  installManagedEngineLimits(null);
});

test('a saved engine waits before its first probe and through missed deadlines', () => {
  for (const status of [undefined, 'probing', 'slow', 'unavailable'] as const) {
    expect(inboxEngineDecision(saved, true, status && { status })).toEqual({
      kind: 'waiting',
      reason: 'Waiting for Notes helper to start',
      slowReason: 'Notes helper still hasn’t started. Check it in Engines.',
    });
  }
  expect(
    inboxEngineDecision(saved, true, { status: 'available' }),
  ).toBeUndefined();
});

test('removal and either off switch override a stale successful probe', () => {
  const live = { status: 'available' } as const;
  expect(inboxEngineDecision(undefined, true, live)).toMatchObject({
    kind: 'refused',
    reasonCode: 'engine_removed',
  });
  for (const [enabled, global] of [
    [true, false],
    [false, true],
  ] as const) {
    expect(
      inboxEngineDecision({ ...saved, enabled }, global, live),
    ).toMatchObject({ kind: 'refused', reasonCode: 'engine_disabled' });
  }
});

test.each([
  [
    ENGINE_SIGN_IN_REQUIRED_CODE,
    'initialize',
    ENGINE_SIGN_IN_REQUIRED_CODE,
    'Sign in',
  ],
  ['managed-runtime-not-installed', 'spawn', 'engine_not_installed', 'Install'],
  ['engine-update-required', 'initialize', 'engine_update_required', 'Update'],
  [undefined, 'spawn', 'engine_start_failed', 'Check its setup'],
] as const)(
  'a confirmed %s failure at %s gives a next step without engine output',
  (code, phase, reasonCode, action) => {
    const lastError = { code, phase, message: 'private diagnostic' };
    const decision = inboxEngineDecision(saved, true, {
      status: 'unavailable',
      lastError,
    });
    expect(decision).toMatchObject({
      kind: 'refused',
      reasonCode,
      reason: expect.stringContaining(action),
    });
    expect(JSON.stringify(decision)).not.toContain(lastError.message);
  },
);

test('the managed policy still applies before a connection answers', () => {
  const parsed = parseManagedPolicyDocument({
    schemaVersion: 1,
    organization: 'Example',
    limits: { engines: { allowed: ['claude'] } },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  installManagedEngineLimits({
    document: parsed.document,
    summary: summarizeManagedPolicy(parsed.document),
  });
  expect(inboxEngineDecision(saved, true, { status: 'probing' })).toMatchObject(
    { kind: 'refused', reasonCode: 'engine_not_allowed' },
  );
});

test('a failed read is forgotten, native chats skip it, and a wake checks a shared engine only once', async () => {
  const loadACPConfig = vi
    .fn()
    .mockRejectedValueOnce(new Error('unreadable'))
    .mockResolvedValue({ connections: [saved] });
  const getStatus = vi.fn(() => ({
    connections: [{ id: saved.id, status: 'available' }],
  }));
  const registry = vi
    .spyOn(agentRegistry, 'loadOrCreateAgentRegistry')
    .mockResolvedValue({ engineConnections: [{ id: saved.id }] } as never);
  vi.spyOn(descriptors, 'stationOwnsEngineSignIn').mockReturnValue(true);
  const status = vi.spyOn(auth, 'engineSignInStatus').mockResolvedValue({
    state: 'unauthenticated',
    source: 'station-vault',
    checkable: false,
  });
  const port = inboxEngineReadiness(
    {
      readSessionByThread: (id: string) => ({
        provider: id === 'claude' || id === 'codex' ? id : 'acp',
      }),
      readSessionConnectionId: () => saved.id,
    } as never,
    {
      configLoader: { loadACPConfig, loadAppConfig: async () => ({}) } as never,
      acpBridge: { getStatus } as never,
      eventBus: new EventBus(),
      getAgentConfigurationRevision: () => 1,
    },
  );
  const first = port.check('one');
  expect(port.check('claude')).toBeUndefined();
  expect(port.check('codex')).toBeUndefined();
  await expect(first).rejects.toThrow('unreadable');
  expect(status).not.toHaveBeenCalled();
  const answers = await Promise.all([port.check('one'), port.check('two')]);
  expect(answers).toMatchObject(
    [1, 2].map(() => ({
      kind: 'refused',
      reasonCode: ENGINE_SIGN_IN_REQUIRED_CODE,
    })),
  );
  expect(loadACPConfig).toHaveBeenCalledTimes(2);
  expect(registry).toHaveBeenCalledTimes(2);
  expect(getStatus).toHaveBeenCalledTimes(1);
  expect(status).toHaveBeenCalledExactlyOnceWith(saved, {
    detectOnly: true,
    commandOnly: true,
  });
  status.mockResolvedValue({
    state: 'authenticated',
    source: 'station-vault',
    checkable: false,
  });
  await expect(port.check('two')).resolves.toBeUndefined();
  expect(status).toHaveBeenCalledTimes(2);
});

test('a connected engine waits for the catalog without missing its completion or spinning on a failed reload', async () => {
  let finish!: () => void;
  function reload() {
    return new Promise<void>((resolve) => {
      finish = resolve;
    });
  }
  let queue = reload();
  let revision: number | null = null;
  let enabled = true;
  vi.spyOn(agentRegistry, 'loadOrCreateAgentRegistry').mockResolvedValue({
    engineConnections: [{ id: saved.id }],
  } as never);
  vi.spyOn(descriptors, 'stationOwnsEngineSignIn').mockReturnValue(false);
  const port = inboxEngineReadiness(
    {
      readSessionByThread: () => ({ provider: 'acp' }),
      readSessionConnectionId: () => saved.id,
    } as never,
    {
      configLoader: {
        loadACPConfig: async () => ({ connections: [{ ...saved, enabled }] }),
        loadAppConfig: async () => ({}),
      } as never,
      acpBridge: {
        getStatus: () => ({
          connections: [{ id: saved.id, status: 'available' }],
        }),
      } as never,
      eventBus: new EventBus(),
      getAgentConfigurationRevision: () => revision,
      getAgentConfigurationQueue: () => queue,
    },
  );
  const wake = vi.fn();
  const unsubscribe = port.subscribe(wake);
  const waiting = {
    kind: 'waiting',
    reason: 'Waiting for Station to load Notes helper',
    slowReason: 'Station is still loading Notes helper. Check it in Engines.',
  };
  await expect(port.check('one')).resolves.toEqual(waiting);
  await expect(port.check('two')).resolves.toEqual(waiting);
  expect(wake).not.toHaveBeenCalled();
  finish();
  await queue;
  expect(wake).toHaveBeenCalledTimes(1);
  await expect(port.check('one')).resolves.toEqual(waiting);
  expect(wake).toHaveBeenCalledTimes(1);
  enabled = false;
  await expect(port.check('one')).resolves.toMatchObject({
    kind: 'refused',
    reasonCode: 'engine_disabled',
  });

  enabled = true;
  queue = reload();
  await expect(port.check('two')).resolves.toEqual(waiting);
  revision = 4;
  finish();
  await queue;
  expect(wake).toHaveBeenCalledTimes(2);
  await expect(port.check('two')).resolves.toBeUndefined();

  revision = null;
  queue = reload();
  await expect(port.check('one')).resolves.toEqual(waiting);
  unsubscribe();
  finish();
  await queue;
  expect(wake).toHaveBeenCalledTimes(2);
});
