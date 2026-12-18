import {
  type FleetPlacementRequest,
  MAX_PLACEMENT_PEERS,
} from '@kontourai/station-contracts/contribution';
import { Hono } from 'hono';
import { z } from 'zod/v3';
import { compareFleetPlacement } from '../../services/projects/fleet-placement.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import { getBody, validate } from '../schemas/schemas.js';

const id = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.trim() === value);
const placement = z
  .object({
    projectSlug: id,
    localProjectId: id,
    portableProjectId: id,
    resourceId: id,
    agentId: id,
    executionAgentId: id.optional(),
    expectedDefinitionFingerprint: id.optional(),
    model: id.optional(),
    destinations: z
      .array(
        z
          .object({
            environmentId: id,
            updatedAt: z.number().int().nonnegative().safe(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_PLACEMENT_PEERS)
      .refine(
        (rows) =>
          new Set(rows.map((row) => row.environmentId)).size === rows.length,
      ),
  })
  .strict();

export function createFleetPlacementRoutes(
  deps: Parameters<typeof compareFleetPlacement>[1] & {
    enabled(): boolean;
    owner(request: Request): boolean;
    matches(input: FleetPlacementRequest): boolean;
  },
) {
  const app = new Hono();
  app.post('/placement', validate(placement), async (c) => {
    const request = c.req.raw;
    if (!deps.enabled())
      return c.json(
        { success: false, error: 'Fleet comparison is unavailable.' },
        404,
      );
    if (!deps.owner(request))
      return c.json({ success: false, error: 'Forbidden' }, 403);
    const input: FleetPlacementRequest = getBody(c);
    const current = () =>
      deps.enabled() && deps.owner(request) && deps.matches(input);
    if (!current())
      return c.json({ success: false, error: 'Project details changed.' }, 409);
    const comparison = await compareFleetPlacement(
      input,
      deps,
      current,
      request.signal,
    );
    return guardProjectResponse(
      c.json({ success: true, data: comparison.result }),
      async () => comparison.current(),
    );
  });
  return app;
}
