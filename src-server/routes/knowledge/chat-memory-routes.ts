import { CHAT_MEMORY_MODES } from '@kontourai/station-contracts/knowledge-memory';
import { type Context, Hono } from 'hono';
import {
  type ChatMemoryPolicy,
  chatMemorySettings,
} from '../../knowledge-store/chat-memory-policy.js';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { MEMORY_SETTING_DISABLED } from './memory-routes.js';

export function createChatMemoryRoutes(deps: {
  enabled: () => boolean;
  owner: (request: Request, id?: string) => string | undefined;
  policy: ChatMemoryPolicy;
}) {
  const app = new Hono();
  app.get('/memory/chat-modes', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!deps.enabled()) return c.json(MEMORY_SETTING_DISABLED, 404);
    if (!deps.owner(c.req.raw))
      return c.json(
        { success: false, error: 'Private memory access denied.' },
        403,
      );
    return c.json({ success: true, data: { modes: CHAT_MEMORY_MODES } });
  });
  const settings = async (c: Context) => {
    c.header('Cache-Control', 'no-store');
    if (!deps.enabled()) return c.json(MEMORY_SETTING_DISABLED, 404);
    const id = c.req.param('conversationId');
    if (!id || id.length > 512 || id.includes('\0'))
      return c.json({ success: false, error: 'Invalid chat.' }, 400);
    const request = c.req.raw;
    const denied = () =>
      c.json({ success: false, error: 'Private memory access denied.' }, 403);
    try {
      const owner = deps.owner(request, id);
      if (!owner) return denied();
      if (request.method === 'PUT') {
        const raw = await readBoundedRequestBody(request, 1024);
        if (raw.status !== 'ok')
          return c.json(
            { success: false, error: 'Invalid memory settings.' },
            raw.status === 'too-large' ? 413 : 400,
          );
        let input: unknown;
        try {
          input = JSON.parse(raw.body);
        } catch {
          return c.json(
            { success: false, error: 'Invalid memory settings.' },
            400,
          );
        }
        const parsed = chatMemorySettings.safeParse(input);
        if (!parsed.success)
          return c.json(
            { success: false, error: 'Invalid memory settings.' },
            400,
          );
        if (
          request.signal.aborted ||
          !deps.enabled() ||
          deps.owner(request, id) !== owner
        )
          return denied();
        deps.policy.set(owner, id, parsed.data.mode);
      }
      return c.json({ success: true, data: deps.policy.read(owner, id) });
    } catch {
      return c.json(
        { success: false, error: 'Chat memory settings are unavailable.' },
        503,
      );
    }
  };
  app.get('/memory/chats/:conversationId', settings);
  app.put('/memory/chats/:conversationId', settings);
  return app;
}
