import { z } from 'zod';
import { htmlReplyChoicesSchema } from '../services/html-replies.js';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

export function registerHtmlReplyTools(registry: StationControlToolRegistry) {
  const shape = {
    html: z
      .string()
      .max(256 * 1024)
      .describe(
        'Sandboxed HTML with inline scripts. CSP blocks ordinary network loads. Published nested srcdoc frames may use WebRTC. Never ask for secrets. Use --background, --foreground, --accent, --chart-1..6. Quoted absolute workspace PNG/JPEG/GIF/WebP paths are embedded.',
      ),
    height: z.number().int().min(100).max(2000).default(500),
  };
  registry.tool(
    'html_render',
    'Publish inline HTML after inspecting html_preview. Station retains it with the conversation. Use the returned page reference in place of repeating HTML.',
    {
      ...shape,
      choices: htmlReplyChoicesSchema
        .optional()
        .describe(
          'With Visual reply actions, add choices below the page. Highlight via parent.postMessage({type:"html-reply-highlight-choice",choiceId:id},"*"). Viewers alone choose and send.',
        ),
    },
    async (args) =>
      jsonToolResult(
        await api('/api/html-replies/render', {
          method: 'POST',
          body: JSON.stringify(args),
        }),
      ),
  );
  registry.tool(
    'html_preview',
    'Preview HTML in isolated Chromium. Returns PNG, contentHeight and console output. Enforces size, height, two concurrent previews and a 15-second timeout.',
    {
      ...shape,
      width: z.number().int().min(320).max(1920).default(1024),
      theme: z.enum(['light', 'dark']).default('dark'),
    },
    async (args) => {
      const result = await api('/api/html-replies/preview', {
        method: 'POST',
        body: JSON.stringify(args),
      });
      if (result?.success !== true) return jsonToolResult(result);
      const { png, ...metadata } = result.data;
      return {
        content: [
          { type: 'image' as const, data: png, mimeType: 'image/png' },
          { type: 'text' as const, text: JSON.stringify(metadata) },
        ],
      };
    },
  );
}
