/**
 * #2436: the Station's default approval posture applies to every session
 * start, the unattended ones included (owner decision 2026-09-23). Raising it
 * to full access requires Station Owner authority. A device holding
 * `approval:full-access` can use it for a session without changing Station defaults.
 *
 * Real pieces: the Station's security service pairs the devices and stores
 * the grant, the runtime auth boundary stamps principal and scope, the config
 * route decides, and a real `ConfigLoader` writes a temp home.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppConfig } from '@kontourai/station-contracts/config';
import {
  PAIRING_SCOPE_APPROVAL_FULL_ACCESS,
  PAIRING_SCOPE_PRESETS,
  pairingScopePresetString,
} from '@kontourai/station-contracts/environment-security';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { ChatHostImagesSetting } from '../../../services/orchestration/chat-host-images-setting.js';
import type { EventBus } from '../../../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../../utils/internal-api-token.js';
import { createLogger } from '../../../utils/logger.js';
import { createConfigRoutes } from '../config.js';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

/**
 * Station's own internal principal: the per-boot token, the `local` caller
 * marker and a direct loopback socket. An agent's station-control tool calls
 * arrive this way, with the tool's origin marker; any holder of the token can
 * omit that marker, so it only ever restricts (#2436 review, #2493 review F1).
 * The operator's UI does not: its proxy hop is marked `remote` and carries
 * the browser's own credential.
 */
function internalRequestInit(agent: boolean, init: RequestInit) {
  return [
    {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
        ...(agent
          ? {
              [STATION_CONTROL_ORIGIN_HEADER]:
                STATION_CONTROL_ORIGIN_AGENT_TOOL,
            }
          : {}),
      },
    },
    { incoming: { socket: { remoteAddress: '127.0.0.1' } } },
  ] as const;
}

