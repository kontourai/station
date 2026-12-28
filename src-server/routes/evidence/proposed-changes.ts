import { isProposedChangeStatus } from '@kontourai/station-contracts/proposed-change';
import type { Context } from 'hono';
import { Hono } from 'hono';
import {
  ProposedChangeConflictError,
  ProposedChangeNotFoundError,
  ProposedChangeService,
  ProposedChangeTransitionError,
  ProposedChangeValidationError,
} from '../../services/projects/proposed-change-service.js';
import {
  errorMessage,
  getBody,
  param,
  proposedChangeBulkDecisionSchema,
  proposedChangeCreateSchema,
  proposedChangeDecisionSchema,
  validate,
} from '../schemas/schemas.js';

/**
 * Who may see and decide a proposed change: it belongs to the chat it names.
 * Reading follows that chat's read rule; creating, approving and rejecting
 * follow its change rule. The runtime answers both (a change naming no chat
 * Station knows is the Station owner's alone).
 */
export interface ProposedChangeAccess {
  canRead(c: Context, sessionId: string): boolean;
  canChange(c: Context, sessionId: string): boolean;
  /** Rejecting ends the proposal and changes nothing. Absent: as above. */
  canReject?(c: Context, sessionId: string): boolean;
}

const NOT_FOUND = { success: false, error: 'Proposed change not found' };

export function createProposedChangeRoutes(
  service: ProposedChangeService,
  access: ProposedChangeAccess,
) {
  const app = new Hono();
  const mayChange = (c: Context, id: string) => {
    const change = service.get(id);
    return change !== null && access.canChange(c, change.sessionId);
  };

  const mayReject = (c: Context, id: string) => {
    const change = service.get(id);
    return (
      change !== null &&
      (access.canReject
        ? access.canReject(c, change.sessionId)
        : access.canChange(c, change.sessionId))
    );
  };

  app.get('/', (c) => {
    const rawStatuses = c.req.queries('status') ?? [];
    const status = rawStatuses.filter(isProposedChangeStatus);
    const data = service
      .list({
        status: status.length ? status : undefined,
        sessionId: c.req.query('sessionId') ?? undefined,
        projectId: c.req.query('projectId') ?? undefined,
      })
      .filter((change) => access.canRead(c, change.sessionId));
    return c.json({ success: true, data });
  });

  app.post('/', validate(proposedChangeCreateSchema), async (c) => {
    const input = getBody(c);
    if (!access.canChange(c, input.sessionId))
      return c.json({ success: false, error: 'Session not found' }, 404);
    try {
      const change = await service.create(input);
      return c.json({ success: true, data: change }, 201);
    } catch (error) {
      return mapProposedChangeError(c, error);
    }
  });

  app.post(
    '/bulk/reject',
    validate(proposedChangeBulkDecisionSchema),
    async (c) => {
      const input = getBody(c);
      if (!input.ids.every((id: string) => mayReject(c, id)))
        return c.json(NOT_FOUND, 404);
      try {
        const changes = await service.bulkReject(input);
        return c.json({ success: true, data: changes });
      } catch (error) {
        return mapProposedChangeError(c, error);
      }
    },
  );

  app.get('/:id', (c) => {
    const change = service.get(param(c, 'id'));
    if (!change || !access.canRead(c, change.sessionId)) {
      return c.json(NOT_FOUND, 404);
    }
    return c.json({ success: true, data: change });
  });

  app.post(
    '/:id/approve',
    validate(proposedChangeDecisionSchema),
    async (c) => {
      if (!mayChange(c, param(c, 'id'))) return c.json(NOT_FOUND, 404);
      try {
        const change = await service.approve(param(c, 'id'), getBody(c));
        return c.json({ success: true, data: change });
      } catch (error) {
        return mapProposedChangeError(c, error);
      }
    },
  );

  app.post('/:id/reject', validate(proposedChangeDecisionSchema), async (c) => {
    if (!mayReject(c, param(c, 'id'))) return c.json(NOT_FOUND, 404);
    try {
      const change = await service.reject(param(c, 'id'), getBody(c));
      return c.json({ success: true, data: change });
    } catch (error) {
      return mapProposedChangeError(c, error);
    }
  });

  return app;
}

function mapProposedChangeError(c: Context, error: unknown) {
  if (error instanceof ProposedChangeConflictError) {
    return c.json({ success: false, error: 'Proposed change conflict' }, 409);
  }
  if (error instanceof ProposedChangeNotFoundError) {
    return c.json({ success: false, error: 'Proposed change not found' }, 404);
  }
  if (error instanceof ProposedChangeTransitionError) {
    return c.json(
      { success: false, error: 'Proposed change cannot be transitioned' },
      409,
    );
  }
  if (error instanceof ProposedChangeValidationError) {
    return c.json({ success: false, error: 'Invalid proposed change' }, 400);
  }
  return c.json({ success: false, error: errorMessage(error) }, 500);
}
