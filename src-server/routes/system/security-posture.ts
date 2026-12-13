/**
 * Operator-only live Security Posture and tamper-evident Security Audit routes.
 *
 * Every fact reported on `GET /api/security/posture` is observed from live
 * runtime owners — never fabricated when an input is absent or unreadable.
 */

import type { ConfinementPreflight } from '@kontourai/station-contracts/execution-confinement';
import {
  clampSecurityAuditLimit,
  type SecurityPostureApprovalGuardian,
  type SecurityPostureSummary,
  type SecurityPostureUnattendedGrants,
} from '@kontourai/station-contracts/security-audit';
import { Hono } from 'hono';
import {
  COMMAND_NOT_GRANTED_CODE,
  isOperatorInPersonNotAgent,
} from '../../security/coding-authority.js';
import { managedApprovalCeilingInForce } from '../../security/managed-approval-ceiling.js';
import type { SecurityAuditLog } from '../../security/security-audit-log.js';
import type { UnattendedGrantStore } from '../../services/agents/unattended-grant-store.js';
import {
  FeaturePreviewDisabledError,
  requireFeaturePreview,
} from '../../services/feature-previews/feature-preview-refusal.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import { errorMessage } from '../../utils/error-message.js';

class SecurityRouteRefused extends Error {}

const operatorRefusal = {
  success: false as const,
  code: COMMAND_NOT_GRANTED_CODE,
  error: 'Security posture and audit routes require the operator.',
};

export interface SecurityPostureRouteDeps {
  preview: FeaturePreviewSelector;
  auditLog: SecurityAuditLog;
  unattendedGrantStore?: UnattendedGrantStore;
  confinementPreflight?: () => Promise<ConfinementPreflight>;
  getApprovalGuardianState: () =>
    | SecurityPostureApprovalGuardian
    | Promise<SecurityPostureApprovalGuardian>;
  isRequestPrincipalCurrent: (request: Request) => boolean;
  now?: () => Date;
}

function observeUnattendedGrants(
  store: UnattendedGrantStore | undefined,
): SecurityPostureUnattendedGrants {
  if (!store) {
    return {
      available: false,
      error: 'Unattended grant store is not mounted on this runtime.',
    };
  }
  try {
    const grants = store.listGrants();
    let activeCount = 0;
    let revokedCount = 0;
    for (const grant of grants) {
      if (grant.revokedAt === undefined) activeCount += 1;
      else revokedCount += 1;
    }
    return { available: true, activeCount, revokedCount };
  } catch (error) {
    return {
      available: false,
      error: errorMessage(error),
    };
  }
}

export function createSecurityPostureRoutes(deps: SecurityPostureRouteDeps) {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());

  const assertCurrentOperator = (request: Request): void => {
    if (
      !isOperatorInPersonNotAgent(request) ||
      !deps.isRequestPrincipalCurrent(request)
    ) {
      throw new SecurityRouteRefused();
    }
    requireFeaturePreview(
      deps.preview,
      'security-posture',
      'Security posture and audit',
    );
  };

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    assertCurrentOperator(c.req.raw);
    await next();
  });

  app.onError((error, c) => {
    if (error instanceof FeaturePreviewDisabledError) {
      return c.json(error.refusal, 404);
    }
    if (error instanceof SecurityRouteRefused) {
      return c.json(operatorRefusal, 403);
    }
    throw error;
  });

  app.get('/posture', async (c) => {
    let confinement: ConfinementPreflight | null = null;
    if (deps.confinementPreflight) {
      try {
        confinement = await deps.confinementPreflight();
      } catch {
        confinement = null;
      }
    }
    const approvalGuardian = await deps.getApprovalGuardianState();
    // Recheck operator authority after awaited lookups so a revoked session or
    // credential cannot receive posture details.
    assertCurrentOperator(c.req.raw);
    const summary: SecurityPostureSummary = {
      observedAt: now().toISOString(),
      managedApprovalCeiling: managedApprovalCeilingInForce() ?? null,
      approvalGuardian,
      unattendedGrants: observeUnattendedGrants(deps.unattendedGrantStore),
      confinement,
      auditLog: deps.auditLog.verifyChain(),
    };
    return c.json({ success: true, data: summary });
  });

  app.get('/audit/verify', (c) => {
    const verification = deps.auditLog.verifyChain();
    return c.json({ success: true, data: verification });
  });

  app.get('/audit/events', (c) => {
    const limit = clampSecurityAuditLimit(c.req.query('limit'));
    try {
      const events = deps.auditLog.readRecentEvents(limit);
      return c.json({ success: true, data: events });
    } catch (error) {
      return c.json(
        {
          success: false,
          error: `Security audit log is unreadable: ${errorMessage(error)}`,
        },
        503,
      );
    }
  });

  return app;
}
