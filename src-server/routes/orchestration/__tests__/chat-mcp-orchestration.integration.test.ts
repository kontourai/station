import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { pairingScopePresetString } from '@kontourai/station-contracts/environment-security';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { type Env, Hono } from 'hono';
import { expect, test, vi } from 'vitest';
import { serveConversationMcp } from '../../../../packages/cli/src/commands/conversation-mcp.js';
import { cliRequestScope } from '../../../../packages/cli/src/commands/core-api.js';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createOrchestrationRequestPrincipalResolver } from '../../../runtime/bootstrap/orchestration-request-principal.js';
import { configureRuntimeHttp } from '../../../runtime/bootstrap/runtime-http.js';
import { createStationOriginPolicy } from '../../../security/station-browser-origins.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import { createLogger } from '../../../utils/logger.js';
import { createAuthRoutes } from '../../system/auth.js';
import { createOrchestrationRoutes } from '../orchestration.js';

const tempDir = trackTempDirs();
const transport = vi.hoisted(() => vi.fn());
vi.mock('@modelcontextprotocol/server/stdio', () => ({
  StdioServerTransport: function StdioServerTransport() {
    return transport();
  },
}));

// Real MCP calls, SDK transport, paired-device credentials, HTTP admission and
// route validation. The parent projection and provider effects are scripted.
test('paired chat MCP delegates, observes, and cancels a child only while authorized', async () => {
  const security = new EnvironmentSecurityService({
    homeDir: tempDir('chat-mcp-'),
    environment: {},
  });
  await security.initialize();
  const pairing = security.devicePairing;
  const logger = createLogger({ name: 'chat-mcp', level: 'error' });
  const eventBus = new EventBus();
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(new GateTestAdapter()),
    logger,
    eventBus,
  });
  const app = new Hono<Env>();
  configureRuntimeHttp({
    app,
    logger,
    eventBus,
    security: {
      verifyCredential: (credential, request) =>
        request
          ? security.authorizeCredential(credential, request)
          : security.verifyCredential(credential),
      recognizeCredential: (credential) =>
        security.verifyCredential(credential),
      resolveGrantedScope: (credential) =>
        security.resolveGrantedScope(credential),
      resolveCredentialAuthority: (credential) =>
        pairing.identifyDevice(credential) ? 'device-credential' : undefined,
      resolveCredentialDeviceId: (credential) =>
        security.identifyDevice(credential)?.id,
      originPolicy: createStationOriginPolicy({ configured: [] }),
    },
  });
  app.route(
    '/api/auth',
    createAuthRoutes({
      resolveRequestPrincipal: createOrchestrationRequestPrincipalResolver({
        environmentSecurityService: security,
      }),
      security,
    }),
  );
  app.get('/api/feature-previews', (c) =>
    c.json({
      success: true,
      data: [{ id: 'conversation-mcp', enabled: true }],
    }),
  );
  app.get('/api/conversations/parent', (c) =>
    c.json({
      success: true,
      data: { id: 'parent', agentSlug: 'writer', projectSlug: 'app' },
    }),
  );
  const child = {
    taskId: 'child',
    sessionId: 'session',
    parentTaskId: 'parent',
    resumable: true,
    eventCount: 2,
    canInterrupt: true,
  };
  const delegateTask = vi
    .fn()
    .mockResolvedValue({ ...child, status: 'dispatched', turnId: 'first' });
  const observeDelegatedTask = vi
    .fn()
    .mockResolvedValue({ ...child, status: 'running' });
  const interruptDelegatedTask = vi.fn().mockResolvedValue({
    ...child,
    status: 'running',
    interruptRequested: true,
    interruptOutcome: 'cooperative',
  });
  app.route(
    '/api/orchestration',
    createOrchestrationRoutes(service, {
      eventBus,
      logger,
      getUserId: () => 'fixture-owner',
      delegateTask,
      observeDelegatedTask,
      interruptDelegatedTask,
    }),
  );
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  const client = new Client({ name: 'paired-chat-client', version: '1' });
  try {
    if (!server.listening) await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing test listener.');
    const base = `http://127.0.0.1:${address.port}`;
    function pair(preset: 'read-only' | 'delegation') {
      const offer = pairing.createOffer({
        endpoint: base,
        scope: pairingScopePresetString(preset),
      });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: `client-${preset}`,
        source: 'pairing-code',
        requesterPosition: 'unproven',
      });
      pairing.confirmRequest(
        pending.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      });
    }
    const control = pair('read-only');
    const credential = control.credential;
    setClientCredentialResolver(() => ({
      credential,
      origin: base,
      requestAuthority: { ...cliRequestScope(base), isCurrent: () => true },
    }));
    const [local, remote] = InMemoryTransport.createLinkedPair();
    transport.mockReturnValue(remote);
    await serveConversationMcp([
      { base, stationId: 'paired', access: 'control' },
    ]);
    await client.connect(local);
    const names = async () =>
      (await client.listTools()).tools.map(({ name }) => name);
    expect(await names()).not.toContain('delegate_task');
    expect(await names()).toContain('read_chat');
    const delegate = () =>
      client.callTool({
        name: 'delegate_task',
        arguments: {
          chatId: 'parent',
          agentSlug: 'reviewer',
          message: 'Review',
          clientTurnId: 'first-request',
        },
      });
    const status = () =>
      client.callTool({
        name: 'get_task_status',
        arguments: { chatId: 'child' },
      });
    const denied = await delegate();
    expect(denied.isError).toBe(true);
    expect(denied.content[0]).toMatchObject({
      text: expect.stringContaining('No action was sent'),
    });
    expect(delegateTask).not.toHaveBeenCalled();

    pairing.setDeviceScope(
      control.device.id,
      ['orchestration:read', 'orchestration:operate'],
      { kind: 'presented-credential' },
    );
    expect(await names()).toContain('delegate_task');
    expect((await delegate()).structuredContent).toMatchObject({
      chatId: 'child',
      parentChatId: 'parent',
      turnId: 'first',
    });
    expect(delegateTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        prompt: 'Review',
        parentTaskId: 'parent',
        clientTurnId: 'first-request',
        target: expect.objectContaining({
          agent: 'reviewer',
          workspace: { kind: 'project', projectSlug: 'app' },
        }),
      }),
    );
    expect((await status()).structuredContent).toMatchObject({
      chatId: 'child',
      status: 'running',
    });
    expect(observeDelegatedTask).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'child' }),
    );
    const canceled = await client.callTool({
      name: 'cancel_task',
      arguments: { chatId: 'child', turnId: 'first' },
    });
    expect(canceled.structuredContent).toMatchObject({
      chatId: 'child',
      interruptRequested: true,
      interruptOutcome: 'cooperative',
      status: 'running',
    });
    expect(interruptDelegatedTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ taskId: 'child', turnId: 'first' }),
    );
    pairing.setDeviceScope(control.device.id, ['orchestration:read'], {
      kind: 'presented-credential',
    });
    expect((await delegate()).isError).toBe(true);
    expect(delegateTask).toHaveBeenCalledTimes(1);
    expect(await names()).not.toContain('delegate_task');
    pairing.revokeDevice(control.device.id, 'operator-credential');
    expect((await status()).isError).toBe(true);
    expect(observeDelegatedTask).toHaveBeenCalledTimes(1);
  } finally {
    setClientCredentialResolver(undefined);
    await client.close();
    await service.shutdown();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
