import {
  PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
  type TelemetryFeedback,
} from '@kontourai/station-contracts/product-telemetry';
import { isTelemetryPublisherId } from '@kontourai/station-shared/plugin-telemetry';
import { parseTelemetryFeedback } from '@kontourai/station-shared/product-telemetry';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { requestMayBeAnAgent } from '../../security/coding-authority.js';
import {
  managedCapabilityRefusalBody,
  telemetryAllowedByManagedPolicy,
} from '../../security/managed-capability-limits.js';
import { grantedPairingScope } from '../../security/pairing-route-scopes.js';
import { requestFromPluginPane } from '../../security/plugin-pane-context.js';
import type { CurrentRuntimeRequestPrincipalSecurity } from '../../security/runtime-request-security.js';
import {
  mayRaiseTelemetryChoice,
  telemetryChoiceCapabilities,
} from '../../security/telemetry-choice-authority.js';
import type { UsageTelemetryService } from '../../services/usage-telemetry-service.js';
import {
  checkOtelTelemetryConnection,
  getOtelTelemetryDeliveryStatus,
} from '../../telemetry-delivery-state.js';

/** The inventory is served from the emitter's source so disclosure copy cannot drift. */
/**
 * Accepts a getter because routes are registered inside `initializeRuntime`
 * (runtime-initialize.ts) BEFORE `StationRuntime` constructs its
 * `UsageTelemetryService` (station-runtime.ts, after initialize returns). A
 * service captured by value at mount time is therefore always undefined; the
 * handler must resolve it per request and answer 503 until it exists.
 */
