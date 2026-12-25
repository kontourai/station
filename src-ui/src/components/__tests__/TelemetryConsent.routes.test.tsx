/** @vitest-environment jsdom */
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_GRANT_PAIRING_SCOPE,
  pairingScopePresetString,
} from '@kontourai/station-contracts';
import type { AppConfig } from '@kontourai/station-contracts/config';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Hono } from 'hono';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const build = vi.hoisted(() => ({ endpoint: '' }));
vi.mock('../../../../src-server/domain/telemetry-build-constants.js', () => ({
  get STATION_AUTHOR_TELEMETRY_ENDPOINT() {
    return build.endpoint;
  },
}));

const bridge = vi.hoisted(() => ({
  request: vi.fn(),
  scopedRead: vi.fn(),
  scope: null as RecoveryScope | null,
  save: vi.fn(),
  config: {} as AppConfig,
}));
vi.mock('@kontourai/station-sdk', () => ({
  // #4519: the connected Station has no managed policy.
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  getJson: (...args: unknown[]) => bridge.scopedRead(...args),
  mutateJson: (url: string, method: string, _options: unknown, body: unknown) =>
    bridge.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  authenticatedFetch: (url: string, init?: RequestInit) =>
    bridge.request(url, init),
  useConfigQuery: () => ({ data: bridge.config }),
  useUpdateConfigMutation: () => ({
    isPending: false,
    mutate: (
      value: AppConfig,
      handlers: {
        onSuccess: (result: unknown) => void;
        onError: (error: unknown) => void;
      },
    ) => bridge.save(value).then(handlers.onSuccess, handlers.onError),
  }),
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../../hooks/useRecoveryConfig', () => ({
  useRecoveryConfig: () => ({ data: undefined }),
  recoveryConfigKey: (...parts: unknown[]) => parts,
}));
vi.mock('../../contexts/RecoveryQueryBoundary', () => ({
  useOptionalRecoveryScope: () => bridge.scope,
}));
vi.mock('../../contexts/ConfigContext', () => ({
  useConfig: () => bridge.config,
  useConfigSettled: () => true,
  useConfigActions: () => ({
    updateConfig: vi.fn(),
    recordFirstRunDecision: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock('../../hooks/useSystemStatus', () => ({
  useSystemStatus: () => ({ isFetching: false }),
}));
vi.mock('../../../../src-server/telemetry/metrics.js', () => ({
  configOps: { add: vi.fn() },
  usageTelemetryOutcomes: { add: vi.fn() },
}));

// Server owners compile in their own lane; load the real fixture without
// adding the server-only dependency graph to the browser typecheck.
const serverModule = (path: string) => `../../../../src-server/${path}`;
const { withOperatorPrincipal } = await import(
  serverModule('__test-utils__/operator-principal.js')
);
const { trackTempDirs } = await import(
  serverModule('__test-utils__/temp-dirs.js')
);
const { ConfigLoader } = await import(serverModule('domain/config-loader.js'));
const { createUsageTelemetryDisclosureRoutes } = await import(
  serverModule('routes/operations/usage-telemetry-disclosure.js')
);
const { createConfigRoutes } = await import(
  serverModule('routes/system/config.js')
);
const { UsageTelemetryService } = await import(
  serverModule('services/usage-telemetry-service.js')
);
const { createLogger } = await import(serverModule('utils/logger.js'));
const { setRuntimeAuthenticatedRequestPrincipal } = await import(
  serverModule('security/runtime-request-security.js')
);
const { setGrantedPairingScope } = await import(
  serverModule('security/pairing-route-scopes.js')
);

import type { RecoveryScope } from '../../contexts/RecoveryQueryBoundary';
import { StationConfigSection } from '../../views/settings/StationConfigSection';
import { firstRunStore } from '../first-run/first-run-store';
import { SHARING_LABELS } from '../UsageSharingChoices';
import {
  resetUsageTelemetryDisclosureDismissal,
  telemetryDestinationHint,
  UsageTelemetryDisclosure,
  UsageTelemetryDisclosureStep,
  usageSharingChoiceAuthority,
  useUsageTelemetryDisclosureState,
} from '../UsageTelemetryDisclosure';

const makeTempDir = trackTempDirs();

async function publisherFixture(
  doNotTrack?: string,
  endpointFromEnv?: string,
  options: {
    choices?: AppConfig['telemetryTier'];
    endpoint?: false;
    /**
     * Serve both routes to a credential holding this pairing scope instead of
     * the operator, through the runtime's own principal and scope seams, and
     * let the disclosure report that caller's capabilities.
     */
    callerScope?: string;
    /** The operator's destination policy (`telemetryPublisherPolicy`). */
    policy?: AppConfig['telemetryPublisherPolicy'];
  } = {},
) {
  const home = makeTempDir('station-telemetry-ui-');
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  await loader.loadAppConfig();
  bridge.config = await loader.updateAppConfig({
    telemetryTier: options.choices ?? { operator: 'lite', kontour: 'lite' },
    ...(options.policy ? { telemetryPublisherPolicy: options.policy } : {}),
    ...(endpointFromEnv || options.endpoint === false
      ? {}
      : { productTelemetryEndpoint: 'https://receiver.test/events' }),
  });
  const sent: unknown[] = [];
  const tiersAtSend: string[] = [];
  const logger = createLogger({ name: 'telemetry-ui-routes', level: 'error' });
  const env: NodeJS.ProcessEnv = doNotTrack ? { DO_NOT_TRACK: doNotTrack } : {};
  if (endpointFromEnv) env.STATION_PRODUCT_TELEMETRY_ENDPOINT = endpointFromEnv;
  const service = new UsageTelemetryService({
    homeDir: home,
    appConfig: bridge.config,
    version: '1.2.3',
    logger,
    env,
    fetch: async (_url: string, init: RequestInit) => {
      tiersAtSend.push((await loader.loadAppConfig()).telemetryTier?.operator);
      sent.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    },
  });
  const app = new Hono();
  const callerScope = options.callerScope;
  if (callerScope)
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'credential',
        credential: 'paired-device-credential',
        authority: 'device-credential',
        source: 'bearer',
        deviceId: 'paired-device',
        deviceKind: 'device',
      });
      setGrantedPairingScope(c, callerScope);
      await next();
    });
  app.route(
    '/config',
    withOperatorPrincipal(
      createConfigRoutes(
        loader,
        logger,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (
          updated: AppConfig,
          via?: Parameters<typeof service.refreshLiteConfirmations>[0],
        ) => {
          service.reconfigure(updated);
          if (via) await service.refreshLiteConfirmations(via);
        },
        (publisher: 'kontour' | 'operator', reason: 'privacy' | 'skip') =>
          service.recordTierLowering(publisher, reason),
        () => service.canSaveAuthorFull(),
      ),
    ),
  );
  app.route(
    '/api/usage-telemetry',
    createUsageTelemetryDisclosureRoutes(
      service,
      callerScope
        ? {
            authorizeCredential: () => true,
            resolveGrantedScope: () => callerScope,
            verifyOperatorCredential: () => false,
          }
        : undefined,
    ),
  );
  bridge.request.mockImplementation((url: string, init?: RequestInit) =>
    app.request(new URL(url).pathname + new URL(url).search, init),
  );
  bridge.save.mockImplementation(async (config: AppConfig) => {
    const response = await app.request('/config/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(config),
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    bridge.config = result.data;
    return result;
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { home, loader, service, client, sent, tiersAtSend, env };
}

import { TelemetryOutbox } from '../../views/settings/TelemetryOutbox';

beforeEach(() => {
  bridge.request.mockClear();
  bridge.save.mockClear();
  bridge.scopedRead.mockClear();
  resetUsageTelemetryDisclosureDismissal();
  firstRunStore.reset();
  bridge.scope = null;
  build.endpoint = '';
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountChoice(client: QueryClient, advance = vi.fn(), dialog = false) {
  return render(
    <QueryClientProvider client={client}>
      {dialog ? (
        <UsageTelemetryDisclosure firstRun />
      ) : (
        <UsageTelemetryDisclosureStep onAdvance={advance} />
      )}
    </QueryClientProvider>,
  );
}

const sharingAction = (tier: 'off' | 'lite' | 'full') =>
  ({
    off: 'Turn off',
    lite: 'Share anonymous counts',
    full: 'Share detailed usage',
  })[tier];

const calls = (suffix: string) =>
  bridge.request.mock.calls.filter(([url]) => {
    const { pathname, search } = new URL(String(url));
    return (suffix.includes('?') ? pathname + search : pathname).endsWith(
      suffix,
    );
  });

test('first run offers anonymous counts and Off when Kontour has a Lite-only receiver', async () => {
  build.endpoint = 'https://telemetry.kontourai.io/v1/lite/station';
  const { client, loader, service } = await publisherFixture();
  const advance = vi.fn();
  const view = mountChoice(client, advance);
  try {
    const save = await screen.findByRole('button', {
      name: 'Share anonymous counts',
    });
    await waitFor(() => expect(save).toHaveProperty('disabled', false));
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
    ).toHaveProperty('disabled', true);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.off }),
    ).toHaveProperty('disabled', false);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
    ).toHaveProperty('checked', true);
    fireEvent.click(save);
    await waitFor(() => expect(advance).toHaveBeenCalledOnce());
    expect((await loader.loadAppConfig()).telemetryTier?.kontour).toBe('lite');
    expect(calls('/acknowledgements')).toHaveLength(0);
  } finally {
    view.unmount();
    client.clear();
    await service.shutdown();
  }
});

test.each(['off', 'lite', 'full'] as const)(
  'the shared choice saves %s through real routes; detailed consent precedes activation',
  async (tier) => {
    const { client, loader, service, sent, tiersAtSend } =
      await publisherFixture();
    const advance = vi.fn();
    const view = mountChoice(client, advance);
    try {
      const anonymous = await screen.findByRole('radio', {
        name: /^Anonymous usage counts/,
      });
      expect(anonymous).toHaveProperty('checked', true);
      expect(anonymous.getAttribute('aria-describedby')).toBeTruthy();
      const description = document.getElementById(
        anonymous.getAttribute('aria-describedby')!,
      )?.textContent;
      expect(description).toContain('Daily counts');
      expect(description).toContain(
        'coarse tokens per engine from conversations run in Station',
      );
      fireEvent.click(
        screen.getByRole('radio', { name: SHARING_LABELS[tier] }),
      );
      if (tier === 'full')
        expect(
          screen.getByRole('region', { name: "What's included" }),
        ).toBeTruthy();
      bridge.request.mockClear();
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: sharingAction(tier) }),
        ).toHaveProperty('disabled', false),
      );
      fireEvent.click(
        screen.getByRole('button', { name: sharingAction(tier) }),
      );
      await waitFor(() => expect(advance).toHaveBeenCalledOnce());
      const saved = await loader.loadAppConfig();
      expect(saved.telemetryTier).toEqual({
        kontour: tier,
        operator: tier,
      });
      expect((await service.disclosure()).acknowledged).toBe(tier === 'full');
      const ordered = bridge.request.mock.calls.map(([url]) => String(url));
      if (tier === 'full') {
        expect(
          ordered.findIndex((url) => url.endsWith('/acknowledgements')),
        ).toBeGreaterThanOrEqual(0);
        expect(
          ordered.findIndex((url) => url.endsWith('/acknowledgements')),
        ).toBeLessThan(
          ordered.findIndex((url) =>
            new URL(url).pathname.endsWith('/config/app'),
          ),
        );
      } else expect(calls('/acknowledgements')).toHaveLength(0);
      expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
        tier,
      );
      await service.track('station_started', {
        version: '1.2.3',
        platform: process.platform,
        arch: process.arch,
      });
      await service.flush();
      expect(sent).toHaveLength(tier === 'full' ? 1 : 0);
      expect(tiersAtSend).toEqual(tier === 'full' ? ['full'] : []);
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test.each([
  ['full', 'off'],
  ['lite', 'off'],
  ['off', 'full'],
  ['lite', 'lite'],
] as const)(
  'under DNT, changing saved %s to %s uses the combined surface without acknowledging',
  async (previous, tier) => {
    const { client, loader, service } = await publisherFixture('1', undefined, {
      choices: { kontour: previous, operator: previous },
    });
    const advance = vi.fn();
    const view = mountChoice(client, advance);
    try {
      await screen.findByRole('region', { name: 'Do Not Track' });
      fireEvent.click(
        await screen.findByRole('radio', {
          name: new RegExp(`^${SHARING_LABELS[tier]}`),
        }),
      );
      bridge.request.mockClear();
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: sharingAction(tier) }),
        ).toHaveProperty('disabled', false),
      );
      fireEvent.click(
        screen.getByRole('button', { name: sharingAction(tier) }),
      );
      await waitFor(() => expect(advance).toHaveBeenCalledOnce());
      expect((await loader.loadAppConfig()).telemetryTier).toEqual({
        kontour: tier,
        operator: tier,
      });
      expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
        'off',
      );
      expect(calls('/acknowledgements')).toHaveLength(0);
      expect((await service.telemetryStatus()).liteNotices).toEqual({});
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test.each([undefined, '1'])(
  'an unconfigured home with both choices off does not reopen the prompt (DNT %s)',
  async (dnt) => {
    const { client, loader, service } = await publisherFixture(dnt, undefined, {
      choices: { kontour: 'off', operator: 'off' },
      endpoint: false,
    });
    const view = mountChoice(client, vi.fn(), true);
    try {
      await waitFor(() =>
        expect(calls('/api/usage-telemetry/status').length).toBeGreaterThan(0),
      );
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect((await service.disclosure()).endpointConfigured).toBe(false);
      expect(
        screen.queryByRole('dialog', { name: 'Usage sharing' }),
      ).toBeNull();
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test.each(['hidden', 'covered', 'offscreen'] as const)(
  'dismissal cannot record a notice from an unseen %s surface',
  async (hidden) => {
    const { client, loader, service } = await publisherFixture(
      undefined,
      undefined,
      { choices: {} },
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: hidden === 'offscreen' ? -400 : 100,
      bottom: hidden === 'offscreen' ? -200 : 300,
      height: 200,
      left: 0,
      right: 390,
      width: 390,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    if (hidden === 'hidden')
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const cover = document.createElement('div');
    cover.setAttribute('aria-modal', 'true');
    if (hidden === 'covered') document.body.append(cover);
    const advance = vi.fn();
    const view = mountChoice(client, advance);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
      expect(advance).toHaveBeenCalledOnce();
      expect((await service.telemetryStatus()).liteConfirmations).toEqual({});
      expect(
        calls('/config/app').filter(([, init]) => init?.method === 'PUT'),
      ).toHaveLength(0);
      expect((await service.telemetryStatus()).liteNotices).toEqual({});
      expect(calls('/lite-notices')).toHaveLength(0);
    } finally {
      cover.remove();
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test.each([false, true])(
  'Detailed acknowledges both configured destinations before saving; author refusal %s',
  async (refuse) => {
    build.endpoint = 'https://kontour.test/counts';
    const { client, loader, service, sent } = await publisherFixture();
    const refusedBeforeReview = await bridge.request(
      'http://station.test/config/app',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ telemetryTier: { kontour: 'full' } }),
      },
    );
    expect(refusedBeforeReview.status).toBe(400);
    expect((await refusedBeforeReview.json()).error).toBe(
      "The current confirmation for sharing detailed usage with Kontour is missing. Review what's included and save your choice.",
    );
    expect((await loader.loadAppConfig()).telemetryTier?.kontour).toBe('lite');
    const request = bridge.request.getMockImplementation()!;
    if (refuse)
      bridge.request.mockImplementation((url: string, init?: RequestInit) => {
        if (
          url.endsWith('/acknowledgements') &&
          JSON.parse(String(init?.body)).publisher === 'kontour'
        )
          return Promise.resolve(new Response(null, { status: 403 }));
        return request(url, init);
      });
    const advance = vi.fn();
    const view = mountChoice(client, advance);
    try {
      const detailed = await screen.findByRole('radio', {
        name: SHARING_LABELS.full,
      });
      await waitFor(() => expect(detailed).toHaveProperty('disabled', false));
      fireEvent.click(detailed);
      await screen.findByText('Kontour destination: kontour.test');
      bridge.request.mockClear();
      fireEvent.click(
        screen.getByRole('button', { name: 'Share detailed usage' }),
      );
      if (refuse) {
        await screen.findByRole('alert', { name: 'Sharing choice error' });
        expect(advance).not.toHaveBeenCalled();
        expect((await loader.loadAppConfig()).telemetryTier).toEqual({
          kontour: 'lite',
          operator: 'lite',
        });
        expect(calls('/config/app')).toHaveLength(0);
        expect(calls('/lite-notices')).toHaveLength(0);
      } else {
        await waitFor(() => expect(advance).toHaveBeenCalledOnce());
        const acknowledgements = calls('/acknowledgements');
        expect(acknowledgements).toHaveLength(2);
        expect(JSON.parse(acknowledgements[0][1].body)).toMatchObject({
          publisher: 'kontour',
          destination: build.endpoint,
          inventoryRevision: (await service.disclosure()).inventoryRevision,
          acknowledgementProtocol: 2,
        });
        expect((await service.disclosure('kontour')).acknowledged).toBe(true);
        expect((await service.disclosure()).acknowledged).toBe(true);
        expect((await loader.loadAppConfig()).telemetryTier).toEqual({
          kontour: 'full',
          operator: 'full',
        });
        const order = bridge.request.mock.calls;
        const choiceWrite = order.findIndex(
          ([url, init]) =>
            new URL(String(url)).pathname === '/config/app' &&
            init?.method === 'PUT',
        );
        expect(choiceWrite).toBeGreaterThanOrEqual(0);
        expect(
          order
            .slice(0, choiceWrite)
            .filter(([url]) =>
              new URL(String(url)).pathname.endsWith('/acknowledgements'),
            ),
        ).toHaveLength(2);
        await service.track('station_started', {
          version: '1.2.3',
          platform: process.platform,
          arch: process.arch,
        });
        await service.flush();
        expect(sent).toHaveLength(2);
      }
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test('a saved Lite choice under Do Not Track stays confirmed after it is turned off', async () => {
  const { client, loader, service, env } = await publisherFixture(
    '1',
    undefined,
    { choices: {} },
  );
  const advance = vi.fn();
  const view = mountChoice(client, advance);
  try {
    await screen.findByRole('region', { name: 'Do Not Track' });
    fireEvent.click(
      screen.getByRole('button', { name: 'Share anonymous counts' }),
    );
    await waitFor(() => expect(advance).toHaveBeenCalledOnce());
    expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
      'off',
    );
    delete env.DO_NOT_TRACK;
    service.reconfigure(await loader.loadAppConfig());
    expect(
      (await service.telemetryStatus()).liteConfirmations.operator,
    ).toMatchObject({
      tier: 'lite',
      via: 'onboarding',
    });
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
    await service.shutdown();
  }
});

test('an open prompt resets Detailed when Do Not Track changes before saving', async () => {
  const { client, loader, service, env } = await publisherFixture('1');
  const view = mountChoice(client, vi.fn());
  try {
    await screen.findByRole('region', { name: 'Do Not Track' });
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.full }));
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
    ).toHaveProperty('checked', true);
    delete env.DO_NOT_TRACK;
    await service.reconfigure(await loader.loadAppConfig());
    await client.invalidateQueries({ queryKey: ['telemetry-status'] });
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Do Not Track' })).toBeNull(),
    );
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
    ).toHaveProperty('checked', true);
    expect((await service.disclosure()).acknowledged).toBe(false);
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('a Detailed choice saved under DNT requires a fresh explicit confirmation after DNT is removed', async () => {
  const { client, loader, service, env } = await publisherFixture('1');
  const advance = vi.fn();
  const view = mountChoice(client, advance);
  try {
    await screen.findByRole('region', { name: 'Do Not Track' });
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.full }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Share detailed usage' }),
      ).toHaveProperty('disabled', false),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Share detailed usage' }),
    );
    await waitFor(() => expect(advance).toHaveBeenCalledOnce());
    view.unmount();
    delete env.DO_NOT_TRACK;
    await service.reconfigure(await loader.loadAppConfig());
    bridge.config = await loader.loadAppConfig();
    expect(bridge.config.telemetryTier).toEqual({
      kontour: 'full',
      operator: 'full',
    });
    client.clear();
    bridge.request.mockClear();
    const next = mountChoice(client, vi.fn(), true);
    await screen.findByRole('dialog', { name: 'Usage sharing' });
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
    ).toHaveProperty('checked', true);
    expect((await service.disclosure()).acknowledged).toBe(false);
    expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
      'lite',
    );
    expect(calls('/acknowledgements')).toHaveLength(0);
    await waitFor(() =>
      expect(
        screen.getByRole('radio', { name: SHARING_LABELS.full }),
      ).toHaveProperty('disabled', false),
    );
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.full }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Share detailed usage' }),
    );
    await waitFor(async () =>
      expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
        'full',
      ),
    );
    next.unmount();
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test.each(['acknowledgements', 'config/app'])(
  'a refused %s write leaves the choice open and never activates detailed sharing',
  async (suffix) => {
    const { client, loader, service } = await publisherFixture();
    const dispatch = bridge.request.getMockImplementation();
    if (!dispatch) throw new Error('Missing route fixture');
    bridge.request.mockImplementation((url: string, init?: RequestInit) =>
      new URL(String(url)).pathname.endsWith(`/${suffix}`) &&
      init?.method !== undefined
        ? new Response(JSON.stringify({ success: false }), { status: 403 })
        : dispatch(url, init),
    );
    const advance = vi.fn();
    const view = mountChoice(client, advance);
    try {
      await waitFor(() =>
        expect(
          screen.getByRole('radio', { name: SHARING_LABELS.full }),
        ).toHaveProperty('disabled', false),
      );
      fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.full }));
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Share detailed usage' }),
        ).toHaveProperty('disabled', false),
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Share detailed usage' }),
      );
      await screen.findByRole('alert');
      expect(advance).not.toHaveBeenCalled();
      expect((await loader.loadAppConfig()).telemetryTier.operator).toBe(
        'lite',
      );
      expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
        'lite',
      );
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test('an environment-configured additional destination discloses only its host, never its URL path', async () => {
  const { client, loader, service } = await publisherFixture(
    undefined,
    'https://receiver.test:8443/private-path',
    { choices: {} },
  );
  const view = mountChoice(client, vi.fn(), true);
  try {
    await screen.findByText('Additional destination: receiver.test:8443');
    expect((await service.disclosure()).additionalHost).toBe(
      'receiver.test:8443',
    );
    expect(screen.getByRole('dialog').textContent).not.toMatch(/private-path/);
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.full }));
    expect(
      screen.getByRole('region', { name: "What's included" }).textContent,
    ).toContain('definition version');
    expect(
      screen.getByRole('region', { name: "What's included" }).textContent,
    ).toContain('retry code');
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('Advanced controls keep independent saved choices through the real config route', async () => {
  const { client, loader, service } = await publisherFixture();
  const status = await service.telemetryStatus();
  const view = render(
    <QueryClientProvider client={client}>
      <StationConfigSection
        section="telemetry"
        containerScope="station"
        config={bridge.config}
        telemetryPublishers={status.publishers}
        onChange={(config) => {
          void bridge.save({ telemetryTier: config.telemetryTier });
        }}
      />
    </QueryClientProvider>,
  );
  try {
    const details = screen.getByText('Advanced', { exact: true })
      .parentElement!;
    details.setAttribute('open', '');
    fireEvent(details, new Event('toggle'));
    fireEvent.change(
      await screen.findByRole('combobox', { name: 'Kontour telemetry' }),
      { target: { value: 'off' } },
    );
    await waitFor(async () =>
      expect((await loader.loadAppConfig()).telemetryTier).toEqual({
        kontour: 'off',
        operator: 'lite',
      }),
    );
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('outbox displays sent JSON but never exposes dropped payload bytes, and is scoped and bounded', async () => {
  const { client, loader, home } = await publisherFixture();
  // Adversarial ledger data tests the UI outcome boundary, including a malformed dropped body.
  const entry = {
    publisher: 'operator',
    tier: 'lite',
    recordedAt: new Date().toISOString(),
    outcome: 'sent',
    reason: 'acknowledged',
    payload: { event: 'telemetry_dropped', count: 1 },
  };
  await writeFile(
    join(home, 'config', 'telemetry-outbox.json'),
    JSON.stringify([
      ...Array.from({ length: 55 }, (_, index) => ({
        ...entry,
        payload: { event: 'station_daily', event_id: `sent-${index}` },
      })),
      {
        ...entry,
        publisher: 'kontour',
        payload: { secret: 'other-publisher-payload' },
      },
      {
        ...entry,
        outcome: 'dropped',
        reason: 'transport',
        payload: { secret: 'dropped-secret-must-not-render' },
      },
      {
        ...entry,
        outcome: 'dropped',
        reason: 'notice',
        payload: { event: 'telemetry_dropped', count: 4 },
      },
    ]),
  );
  const view = render(
    <QueryClientProvider client={client}>
      <TelemetryOutbox publisher="operator" />
    </QueryClientProvider>,
  );
  try {
    await screen.findByText('4 observations');
    expect(screen.getAllByRole('listitem')).toHaveLength(50);
    expect(screen.getByText('Suppressed')).toBeTruthy();
    expect(screen.getByText('Dropped')).toBeTruthy();
    fireEvent.click(screen.getAllByText('View sent payload JSON')[0]);
    expect(screen.getByText(/sent-54/)).toBeTruthy();
    expect(view.container.textContent).not.toContain('dropped-secret');
    expect(view.container.textContent).not.toContain('other-publisher-payload');
    view.unmount();
    client.clear();
    const empty = render(
      <QueryClientProvider client={client}>
        <TelemetryOutbox publisher="kontour" />
      </QueryClientProvider>,
    );
    await screen.findByText(/View sent payload JSON/);
    await writeFile(join(home, 'config', 'telemetry-outbox.json'), '[]');
    fireEvent.click(
      screen.getByRole('button', { name: 'Refresh Kontour outbox' }),
    );
    await screen.findByText('Nothing has been sent to this destination.');
    empty.unmount();
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('outbox uses recovery scope and tolerates an unsent null payload', async () => {
  const { client, loader } = await publisherFixture();
  bridge.scope = {
    apiBase: 'http://recovery.test',
    identityKey: 'recovery-1',
    requestScope: {
      apiBase: 'http://recovery.test',
      authorityKey: 'captured-authority',
    },
  };
  bridge.scopedRead.mockResolvedValue(
    new Response(
      JSON.stringify({
        data: [
          {
            publisher: 'operator',
            tier: 'lite',
            recordedAt: '2026-10-18T00:00:00Z',
            outcome: 'dropped',
            reason: 'transport',
            payload: null,
          },
        ],
      }),
    ),
  );
  const view = render(
    <QueryClientProvider client={client}>
      <TelemetryOutbox publisher="operator" />
    </QueryClientProvider>,
  );
  try {
    await screen.findByText('Payload not displayed for an unsent record.');
    expect(bridge.scopedRead).toHaveBeenCalledWith(
      'http://recovery.test/api/usage-telemetry/outbox?publisher=operator&limit=50',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        requestScope: bridge.scope.requestScope,
      }),
    );
    expect(
      client.getQueryData([
        'telemetry-outbox',
        'http://recovery.test',
        'recovery-1',
        'operator',
      ]),
    ).toHaveLength(1);
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
    bridge.scope = null;
    build.endpoint = '';
  }
});

test.each([undefined, '1'])(
  'reopened mixed choices remain unchanged until a radio is selected (DNT %s)',
  async (dnt) => {
    const choices = { kontour: 'off', operator: 'full' } as const;
    const { client, loader } = await publisherFixture(dnt, undefined, {
      choices,
    });
    const view = mountChoice(client, vi.fn(), true);
    try {
      const first = await screen.findByRole('radio', {
        name: SHARING_LABELS.off,
      });
      await waitFor(() => expect(first).toHaveProperty('disabled', false));
      expect(
        screen
          .getAllByRole('radio')
          .filter((radio) => (radio as HTMLInputElement).checked),
      ).toHaveLength(0);
      await waitFor(() => expect(document.activeElement).toBe(first));
      expect(screen.getByText(/current choices differ/i)).toBeTruthy();
      bridge.request.mockClear();
      fireEvent.keyDown(first, { key: 'Enter', code: 'Enter' });
      fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(calls('/config/app')).toHaveLength(0);
      expect((await loader.loadAppConfig()).telemetryTier).toEqual(choices);
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test('reopened Detailed with stale confirmation keeps Detailed selected and renews it on Save', async () => {
  const { client, loader, service } = await publisherFixture(
    undefined,
    undefined,
    { choices: { kontour: 'full', operator: 'full' } },
  );
  const view = mountChoice(client, vi.fn(), true);
  try {
    expect((await service.disclosure()).acknowledged).toBe(false);
    const detailed = await screen.findByRole('radio', {
      name: SHARING_LABELS.full,
    });
    await waitFor(() => expect(detailed).toHaveProperty('disabled', false));
    expect(detailed).toHaveProperty('checked', true);
    await waitFor(() => expect(document.activeElement).toBe(detailed));
    fireEvent.keyDown(detailed, { key: 'Enter', code: 'Enter' });
    expect((await loader.loadAppConfig()).telemetryTier).toEqual({
      kontour: 'full',
      operator: 'full',
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Share detailed usage' }),
    );
    await waitFor(async () =>
      expect((await service.disclosure()).acknowledged).toBe(true),
    );
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect((await loader.loadAppConfig()).telemetryTier).toEqual({
      kontour: 'full',
      operator: 'full',
    });
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test('fresh choices preselect Anonymous and initially focus that radio', async () => {
  const { client, loader } = await publisherFixture(undefined, undefined, {
    choices: {},
  });
  const view = mountChoice(client, vi.fn(), true);
  try {
    const anonymous = await screen.findByRole('radio', {
      name: SHARING_LABELS.lite,
    });
    await waitFor(() => expect(anonymous).toHaveProperty('disabled', false));
    expect(anonymous).toHaveProperty('checked', true);
    await waitFor(() => expect(document.activeElement).toBe(anonymous));
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test.each(['off', 'dismiss', 'lite'] as const)(
  'an active day stays paused until an explicit choice, with action %s',
  async (action) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime('2026-10-12T10:00:00Z');
    const { client, loader, service, sent } = await publisherFixture(
      undefined,
      undefined,
      { choices: {} },
    );
    const view = mountChoice(client, vi.fn(), true);
    try {
      await service.track('client_connected', {
        surface: 'web',
        device_class: 'other',
        version: 'custom',
      });
      vi.setSystemTime('2026-10-13T10:00:00Z');
      await screen.findByRole('dialog', { name: 'Usage sharing' });
      await service.flushDaily();
      expect(sent).toEqual([]);
      expect((await service.telemetryStatus()).liteConfirmations).toEqual({});

      // Off is one deliberate choice away: pick it, then confirm.
      if (action === 'off')
        fireEvent.click(
          screen.getByRole('radio', { name: SHARING_LABELS.off }),
        );
      fireEvent.click(
        screen.getByRole('button', {
          name: action === 'dismiss' ? 'Not now' : sharingAction(action),
        }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await service.flushDaily();
      // The active day was before the choice, so not even a yes sends it.
      expect(sent).toEqual([]);
      vi.setSystemTime('2026-10-14T10:00:00Z');
      await service.track('client_connected', {
        surface: 'desktop',
        device_class: 'other',
        version: 'custom',
      });
      vi.setSystemTime('2026-10-15T10:00:00Z');
      await service.flushDaily();
      expect(sent).toEqual(
        action === 'lite'
          ? [expect.objectContaining({ surfaces_today: ['desktop'] })]
          : [],
      );
      expect(calls('/lite-notices')).toHaveLength(0);
      expect((await loader.loadAppConfig()).telemetryTier).toEqual(
        action === 'dismiss' ? {} : { kontour: action, operator: action },
      );
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
      await service.shutdown();
    }
  },
);
test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'Detailed copy remains plain in first-run and main Settings with real fields (DNT %s, mixed %s)',
  async (dnt, mixed) => {
    const choices = mixed
      ? ({ kontour: 'off', operator: 'lite' } as const)
      : ({ kontour: 'lite', operator: 'lite' } as const);
    const { client, loader, service } = await publisherFixture(
      dnt ? '1' : undefined,
      undefined,
      { choices },
    );
    const view = mountChoice(client);
    try {
      await screen.findByRole('radio', { name: SHARING_LABELS.full });
      expect(
        screen.getByText('Additional destination: receiver.test'),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.full }));
      // Detailed also sends the daily count, so agreeing to it must say so.
      expect(
        screen.getByRole('region', { name: "What's included" }).textContent,
      ).toContain('and the anonymous daily counts');
      expect(
        screen.getByRole('region', { name: "What's included" }).textContent,
      ).toContain('retry code');
      expect(
        screen.getByTestId('first-run-disclosure').textContent,
      ).not.toMatch(/\b(Lite|Full|publisher|operator|inventory|receipt)\b/i);
      view.unmount();
      const status = await service.telemetryStatus();
      const disclosure = await service.disclosure();
      function CopySettings() {
        const [draft, setDraft] = useState(bridge.config);
        return (
          <StationConfigSection
            section="telemetry"
            containerScope="station"
            config={draft}
            telemetryPublishers={status.publishers}
            telemetryDisclosure={disclosure}
            telemetryCounts={status.liteInventory}
            onChange={(patch) =>
              setDraft((current) => ({ ...current, ...patch }))
            }
          />
        );
      }
      const settings = render(
        <QueryClientProvider client={client}>
          <CopySettings />
        </QueryClientProvider>,
      );
      try {
        const main = screen.getByLabelText('Usage sharing choices');
        if (dnt)
          expect(
            screen.getByRole('region', { name: 'Do Not Track' }),
          ).toBeTruthy();
        expect(
          screen.getByText('Additional destination: receiver.test'),
        ).toBeTruthy();
        if (mixed) expect(main.textContent).toContain('Custom choices');
        expect(main.textContent).not.toMatch(
          /\b(Lite|Full|publisher|operator|inventory|receipt)\b/i,
        );
        fireEvent.click(
          screen.getByRole('radio', { name: SHARING_LABELS.full }),
        );
        expect(
          screen.getByRole('region', { name: "What's included" }).textContent,
        ).toContain('retry code');
        expect(main.textContent).not.toMatch(
          /\b(Lite|Full|publisher|operator|inventory|receipt)\b/i,
        );
      } finally {
        settings.unmount();
      }
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test.each(['close', 'escape', 'backdrop'] as const)(
  'guided first-run %s dismisses without choosing a tier',
  async (exit) => {
    const { client, loader, service } = await publisherFixture(
      undefined,
      undefined,
      { choices: {} },
    );
    bridge.config = { ...bridge.config, firstRun: { status: 'pending' } };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 300,
      right: 500,
      width: 500,
      height: 300,
      toJSON() {},
    });
    const view = render(
      <QueryClientProvider client={client}>
        <UsageTelemetryDisclosure firstRun />
      </QueryClientProvider>,
    );
    try {
      const dialog = await screen.findByRole('dialog');
      const anonymous = await screen.findByRole('radio', {
        name: /Anonymous usage counts/,
      });
      await waitFor(() => expect(document.activeElement).toBe(anonymous));
      expect(calls('/lite-notices')).toHaveLength(0);
      if (exit === 'close')
        fireEvent.click(
          screen.getByRole('button', { name: 'Close usage sharing' }),
        );
      else if (exit === 'escape') fireEvent.keyDown(dialog, { key: 'Escape' });
      else fireEvent.pointerDown(screen.getByRole('presentation'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect((await service.telemetryStatus()).liteConfirmations).toEqual({});
      expect((await loader.loadAppConfig()).telemetryTier).toEqual({});
      expect(
        calls('/config/app').filter(([, init]) => init?.method === 'PUT'),
      ).toHaveLength(0);
    } finally {
      view.unmount();
      client.clear();
      await service.shutdown();
      loader.dispose();
    }
  },
);

test.each(['full', 'lite'] as const)(
  'declining initial %s saves Off without a Full acknowledgement and survives Settings restart',
  async (previous) => {
    const { home, loader, service, client, sent } = await publisherFixture(
      undefined,
      undefined,
      { choices: { operator: previous, kontour: 'off' } },
    );
    const reconfigure = vi.spyOn(service, 'reconfigure');
    const advance = vi.fn();
    const view = mountChoice(client, advance);
    let settings: ReturnType<typeof render> | undefined;
    try {
      fireEvent.click(
        await screen.findByRole('radio', { name: SHARING_LABELS.off }),
      );
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Turn off' })).toHaveProperty(
          'disabled',
          false,
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
      await waitFor(() => expect(advance).toHaveBeenCalledOnce());
      expect(reconfigure).toHaveBeenCalledWith(
        expect.objectContaining({
          telemetryTier: expect.objectContaining({ operator: 'off' }),
        }),
      );
      const persisted = JSON.parse(
        await readFile(join(home, 'config', 'app.json'), 'utf8'),
      );
      expect(persisted.telemetryTier.operator).toBe('off');
      expect(persisted).not.toHaveProperty('telemetryEnabled');
      expect(calls('/acknowledgements')).toHaveLength(0);
      expect((await service.disclosure()).acknowledged).toBe(false);
      expect((await service.telemetryStatus()).publishers.operator.tier).toBe(
        'off',
      );
      await service.track('station_started', {
        version: '1.2.3',
        platform: process.platform,
        arch: process.arch,
      });
      await service.flush();
      expect(sent).toHaveLength(0);
      view.unmount();
      bridge.config = await loader.loadAppConfig();
      const status = await service.telemetryStatus();
      settings = render(
        <QueryClientProvider client={client}>
          <StationConfigSection
            containerScope="station"
            section="telemetry"
            config={bridge.config}
            telemetryPublishers={status.publishers}
            onChange={(config) => {
              void bridge.save({ telemetryTier: config.telemetryTier });
            }}
          />
        </QueryClientProvider>,
      );
      const details = screen.getByText('Advanced', { exact: true })
        .parentElement!;
      details.setAttribute('open', '');
      fireEvent(details, new Event('toggle'));
      expect(
        (
          screen.getByRole('combobox', {
            name: 'Operator telemetry',
          }) as HTMLSelectElement
        ).value,
      ).toBe('off');
      fireEvent.change(
        screen.getByRole('combobox', { name: 'Kontour telemetry' }),
        { target: { value: 'lite' } },
      );
      await waitFor(() =>
        expect(bridge.config.telemetryTier?.kontour).toBe('lite'),
      );
      const restarted = new ConfigLoader({
        projectHomeDir: home,
        watchFiles: false,
      });
      try {
        expect((await restarted.loadAppConfig()).telemetryTier).toEqual({
          kontour: 'lite',
          operator: 'off',
        });
      } finally {
        restarted.dispose();
      }
    } finally {
      settings?.unmount();
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

/**
 * Never prompt for a decision the caller cannot make, as the server reports
 * it. A QR/manual-code paired device holds neither `access:manage` (needed to
 * acknowledge Full or record the Lite notice) nor, if read-only, any config
 * write; a standard device may keep or lower tiers but not raise them.
 */
const READ_ONLY_SCOPE = pairingScopePresetString('read-only');
const STANDARD_SCOPE = pairingScopePresetString('standard');

/**
 * Mounts the standalone dialog beside a probe on the SAME query cache, and
 * resolves once the probe has seen the disclosure state settled with data —
 * the render in which the dialog decides whether to mount. Waiting on that
 * event, not on time, is what makes the dialog's absence meaningful.
 */
async function mountDialogUntilSettled(client: QueryClient) {
  let settled = false;
  function Probe() {
    const state = useUsageTelemetryDisclosureState();
    if (state.settled && state.data) settled = true;
    return null;
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Probe />
      <UsageTelemetryDisclosure firstRun />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(settled).toBe(true));
  return view;
}

test.each([
  ['a read-only paired device', READ_ONLY_SCOPE, undefined],
  ['a standard paired device outside DNT', STANDARD_SCOPE, undefined],
] as const)(
  'the usage-sharing dialog never mounts for %s, and writes no snooze',
  async (_caller, callerScope, dnt) => {
    // Positive control on the same host state: a caller holding the default
    // grant (access:manage included) is prompted, so the absence below is the
    // capability's doing, not a fixture that never reaches the dialog.
    const control = await publisherFixture(dnt, undefined, {
      callerScope: DEFAULT_GRANT_PAIRING_SCOPE,
      choices: {},
    });
    const shown = mountChoice(control.client, vi.fn(), true);
    try {
      expect(await screen.findByRole('dialog')).toBeTruthy();
    } finally {
      shown.unmount();
      control.client.clear();
      control.loader.dispose();
    }
    resetUsageTelemetryDisclosureDismissal();
    bridge.request.mockClear();

    const { client, loader } = await publisherFixture(dnt, undefined, {
      callerScope,
      choices: {},
    });
    const view = await mountDialogUntilSettled(client);
    try {
      expect(
        screen.queryByRole('dialog'),
        'prompted a device that cannot complete the decision',
      ).toBeNull();
      expect(
        localStorage.getItem('station.usage-telemetry-disclosure.snoozed'),
        'a prompt that was never shown was snoozed',
      ).toBeNull();
      expect(calls('/lite-notices')).toHaveLength(0);
      expect(calls('/config/app')).toHaveLength(0);
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

test('under DNT a standard paired device is prompted, may keep or lower, and is not offered Detailed', async () => {
  const { client, loader } = await publisherFixture('1', undefined, {
    callerScope: STANDARD_SCOPE,
  });
  const view = mountChoice(client, vi.fn(), true);
  try {
    expect(await screen.findByRole('dialog')).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.getByRole('radio', { name: SHARING_LABELS.off }),
      ).toHaveProperty('disabled', false),
    );
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
    ).toHaveProperty('disabled', false);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
      'offered a raise the config route refuses',
    ).toHaveProperty('disabled', true);
    expect(screen.getByTestId('usage-sharing-limit').textContent).toBe(
      'This device can keep or reduce sharing. More sharing is chosen on the host computer.',
    );
    fireEvent.click(screen.getByRole('radio', { name: SHARING_LABELS.off }));
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(async () =>
      expect((await loader.loadAppConfig()).telemetryTier).toEqual({
        kontour: 'off',
        operator: 'off',
      }),
    );
  } finally {
    view.unmount();
    client.clear();
    loader.dispose();
  }
});

test.each([
  {
    caller: 'read-only',
    callerScope: READ_ONLY_SCOPE,
    enabled: { off: false, lite: false, full: false },
    limit: 'Usage sharing is chosen on the host computer.',
  },
  {
    caller: 'standard',
    callerScope: STANDARD_SCOPE,
    enabled: { off: true, lite: true, full: false },
    limit:
      'This device can keep or reduce sharing. More sharing is chosen on the host computer.',
  },
] as const)(
  'Settings offers a $caller paired device only the choices the server accepts',
  async ({ callerScope, enabled, limit }) => {
    const { client, loader, service } = await publisherFixture(
      undefined,
      undefined,
      { callerScope },
    );
    const disclosure = (
      await (
        await bridge.request(
          'http://station.test/api/usage-telemetry/disclosure',
        )
      ).json()
    ).data;
    const status = await service.telemetryStatus();
    const view = render(
      <QueryClientProvider client={client}>
        <StationConfigSection
          section="telemetry"
          containerScope="station"
          config={bridge.config}
          savedTelemetryChoices={bridge.config.telemetryTier}
          telemetryPublishers={status.publishers}
          telemetryDisclosure={disclosure}
          telemetryChoiceAuthority={disclosure.capabilities}
          onChange={() => {}}
        />
      </QueryClientProvider>,
    );
    try {
      for (const tier of ['off', 'lite', 'full'] as const)
        expect(
          screen.getByRole('radio', { name: SHARING_LABELS[tier] }),
          `${tier} radio`,
        ).toHaveProperty('disabled', !enabled[tier]);
      expect(screen.getByTestId('usage-sharing-limit').textContent).toBe(limit);
      const kontour = screen.getByRole('combobox', {
        name: 'Kontour telemetry',
      });
      for (const tier of ['off', 'lite'] as const)
        expect(
          kontour.querySelector<HTMLOptionElement>(`option[value="${tier}"]`)
            ?.disabled,
          `Advanced ${tier} option`,
        ).toBe(!enabled[tier]);
    } finally {
      view.unmount();
      client.clear();
      loader.dispose();
    }
  },
);

/** Settings for a paired caller, fed the disclosure the real route served it. */
async function pairedSettings(
  callerScope: string,
  doNotTrack: string | undefined,
  choices: AppConfig['telemetryTier'],
  policy?: AppConfig['telemetryPublisherPolicy'],
) {
  const fixture = await publisherFixture(doNotTrack, undefined, {
    choices,
    callerScope,
    policy,
  });
  const disclosure = (
    await (
      await bridge.request('http://station.test/api/usage-telemetry/disclosure')
    ).json()
  ).data;
  const status = await fixture.service.telemetryStatus();
  const view = render(
    <QueryClientProvider client={fixture.client}>
      <StationConfigSection
        section="telemetry"
        containerScope="station"
        config={bridge.config}
        savedTelemetryChoices={bridge.config.telemetryTier}
        telemetryPublishers={status.publishers}
        telemetryDisclosure={disclosure}
        telemetryChoiceAuthority={disclosure.capabilities}
        onChange={() => {}}
      />
    </QueryClientProvider>,
  );
  return {
    ...fixture,
    view,
    cleanup: () => {
      view.unmount();
      fixture.client.clear();
      fixture.loader.dispose();
    },
  };
}

test('under DNT with no saved choice, Settings offers a standard device exactly what the route accepts', async () => {
  const f = await pairedSettings(STANDARD_SCOPE, '1', {});
  try {
    const lite = screen.getByRole('radio', { name: SHARING_LABELS.lite });
    expect(lite).toHaveProperty('checked', true);
    expect(lite).toHaveProperty('disabled', true);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
    ).toHaveProperty('disabled', true);
    expect(
      screen
        .getByRole('combobox', { name: 'Kontour telemetry' })
        .querySelector<HTMLOptionElement>('option[value="lite"]')?.disabled,
      'Advanced Anonymous counts disabled',
    ).toBe(true);
    const raise = await bridge.request('http://station.test/config/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        telemetryTier: { kontour: 'lite', operator: 'lite' },
      }),
    });
    expect(raise.status).toBe(403);
  } finally {
    f.cleanup();
  }
});

test.each([
  {
    caller: 'standard',
    callerScope: STANDARD_SCOPE,
    shows: 'Detailed sharing is confirmed on the host computer.',
    hides:
      "Review what's included, then select Save to confirm detailed sharing.",
  },
  {
    caller: 'access:manage',
    callerScope: DEFAULT_GRANT_PAIRING_SCOPE,
    shows:
      "Review what's included, then select Save to confirm detailed sharing.",
    hides: 'Detailed sharing is confirmed on the host computer.',
  },
] as const)(
  'a saved Detailed choice tells a $caller device only what it can do about it',
  async ({ callerScope, shows, hides }) => {
    const f = await pairedSettings(callerScope, undefined, {
      kontour: 'full',
      operator: 'full',
    });
    try {
      expect(screen.getByText(shows)).toBeTruthy();
      expect(screen.queryByText(hides)).toBeNull();
    } finally {
      f.cleanup();
    }
  },
);

test('with an Off destination default and no saved choice, a standard device is not offered Anonymous counts', async () => {
  // The baseline is the server-reported default, not a client guess of Lite:
  // the operator's destination policy makes it Off, so Anonymous counts is a
  // raise this device may not make.
  const f = await pairedSettings(
    STANDARD_SCOPE,
    undefined,
    {},
    { kontour: 'off', operator: 'off' },
  );
  try {
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.off }),
    ).toHaveProperty('disabled', false);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
      'offered a raise above the Off default',
    ).toHaveProperty('disabled', true);
    expect(
      screen
        .getByRole('combobox', { name: 'Kontour telemetry' })
        .querySelector<HTMLOptionElement>('option[value="lite"]')?.disabled,
    ).toBe(true);
    // And the same device's write of it is refused by the real route.
    const raise = await bridge.request('http://station.test/config/app', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        telemetryTier: { kontour: 'lite', operator: 'lite' },
      }),
    });
    expect(raise.status).toBe(403);
  } finally {
    f.cleanup();
  }
});

test('a failed Kontour author read alone leaves Settings offering what the capabilities allow (real hook, real routes)', async () => {
  // With an author destination built in, the disclosure state also reads
  // `?publisher=kontour`. Only that read fails here; the main read answers
  // with this standard device's capabilities, which must still decide.
  build.endpoint = 'https://author.example.test/events';
  const fixture = await publisherFixture(undefined, undefined, {
    callerScope: STANDARD_SCOPE,
  });
  const routes = bridge.request.getMockImplementation()!;
  bridge.request.mockImplementation((url: string, init?: RequestInit) =>
    String(url).includes('/api/usage-telemetry/disclosure?publisher=kontour')
      ? Promise.resolve(new Response('{}', { status: 500 }))
      : routes(url, init),
  );
  const status = await fixture.service.telemetryStatus();
  expect(status.authorEndpoint, 'fixture has no author read to fail').toBe(
    build.endpoint,
  );
  const seen: { isError: boolean; readError: boolean }[] = [];
  function LiveSettings() {
    const state = useUsageTelemetryDisclosureState();
    if (state.settled && state.data)
      seen.push({ isError: state.isError, readError: state.readError });
    return (
      <>
        <StationConfigSection
          section="telemetry"
          containerScope="station"
          config={bridge.config}
          savedTelemetryChoices={bridge.config.telemetryTier}
          telemetryPublishers={status.publishers}
          telemetryDisclosure={state.data}
          telemetryChoiceAuthority={usageSharingChoiceAuthority(state)}
          onChange={() => {}}
        />
        <span data-testid="destination-hint">
          {telemetryDestinationHint(state)}
        </span>
      </>
    );
  }
  const view = render(
    <QueryClientProvider client={fixture.client}>
      <LiveSettings />
    </QueryClientProvider>,
  );
  try {
    // The author read has failed (`isError`) and the main read has answered.
    await waitFor(() => expect(seen.at(-1)?.isError).toBe(true));
    expect(
      calls('/api/usage-telemetry/disclosure?publisher=kontour').length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.off }),
    ).toHaveProperty('disabled', false);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.lite }),
      'a failed author read limited the choices',
    ).toHaveProperty('disabled', false);
    expect(
      screen.getByRole('radio', { name: SHARING_LABELS.full }),
    ).toHaveProperty('disabled', true);
    expect(screen.getByTestId('usage-sharing-limit').textContent).toBe(
      'This device can keep or reduce sharing. More sharing is chosen on the host computer.',
    );
    // The destination is the main read's answer, which arrived.
    expect(screen.getByTestId('destination-hint').textContent).toBe(
      'Additional destination configured.',
    );
    expect(seen.at(-1)?.readError, 'the main read reported an error').toBe(
      false,
    );
  } finally {
    view.unmount();
    fixture.client.clear();
    fixture.loader.dispose();
  }
});
