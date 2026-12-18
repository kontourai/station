import { isDeepStrictEqual } from 'node:util';
import {
  PAIRING_SCOPE_ORCHESTRATION_OPERATE,
  PAIRING_SCOPE_ORCHESTRATION_READ,
} from '@kontourai/station-contracts/environment-security';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { getRuntimeAuthenticatedRequestPrincipal } from '../../security/runtime-request-security.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import {
  AuthorityObservationRejected,
  assertAuthorityObservationLocalCurrent,
  type CaptureAuthorityObservationInput,
  captureAuthorityObservation,
  guardAuthorityObservationResponse,
  revalidateAuthorityObservation,
} from '../../services/identity/authority-observation.js';
import { identifyIngress } from '../../services/identity/identity-source.js';
import {
  ConversationHistoryLinks,
  HistoryLinkConflict,
  LinkedHistoryReader,
} from '../../services/identity/linked-conversation-history.js';
import {
  LOCAL_OPERATOR_PRINCIPAL_ID,
  PrincipalUnresolvedError,
} from '../../services/identity/principal-resolver.js';
import type { EventStore } from '../../services/orchestration/event-store.js';
import type { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';

const id = 'linked-conversation-history';
const decisionSchema = z
  .object({
    environmentId: z.string().min(1),
    deviceId: z.string().min(1),
    account: z.string().min(1).max(254),
    revision: z.string().uuid().nullable(),
    action: z.enum(['link', 'unlink']),
  })
  .strict();
const readSchema = z
  .object({
    revision: z.string().uuid(),
    cursor: z.string().uuid().optional(),
    conversation: z.string().min(1).max(1024).optional(),
    session: z.coerce.number().int().min(0).max(511).optional(),
  })
  .strict();

type Dependencies = Pick<
  CaptureAuthorityObservationInput,
  'resolveRequestPrincipal' | 'deploymentAuthentication'
> & {
  home: string;
  stationName: () => Promise<string>;
  preview: FeaturePreviewSelector;
  security: EnvironmentSecurityService;
  store: EventStore;
};

export function createLinkedConversationHistoryRoutes(deps: Dependencies) {
  const app = new Hono();
  const links = new ConversationHistoryLinks(deps.home);
  const { security, deploymentAuthentication } = deps;
  const enabled = () =>
    deps.preview.select({ enabled: () => true, disabled: () => false });
  async function handle(c: Context, mode: 'status' | 'change' | 'read') {
    c.header('Cache-Control', 'no-store');
    const request = c.req.raw;
    const runtimePrincipal = getRuntimeAuthenticatedRequestPrincipal(request);
    const reject = (): never => {
      throw new AuthorityObservationRejected(403, 'authority_changed');
    };
    const unavailable = () =>
      mode === 'status' ? c.json({ state: 'unavailable' }) : reject();
    try {
      requireFeaturePreview(deps.preview, id, 'Linked conversation history');
      if (
        runtimePrincipal?.authority !== 'device-credential' ||
        runtimePrincipal.deviceKind !== 'device'
      )
        return unavailable();
      const captured = await captureAuthorityObservation({
        request,
        runtimePrincipal,
        context: c,
        security,
        deploymentAuthentication,
        resolveRequestPrincipal: deps.resolveRequestPrincipal,
      });
      const { credential, capturedScopes, envelope } = captured;
      const device = security.identifyDevice(credential);
      const owner = security.credentialHasOwnerStanding(credential);
      const eligible = () =>
        security.credentialHasOwnerStanding(credential) === owner &&
        !security.credentialLocality(credential) &&
        !security.devicePairing.credentialAliasId(credential);
      if (
        !device ||
        device.id !== runtimePrincipal.deviceId ||
        device.kind !== 'device' ||
        device.credentialKind ||
        device.principalBinding ||
        captured.accountWasAuthenticated ||
        !eligible() ||
        !capturedScopes.includes(PAIRING_SCOPE_ORCHESTRATION_READ) ||
        !capturedScopes.includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE)
      )
        return unavailable();
      const ingress = identifyIngress(c);
      if (ingress && ingress.provider !== 'tailscale-serve')
        return unavailable();
      const expected = owner
        ? { id: LOCAL_OPERATOR_PRINCIPAL_ID }
        : ingress
          ? humanPrincipal(ingress.provider, ingress.subject, ingress.subject)
          : humanPrincipal('device', device.id, device.id);
      if (envelope.principal.id !== expected.id) return unavailable();
      const evidence = {
        deviceId: device.id,
        deviceName: device.name,
        environmentId: envelope.environmentId,
        stationName: await deps.stationName(),
        subject: ingress?.subject,
        requester: device.requester?.login,
      };
      const guard = { request, captured, security, deploymentAuthentication };
      const assertCurrent = () => {
        assertAuthorityObservationLocalCurrent(guard);
        if (!enabled() || !eligible() || request.signal.aborted) reject();
      };
      let link = links.current(evidence);
      let output: unknown = link;
      let visible = () => true;
      if (mode === 'change') {
        const body = await readBoundedRequestBody(request, 4096);
        if (body.status === 'too-large')
          return c.json({ error: 'History decision is too large.' }, 413);
        let input: unknown;
        try {
          if (body.status === 'ok') input = JSON.parse(body.body);
        } catch {
          return c.json({ error: 'Invalid JSON.' }, 400);
        }
        const parsed = decisionSchema.safeParse(input);
        if (!parsed.success)
          return c.json({ error: 'Review the history link again.' }, 400);
        await revalidateAuthorityObservation(guard);
        link = await links.change(evidence, parsed.data, assertCurrent);
        output = link;
      }
      if (mode === 'read') {
        const parsed = readSchema.safeParse(c.req.query());
        if (
          !parsed.success ||
          link.state !== 'linked' ||
          link.decision.revision !== parsed.data.revision
        )
          return reject();
        const reader = new LinkedHistoryReader(deps.store, link, owner);
        const { conversation, session, cursor } = parsed.data;
        if (conversation) {
          output = reader.text(conversation, session);
          if (!output)
            return c.json({ error: 'Conversation unavailable.' }, 404);
          visible = () => reader.stillVisible([conversation]);
        } else {
          const page = reader.list(links, cursor);
          visible = () =>
            reader.stillVisible(page.conversations.map(({ id }) => id));
          output = page;
        }
      }
      return await guardAuthorityObservationResponse(Response.json(output), {
        async probe() {
          await revalidateAuthorityObservation(guard);
          return {
            assertLocalCurrent() {
              assertCurrent();
              if (
                !isDeepStrictEqual(links.current(evidence), link) ||
                !visible()
              )
                reject();
            },
            async release() {},
          };
        },
      });
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404);
      if (error instanceof HistoryLinkConflict)
        return c.json({ error: 'Review the current history link.' }, 409);
      if (
        error instanceof PrincipalUnresolvedError ||
        error instanceof AuthorityObservationRejected
      )
        return c.json({ error: 'History access changed.' }, 403);
      return c.json({ error: 'History is unavailable.' }, 503);
    }
  }
  app.get('/history-link', (c) => handle(c, 'status'));
  app.post('/history-link', (c) => handle(c, 'change'));
  app.get('/history-link/conversations', (c) => handle(c, 'read'));
  return app;
}
