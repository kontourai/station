import {
  CUSTOM_APPEARANCE_CSS_MAX_LENGTH,
  CUSTOM_APPEARANCE_GUIDE,
  CUSTOM_APPEARANCE_NAME_MAX_LENGTH,
  type CustomAppearance,
} from '@kontourai/station-contracts/custom-appearance';
import {
  getCustomAppearance,
  proposeCustomAppearance,
} from '@kontourai/station-sdk/client';
import { z } from 'zod';
import type { StationControlToolRegistry } from './station-control-mcp-server.js';
import {
  controlRequestOptions,
  jsonToolResult,
  resolveControlApiBase,
  toToolEnvelope,
} from './station-control-shared.js';

const hex = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
const modePalette = z
  .object({
    roles: z.record(z.string(), hex).optional(),
    accent: hex.optional(),
  })
  .strict();

/**
 * The person's custom appearance (docs/decisions/custom-appearance.md). An
 * agent reads it and proposes; it can never apply one. The person previews
 * the proposal in their own tab, and the route refuses an agent every step
 * after proposing.
 */
export function registerAppearanceTools(server: StationControlToolRegistry) {
  server.tool(
    'get_appearance',
    'Read before proposing. Returns the current appearance, revision, pending proposal, last preview report and guide to palette roles, CSS rules and stable selectors.',
    {},
    async () => {
      const result = await toToolEnvelope(
        getCustomAppearance(resolveControlApiBase(), controlRequestOptions()),
      );
      return jsonToolResult({ ...result, guide: CUSTOM_APPEARANCE_GUIDE });
    },
  );
  server.tool(
    'propose_appearance',
    'Propose small changes using the revision from get_appearance. Set visual.landscape for strength (River valley by default), with optional visual.scene (coast or dunes), or visual.background for an image. Ask the person to preview in chat or /appearance. Only they can keep it. You cannot see the result. Read get_appearance for the render report. Never claim it was applied.',
    {
      revision: z.string().min(1),
      name: z.string().min(1).max(CUSTOM_APPEARANCE_NAME_MAX_LENGTH),
      palette: z
        .object({ dark: modePalette.optional(), light: modePalette.optional() })
        .strict()
        .optional(),
      css: z.string().max(CUSTOM_APPEARANCE_CSS_MAX_LENGTH).optional(),
      visual: z
        .object({
          background: z
            .object({
              dataUrl: z.string(),
              size: z.enum(['cover', 'contain', 'tile']),
              position: z.enum(['center', 'top', 'bottom', 'left', 'right']),
              dim: z.number().min(0).max(1),
            })
            .strict()
            .optional(),
          scene: z.enum(['coast', 'dunes']).optional(),
          landscape: z.number().min(0.05).max(1).optional(),
          panelOpacity: z.number().min(0.5).max(1).optional(),
          radius: z.number().min(0).max(24).optional(),
          fontSize: z.number().min(12).max(20).optional(),
        })
        .strict()
        .optional(),
    },
    async ({ revision, name, palette, css, visual }) => {
      const result = await toToolEnvelope(
        proposeCustomAppearance(
          resolveControlApiBase(),
          {
            revision,
            appearance: {
              version: 1,
              name,
              // The route parses roles against the contract; this is its input.
              palette: (palette ?? {}) as CustomAppearance['palette'],
              css: css ?? '',
              ...(visual ? { visual } : {}),
            },
          },
          controlRequestOptions(),
        ),
      );
      return jsonToolResult({
        ...result,
        openPath: CUSTOM_APPEARANCE_GUIDE.openPath,
        state: result.success
          ? 'proposed'
          : result.outcome === 'indeterminate'
            ? 'unconfirmed'
            : 'refused',
      });
    },
  );
}
