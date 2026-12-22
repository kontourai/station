import { readFileSync, writeFileSync } from 'node:fs';
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  SecurityAuditLog,
  securityAuditLogPath,
} from '../../../security/security-audit-log.js';
import { UnattendedGrantStore } from '../../../services/agents/unattended-grant-store.js';
import { createSecurityPostureRoutes } from '../security-posture.js';

const makeTempDir = trackTempDirs();

async function createApp(
  home: string,
  options?: {
    asOperator?: boolean;
    currentPrincipal?: boolean;
  },
) {
  const auditLog = new SecurityAuditLog(home);
  const unattendedGrantStore = new UnattendedGrantStore(
    home,
    undefined,
    auditLog,
  );
  const routes = createSecurityPostureRoutes({
    auditLog,
    unattendedGrantStore,
    getApprovalGuardianState: () => ({ enabled: true, mode: 'enforce' }),
    isRequestPrincipalCurrent: () => options?.currentPrincipal !== false,
  });
  const app = new Hono();
  if (options?.asOperator !== false) {
    app.route('/api/security', withOperatorPrincipal(routes));
  } else {
    app.use('*', async (c, next) => {
      setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
        kind: 'internal',
        credential: 'station-internal',
        authority: 'operator-credential',
        source: 'bearer',
      });
      await next();
    });
    app.route('/api/security', routes);
  }
  return { app, auditLog, unattendedGrantStore };
}

describe('security posture and audit routes', () => {
  test('refuses non-operator (internal/agent) and stale-principal callers with 403', async () => {
    const home = makeTempDir('station-sec-route-auth-');
    const nonOp = await createApp(home, { asOperator: false });
    const res1 = await nonOp.app.request('/api/security/posture');
    expect(res1.status).toBe(403);
    expect(res1.headers.get('cache-control')).toBe('no-store');

    const stale = await createApp(home, { currentPrincipal: false });
    const res2 = await stale.app.request('/api/security/audit/verify');
    expect(res2.status).toBe(403);
  });

  test('returns live posture, audit events, and tamper verification', async () => {
    const home = makeTempDir('station-sec-route-live-');
    const { app, unattendedGrantStore } = await createApp(home);

    await unattendedGrantStore.grantTool(
      '{"kind":"scheduled-job","jobId":"nightly"}',
      'read_file',
      'operator',
    );

    const postureRes = await app.request('/api/security/posture');
    expect(postureRes.status).toBe(200);
    const posture = (await postureRes.json()) as {
      success: boolean;
      data: {
        approvalGuardian: { enabled: boolean; mode: string };
        unattendedGrants: { available: boolean; activeCount: number };
        auditLog: { valid: boolean; eventCount: number };
      };
    };
    expect(posture.success).toBe(true);
    expect(posture.data.approvalGuardian).toEqual({
      enabled: true,
      mode: 'enforce',
    });
    expect(posture.data.unattendedGrants).toMatchObject({
      available: true,
      activeCount: 1,
    });
    expect(posture.data.auditLog.valid).toBe(true);
    expect(posture.data.auditLog.eventCount).toBe(2);

    const eventsRes = await app.request('/api/security/audit/events?limit=10');
    expect(eventsRes.status).toBe(200);
    const eventsBody = (await eventsRes.json()) as {
      success: boolean;
      data: Array<{ category: string; action: string }>;
    };
    expect(eventsBody.data).toHaveLength(2);
    expect(eventsBody.data[0]).toMatchObject({
      category: 'unattended-grant',
      action: 'grant-intent',
    });
    expect(eventsBody.data[1]).toMatchObject({
      category: 'unattended-grant',
      action: 'grant-committed',
    });

    // Tamper with log and confirm /audit/verify detects it and /audit/events refuses to serve unverified records.
    const logPath = securityAuditLogPath(home);
    const raw = readFileSync(logPath, 'utf8');
    writeFileSync(logPath, raw.replace('read_file', 'write_file'), 'utf8');

    const verifyRes = await app.request('/api/security/audit/verify');
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as {
      data: { valid: boolean; problem: string };
    };
    expect(verifyBody.data.valid).toBe(false);
    expect(verifyBody.data.problem).toBe('hmac-mismatch');

    const tamperedEventsRes = await app.request('/api/security/audit/events');
    expect(tamperedEventsRes.status).toBe(503);
  });
});
