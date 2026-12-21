import {
  COMPUTER_ACCESS_SETTINGS_PATH,
  COMPUTER_REASON_MAX_CHARS,
  COMPUTER_TEXT_MAX_CHARS,
} from '@kontourai/station-contracts/computer-access';
import { z } from 'zod';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import { api, jsonToolResult } from './station-control-shared.js';

async function callComputer(operation: string, body: Record<string, unknown>) {
  try {
    const result = await api(`/api/computer-agent/${operation}`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (typeof result?.ok !== 'boolean')
      return jsonToolResult(
        {
          ok: false,
          code: 'unavailable',
          settingsPath: COMPUTER_ACCESS_SETTINGS_PATH,
        },
        { failed: true },
      );
    if (result.ok && result.screenshot) {
      const { screenshot, ...metadata } = result;
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify(metadata) },
          {
            type: 'image' as const,
            data: screenshot.data as string,
            mimeType: screenshot.mimeType as string,
          },
        ],
      };
    }
    return jsonToolResult(result, { failed: result.ok === false });
  } catch {
    return jsonToolResult({ ok: false, code: 'unavailable' }, { failed: true });
  }
}

const bindingId = z
  .string()
  .uuid()
  .describe(
    'binding.bindingId from computer_status or computer_request_access.',
  );
const coordinate = z.number().min(0).max(16384);

/**
 * Computer access tools: one operator-approved native window, observed and
 * (with the control right) clicked, scrolled and typed into through
 * Station's bounded Cua Driver runtime. There is no desktop-wide capture,
 * no raw keyboard, and no command pass-through.
 */
export function registerComputerTools(registry: StationControlToolRegistry) {
  registry.tool(
    'computer_request_access',
    'Ask the Station operator to let this session see (and with control:true, click and type in) one window on their computer. The operator chooses the exact window in Settings. Returns pending until they decide; check with computer_status. Needs a bound verified session started by the operator.',
    {
      control: z.boolean().optional(),
      reason: z.string().min(1).max(COMPUTER_REASON_MAX_CHARS).optional(),
    },
    async (args) => callComputer('request', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'computer_status',
    "This session's approved window binding, pending request, or why the last binding ended.",
    {},
    async () => callComputer('status', {}),
  );
  registry.tool(
    'computer_screenshot',
    'Capture the approved window only. Coordinates for computer_act address this image. includeTree:true also returns its accessibility tree with element rows [n] for typing. Refused while the operator controls the window.',
    { bindingId, includeTree: z.boolean().optional() },
    async (args) => callComputer('screenshot', args),
    { replay: 'unsafe' },
  );
  registry.tool(
    'computer_act',
    'Click, scroll, or type in the approved window (needs the control right). x/y are pixels of the latest computer_screenshot. type writes into an editable element row [n] (a text field, not the window row) of that screenshot taken with includeTree:true, and must be the first action after it. Only a confirmed effect returns ok; outcome-unverified means sent but unproven: take a screenshot, never resend blindly. The operator can take control or revoke at any time.',
    {
      bindingId,
      actions: z
        .array(
          z.discriminatedUnion('kind', [
            z.object({
              kind: z.literal('click'),
              x: coordinate,
              y: coordinate,
              button: z.enum(['left', 'right', 'middle']).optional(),
              count: z.union([z.literal(1), z.literal(2)]).optional(),
            }),
            z.object({
              kind: z.literal('scroll'),
              x: coordinate,
              y: coordinate,
              direction: z.enum(['up', 'down', 'left', 'right']),
              amount: z.number().int().min(1).max(20).optional(),
            }),
            z.object({
              kind: z.literal('type'),
              element: z.number().int().min(0).max(100_000),
              text: z.string().min(1).max(COMPUTER_TEXT_MAX_CHARS),
            }),
          ]),
        )
        .min(1)
        .max(10),
    },
    async (args) => callComputer('act', args),
    { replay: 'unsafe' },
  );
}