export function createUsageTelemetryDisclosureRoutes(
  serviceOrGetter:
    | UsageTelemetryService
    | (() => UsageTelemetryService | undefined),
  /**
   * The runtime's credential authority. With it, every disclosure answer
   * carries `capabilities` for THIS caller, so a client never offers a choice
   * the server would refuse. Unit harnesses without ingress omit it.
   */
  security?: CurrentRuntimeRequestPrincipalSecurity,
) {
  const resolve = () =>
    typeof serviceOrGetter === 'function' ? serviceOrGetter() : serviceOrGetter;
  const forCaller = <T extends object>(
    c: Context,
    service: UsageTelemetryService,
    disclosure: T,
  ) =>
    security
      ? {
          ...disclosure,
          capabilities: {
            ...telemetryChoiceCapabilities(
              c.req.raw,
              security,
              grantedPairingScope(c),
            ),
            defaults: service.telemetryChoiceDefaults(),
          },
        }
      : disclosure;
  const app = new Hono();
  for (const path of ['/feedback', '/lite-notices']) {
    app.on('POST', path, async (c, next) => {
      if (requestMayBeAnAgent(c.req.raw) || requestFromPluginPane(c.req.raw))
        return c.json(
          { success: false, error: { code: 'telemetry_user_action_required' } },
          403,
        );
      await next();
    });
  }
  app.post('/installation', bodyLimit({ maxSize: 512 }), async (c) => {
    c.header('Cache-Control', 'private, no-store');
    if (!mayRaiseTelemetryChoice(c.req.raw, grantedPairingScope(c)))
      return c.json(
        { success: false, error: { code: 'telemetry_user_action_required' } },
        403,
      );
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    const analytics = service.installationAnalytics;
    const body = await c.req
      .json<Record<string, unknown> | null>()
      .catch(() => null);
    const status = analytics?.status();
    if (!analytics || (!status?.enrolled && !status?.available))
      return c.json(
        {
          success: false,
          error:
            'Enable Installation analytics in Settings → Advanced → Feature previews and choose the daily report.',
          code: 'feature_preview_disabled',
          previewId: 'installation-analytics',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        },
        404,
      );
    if (body?.action === 'enroll') {
      if (!telemetryAllowedByManagedPolicy())
        return c.json(
          { success: false, error: { code: 'telemetry_managed' } },
          403,
        );
      if (
        !(await service.withChoiceWriteLock(
          async (pending) =>
            !pending && analytics.enroll(body.population, body.revision),
        ))
      )
        return c.json(
          { success: false, error: { code: 'installation_consent_invalid' } },
          409,
        );
    } else if (body?.action === 'stop' || body?.action === 'erase') {
      if (!(await analytics.withdraw(body.action === 'erase')))
        return c.json(
          { success: false, error: { code: 'deletion_unconfirmed' } },
          503,
        );
    } else if (body?.action !== 'status')
      return c.json({ success: false, error: { code: 'invalid_action' } }, 400);
    return c.json({ success: true, data: analytics.status() });
  });
  app.on('POST', '/feedback', bodyLimit({ maxSize: 1024 }));
  app.on('POST', '/lite-notices', bodyLimit({ maxSize: 1024 }));
  app.get('/outbox', async (c) => {
    const publisher = c.req.query('publisher');
    if (publisher !== undefined && !isTelemetryPublisherId(publisher))
      return c.json(
        { success: false, error: { code: 'telemetry_publisher_invalid' } },
        400,
      );
    const rawLimit = c.req.query('limit');
    const limit = rawLimit === undefined ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      return c.json(
        { success: false, error: { code: 'telemetry_outbox_limit_invalid' } },
        400,
      );
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      success: true,
      data: (await service.outbox(publisher)).slice(-limit),
    });
  });
  app.post('/feedback', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    let feedback: TelemetryFeedback;
    try {
      feedback = parseTelemetryFeedback(body);
      if (!isTelemetryPublisherId(feedback.publisher))
        throw new Error('Unsupported feedback publisher');
    } catch {
      return c.json(
        { success: false, error: { code: 'telemetry_feedback_invalid' } },
        400,
      );
    }
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    if (!(await service.submitFeedback(feedback)))
      return c.json(
        { success: false, error: { code: 'telemetry_feedback_not_available' } },
        409,
      );
    c.header('Cache-Control', 'private, no-store');
    return c.json({ success: true });
  });
  app.post('/lite-notices', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).sort().join(',') !== 'inventoryRevision,publisher' ||
      !('publisher' in body) ||
      !isTelemetryPublisherId(body.publisher) ||
      !('inventoryRevision' in body) ||
      typeof body.inventoryRevision !== 'string'
    )
      return c.json(
        { success: false, error: { code: 'telemetry_notice_invalid' } },
        400,
      );
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    const status = await service.telemetryStatus();
    const publisherStatus = status.publishers[body.publisher];
    if (!publisherStatus)
      return c.json(
        { success: false, error: { code: 'telemetry_publisher_invalid' } },
        400,
      );
    if (
      body.inventoryRevision !==
      (body.publisher === 'kontour' || body.publisher === 'operator'
        ? status.liteInventoryRevision
        : publisherStatus.liteInventoryRevision)
    )
      return c.json(
        { success: false, error: { code: 'telemetry_notice_changed' } },
        409,
      );
    if (publisherStatus.reason === 'DNT')
      return c.json(
        { success: false, error: { code: 'telemetry_notice_DNT' } },
        409,
      );
    await service.recordLiteNotice(body.publisher, body.inventoryRevision);
    return c.json({ success: true });
  });
  app.get('/status', async (c) => {
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    c.header('Cache-Control', 'private, no-store');
    return c.json({ success: true, data: await service.telemetryStatus() });
  });
  app.get('/delivery-status', async (c) => {
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      success: true,
      data: {
        protocol: 'station-telemetry-delivery/v1',
        product: await service.deliveryStatus(),
        otel: getOtelTelemetryDeliveryStatus(),
      },
    });
  });
  app.post('/connection-checks/:transport', async (c) => {
    const transport = c.req.param('transport');
    if (transport !== 'product' && transport !== 'otel')
      return c.json(
        { success: false, error: { code: 'telemetry_transport_invalid' } },
        400,
      );
    // #4521: a connection check contacts the destination; with telemetry
    // turned off by the managed policy, nothing is contacted.
    if (!telemetryAllowedByManagedPolicy())
      return c.json(managedCapabilityRefusalBody('usage sharing'), 403);
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    c.header('Cache-Control', 'private, no-store');
    const result =
      transport === 'product'
        ? await service.checkConnection()
        : await checkOtelTelemetryConnection();
    return c.json({ success: true, data: result });
  });
  app.get('/disclosure', async (c) => {
    const publisher = c.req.query('publisher');
    if (publisher !== undefined && !isTelemetryPublisherId(publisher))
      return c.json(
        { success: false, error: { code: 'telemetry_publisher_invalid' } },
        400,
      );
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    if (
      publisher === 'kontour' &&
      !(await service.telemetryStatus()).authorEndpoint
    )
      return c.json(
        { success: false, error: { code: 'telemetry_unconfigured' } },
        409,
      );
    if (publisher && !(await service.telemetryStatus()).publishers[publisher])
      return c.json(
        { success: false, error: { code: 'telemetry_publisher_invalid' } },
        400,
      );
    return c.json({
      success: true,
      data: forCaller(c, service, await service.disclosure(publisher)),
    });
  });
  app.post('/disclosure/acknowledgements', async (c) => {
    if (requestMayBeAnAgent(c.req.raw) || requestFromPluginPane(c.req.raw))
      return c.json(
        {
          success: false,
          error:
            'Agents cannot acknowledge telemetry consent. The operator can review it in Settings.',
        },
        403,
      );
    const service = resolve();
    if (!service)
      return c.json(
        { success: false, error: { code: 'telemetry_not_ready' } },
        503,
      );
    const body: unknown = await c.req.json().catch(() => null);
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !('acknowledgementProtocol' in body) ||
      body.acknowledgementProtocol !==
        PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL
    )
      return c.json(
        {
          success: false,
          error: {
            code: 'telemetry_acknowledgement_protocol_unsupported',
            message:
              'Update this app to acknowledge the current usage telemetry inventory.',
            requiredProtocol: PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
          },
        },
        426,
      );
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !('inventoryRevision' in body) ||
      typeof body.inventoryRevision !== 'string'
    )
      return c.json(
        {
          success: false,
          error: 'The displayed inventory revision is required.',
        },
        400,
      );
    const publisher = 'publisher' in body ? body.publisher : 'operator';
    if (!isTelemetryPublisherId(publisher))
      return c.json(
        { success: false, error: { code: 'telemetry_publisher_invalid' } },
        400,
      );
    const status = await service.telemetryStatus();
    if (publisher === 'kontour' && !status.authorEndpoint)
      return c.json(
        { success: false, error: { code: 'telemetry_unconfigured' } },
        409,
      );
    if (publisher === 'kontour' && !status.publishers.kontour.fullAvailable)
      return c.json(
        { success: false, error: { code: 'telemetry_detailed_unavailable' } },
        409,
      );
    if (!status.publishers[publisher])
      return c.json(
        { success: false, error: { code: 'telemetry_publisher_invalid' } },
        400,
      );
    const disclosure = await service.disclosure(publisher);
    if (
      publisher !== 'operator' &&
      (!('destination' in body) || body.destination !== disclosure.destination)
    )
      return c.json(
        { success: false, error: { code: 'telemetry_destination_changed' } },
        409,
      );
    if (body.inventoryRevision !== disclosure.inventoryRevision)
      return c.json(
        {
          success: false,
          error:
            'Usage telemetry disclosure changed; review the current inventory.',
        },
        409,
      );
    if (disclosure.publishers[publisher].reason === 'DNT')
      return c.json(
        {
          success: false,
          error:
            'Full telemetry must be confirmed after DO_NOT_TRACK is removed.',
        },
        409,
      );
    if (publisher !== 'operator')
      await service.acknowledgeDisclosure(
        body.inventoryRevision,
        publisher,
        disclosure.destination,
      );
    else await service.acknowledgeDisclosure(body.inventoryRevision);
    // Same shape as the GET's answer, for any client that caches it instead.
    return c.json({
      success: true,
      data: forCaller(c, service, await service.disclosure(publisher)),
    });
  });
  return app;
}