async function fixture() {
  vi.stubEnv('STATION_HOSTED_TENANT_REGISTRY_FILE', undefined);
  const root = mkdtempSync(join(tmpdir(), 'station-default-posture-grant-'));
  roots.push(root);
  const security = new EnvironmentSecurityService({
    homeDir: join(root, 'security'),
  });
  const operator = await security.initialize();
  const pairPhone = () => {
    const offer = security.devicePairing.createOffer({
      endpoint: 'https://station.example.test',
      scope: pairingScopePresetString('standard'),
    });
    const requested = security.devicePairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
    });
    security.devicePairing.confirmRequest(
      requested.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: requested.matchNumber, mayDeny: true },
    );
    return security.devicePairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: requested.requestId,
    });
  };
  const grant = (deviceId: string) =>
    security.devicePairing.setDeviceScope(
      deviceId,
      [...PAIRING_SCOPE_PRESETS.standard, PAIRING_SCOPE_APPROVAL_FULL_ACCESS],
      { kind: 'presented-credential' },
    );

  const logger = createLogger({
    name: 'default-posture-grant',
    level: 'error',
  });
  const configLoader = new ConfigLoader({
    projectHomeDir: join(root, 'station'),
  });
  // The race window: a mutation that lands after this route read the config
  // and before its own serialized mutation runs.
  let concurrentLowering: string | undefined;
  const mutate = configLoader.mutateAppConfig.bind(configLoader);
  configLoader.mutateAppConfig = (async (fn: never) => {
    const lowering = concurrentLowering;
    concurrentLowering = undefined;
    if (lowering)
      await mutate((() => ({ defaultApprovalMode: lowering })) as never);
    return mutate(fn);
  }) as typeof configLoader.mutateAppConfig;
  const lowerConcurrently = (mode: string) => {
    concurrentLowering = mode;
  };

  const app = new Hono();
  configureRuntimeHttp({
    app: app as never,
    logger,
    eventBus: { emit() {} } as unknown as EventBus,
    security: {
      verifyCredential: (candidate, request) =>
        request !== undefined &&
        security.authorizeCredential(candidate, request),
      recognizeCredential: (candidate) => security.verifyCredential(candidate),
      resolveGrantedScope: (candidate) =>
        security.resolveGrantedScope(candidate),
      resolveCredentialAuthority: (candidate) =>
        security.verifyOperatorCredential(candidate)
          ? 'operator-credential'
          : security.identifyDevice(candidate)
            ? 'device-credential'
            : undefined,
      resolveCredentialDeviceId: (candidate) =>
        security.identifyDevice(candidate)?.id,
      resolveCredentialLocality: (candidate) =>
        security.credentialLocality(candidate),
      resolveCredentialMintKind: (candidate) =>
        security.credentialMintKind(candidate),
      allowedOrigins: [],
    },
  });
  app.route('/config', createConfigRoutes(configLoader, logger));

  const save = async (credential: string, config: Partial<AppConfig>) => {
    const res = await app.request('/config/app', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(config),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const setDefault = (
    credential: string,
    defaultApprovalMode: NonNullable<AppConfig['defaultApprovalMode']>,
  ) => save(credential, { defaultApprovalMode });
  const setDefaultInternally = async (
    agent: boolean,
    defaultApprovalMode: string,
  ) => {
    const [init, env] = internalRequestInit(agent, {
      method: 'PUT',
      body: JSON.stringify({ defaultApprovalMode }),
    });
    const res = await app.request('/config/app', init, env as never);
    return { status: res.status, body: (await res.json()) as any };
  };
  const stored = async () =>
    (await configLoader.loadAppConfig()).defaultApprovalMode;

  return {
    operator,
    pairPhone,
    grant,
    save,
    setDefault,
    setDefaultInternally,
    stored,
    storedConfig: () => configLoader.loadAppConfig(),
    lowerConcurrently,
    configLoader,
  };
}

test('a Member cannot raise the Station default to full access without the grant', async () => {
  const f = await fixture();
  const phone = f.pairPhone();
  const refused = await f.setDefault(phone.credential, 'never');
  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe('approval-full-access-not-granted');
  expect(await f.stored()).toBeUndefined();
  const stricter = await f.setDefault(phone.credential, 'auto');
  expect(stricter.status).toBe(403);
  expect(stricter.body.error).toContain('Only this Station’s owner');
  expect(await f.stored()).toBeUndefined();
});

test('the owner may update Station safety; a session grant does not let a Member change it', async () => {
  const f = await fixture();
  expect((await f.setDefault(f.operator.credential, 'never')).status).toBe(200);
  expect(await f.stored()).toBe('never');
  // Settings round-trips the whole config: a standing never is not a raise.
  const phone = f.pairPhone();
  expect((await f.setDefault(phone.credential, 'never')).status).toBe(200);

  expect((await f.setDefault(f.operator.credential, 'ask')).status).toBe(200);
  f.grant(phone.device.id);
  const refused = await f.setDefault(phone.credential, 'never');
  expect(refused.status).toBe(403);
  expect(refused.body.error).toContain('Only this Station’s owner');
  expect(await f.stored()).toBe('ask');
});

test('the owner can change the approval guardian and a Member cannot overwrite it', async () => {
  const f = await fixture();
  const member = f.pairPhone();
  expect(
    (
      await f.save(f.operator.credential, {
        approvalGuardian: { enabled: true },
      })
    ).status,
  ).toBe(200);
  const refused = await f.save(member.credential, {
    approvalGuardian: { enabled: false },
  });
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({
    error:
      'Only this Station’s owner can change its permissions and safety settings.',
    persisted: false,
  });
  expect((await f.storedConfig()).approvalGuardian?.enabled).toBe(true);
});

test.each([
  { mcpUiHost: false },
  { registryTrust: { profiles: [] } },
  { chatServerLogApproval: true },
  { keepComputerAwake: true },
  { keepScreenAwake: true },
  { checkScriptsEnabled: true },
] satisfies Partial<AppConfig>[])(
  'only an Owner can change Station tool UI, registry trust, chat log, keep awake and check script settings (%j)',
  async (patch) => {
    const f = await fixture();
    const member = f.pairPhone();
    const refused = await f.save(member.credential, patch);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain('Only this Station’s owner');
    expect(await f.storedConfig()).not.toMatchObject(patch);
    expect((await f.save(f.operator.credential, patch)).status).toBe(200);
    expect(await f.storedConfig()).toMatchObject(patch);
  },
);

test('only the owner can turn Chat images from the host off or on, and the setting follows the owner', async () => {
  const f = await fixture();
  const member = f.pairPhone();
  // The runtime's reader over the same home (no saved preview choice).
  const setting = new ChatHostImagesSetting({
    readAppConfig: () => f.configLoader.readAppConfigSync(),
    savedPreviewChoice: () => undefined,
    forgetSavedPreviewChoice: async () => {},
    mutateAppConfig: (mutate) => f.configLoader.mutateAppConfig(mutate),
    logger: { info() {}, warn() {} },
  });
  expect(setting.enabled()).toBe(true);

  const refusedOff = await f.save(member.credential, { chatHostImages: false });
  expect(refusedOff.status).toBe(403);
  expect(refusedOff.body).toMatchObject({
    error:
      'Only this Station’s owner can change its permissions and safety settings.',
    persisted: false,
  });
  expect(setting.enabled()).toBe(true);

  const off = await f.save(f.operator.credential, { chatHostImages: false });
  expect(off.status).toBe(200);
  expect((await f.storedConfig()).chatHostImages).toBe(false);
  expect(setting.enabled()).toBe(false);

  const refusedOn = await f.save(member.credential, { chatHostImages: true });
  expect(refusedOn.status).toBe(403);
  expect(setting.enabled()).toBe(false);
  // Settings round-trips the whole config: the standing value is no change.
  expect(
    (await f.save(member.credential, { chatHostImages: false })).status,
  ).toBe(200);

  expect(
    (await f.save(f.operator.credential, { chatHostImages: true })).status,
  ).toBe(200);
  expect(setting.enabled()).toBe(true);
});

test("an agent's station-control call, marked or not, cannot raise the Station default to full access", async () => {
  const f = await fixture();
  const refused = await f.setDefaultInternally(true, 'never');
  expect(refused.status).toBe(403);
  expect(refused.body.code).toBe('approval-full-access-not-granted');
  expect(await f.stored()).toBeUndefined();

  // #2493 review F1: without the marker it is still the internal
  // principal any holder of the per-boot token can present.
  const unmarked = await f.setDefaultInternally(false, 'never');
  expect(unmarked.status).toBe(403);
  expect(unmarked.body.code).toBe('approval-full-access-not-granted');
  expect(await f.stored()).toBeUndefined();
});

test('a save that read a standing never cannot land it after the operator lowered the default', async () => {
  const f = await fixture();
  expect((await f.setDefault(f.operator.credential, 'never')).status).toBe(200);
  const phone = f.pairPhone();
  // The phone's whole-config save resends `never`; the operator's lowering
  // to Ask lands between the route's read and the phone's mutation.
  f.lowerConcurrently('ask');
  const raced = await f.setDefault(phone.credential, 'never');
  expect(raced.status).toBe(403);
  expect(raced.body.code).toBe('approval-full-access-not-granted');
  expect(await f.stored()).toBe('ask');
});
