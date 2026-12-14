import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { classifyOperatorCredentialPosition } from '../../security/host-operator-credential.js';
import {
  PLUGIN_GATEWAY_PATH,
  pluginGatewayBinding,
} from '../../services/plugins/plugin-tool-gateway.js';

const rpc = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const call = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

/** Stateless Streamable HTTP. No proxying arbitrary MCP methods, URLs or headers. */
export function createPluginToolGatewayRoutes() {
  const app = new Hono();
  app.post(
    PLUGIN_GATEWAY_PATH + '/:server',
    bodyLimit({ maxSize: 1024 * 1024 }),
    async (c) => {
      c.header('Cache-Control', 'no-store');
      if (
        classifyOperatorCredentialPosition(c) !== 'host-direct' ||
        c.req.header('origin')
      )
        return c.text('Not found', 404);
      const token = /^Bearer ([\w-]+)$/i.exec(
        c.req.header('authorization') ?? '',
      )?.[1];
      const binding =
        token && pluginGatewayBinding(token, c.req.param('server') ?? '');
      if (!binding) return c.text('Unauthorized', 401);
      const parsed = rpc.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.text('Invalid request', 400);
      const { id, method, params } = parsed.data;
      if (id === undefined)
        return method.startsWith('notifications/')
          ? c.body(null, 202)
          : c.text('Missing request id', 400);
      const respond = (result: unknown) =>
        c.json({ jsonrpc: '2.0', id, result });
      const fail = (code: number, message: string) =>
        c.json({ jsonrpc: '2.0', id, error: { code, message } });
      try {
        switch (method) {
          case 'initialize': {
            const version = params?.protocolVersion;
            return respond({
              protocolVersion:
                typeof version === 'string' &&
                ['2025-03-26', '2025-06-18', '2025-11-25'].includes(version)
                  ? version
                  : '2025-11-25',
              capabilities: { tools: {} },
              serverInfo: { name: 'station-plugin-tools', version: '1.0.0' },
            });
          }
          case 'ping':
            return respond({});
          case 'tools/list':
            return respond(await binding.list());
          case 'tools/call': {
            const request = call.safeParse(params);
            if (!request.success) return fail(-32602, 'Invalid tool call');
            return respond(
              await binding.call(request.data.name, request.data.arguments),
            );
          }
          default:
            return fail(-32601, 'Method unavailable');
        }
      } catch {
        return fail(
          -32001,
          'Station could not authorize or run this plugin tool.',
        );
      }
    },
  );
  return app;
}
