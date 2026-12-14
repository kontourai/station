import http from 'node:http';
import { SECURITY_AUDIT_GENESIS_HMAC } from '@kontourai/station-contracts/security-audit';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseCoreArgs } from '../commands/core-api.js';
import { runSecurityCommand } from '../commands/security.js';

interface TestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<TestServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP address');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

let activeServer: TestServer | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  if (activeServer) {
    await activeServer.close();
    activeServer = null;
  }
});

const posture = {
  observedAt: '2026-12-08T00:00:00.000Z',
  managedApprovalCeiling: 'auto',
  approvalGuardian: { enabled: true, mode: 'enforce' },
  unattendedGrants: {
    available: true,
    activeCount: 2,
    revokedCount: 1,
  },
  confinement: null,
  auditLog: {
    valid: true,
    eventCount: 3,
    headSeq: 3,
    headHmac: 'a'.repeat(64),
  },
};

describe('station security CLI', () => {
  test.each(['posture', 'verify', 'audit'])(
    '%s distinguishes unsupported hosts, a disabled preview, and operator denial',
    async (action) => {
      let status = 404;
      let body = 'Not Found';
      activeServer = await startMockServer((_req, res) => {
        res.writeHead(status);
        res.end(body);
      });
      const baseUrl = activeServer.baseUrl;
      const run = () => runSecurityCommand(baseUrl, parseCoreArgs([action]));
      await expect(run()).rejects.toThrow(/does not support.*update/i);
      body = JSON.stringify({
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'security-posture',
        error:
          'Enable Security posture and audit in Settings → Advanced → Feature previews.',
      });
      await expect(run()).rejects.toThrow(
        'Enable Security posture and audit in Settings → Advanced → Feature previews.',
      );
      status = 403;
      body = JSON.stringify({ success: false, error: 'Operator required' });
      await expect(run()).rejects.toThrow('Operator required');
    },
  );

  test('missing grant counts are reported as unknown, while observed zero is preserved', async () => {
    activeServer = await startMockServer((_req, res) => {
      res.end(
        JSON.stringify({
          success: true,
          data: {
            ...posture,
            unattendedGrants: { available: true, revokedCount: 0 },
          },
        }),
      );
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runSecurityCommand(activeServer.baseUrl, parseCoreArgs(['posture']));
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('unknown active, 0 revoked'),
    );
  });

  test.each(['', 'a'.repeat(63), 'G'.repeat(64), 'A'.repeat(64)])(
    'verify refuses an invalid head HMAC %j before reporting success',
    async (headHmac) => {
      activeServer = await startMockServer((_req, res) => {
        res.end(
          JSON.stringify({
            success: true,
            data: { ...posture.auditLog, headHmac },
          }),
        );
      });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await expect(
        runSecurityCommand(
          activeServer.baseUrl,
          parseCoreArgs(['verify', '--json']),
        ),
      ).rejects.toThrow('Invalid security verification response');
      expect(log).not.toHaveBeenCalled();
    },
  );

  test.each([
    { confinement: { engines: 'unknown' } },
    { auditLog: { success: true, data: posture.auditLog } },
  ])(
    'rejects malformed nested posture data before printing JSON (%j)',
    async (override) => {
      activeServer = await startMockServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ success: true, data: { ...posture, ...override } }),
        );
      });
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      await expect(
        runSecurityCommand(
          activeServer.baseUrl,
          parseCoreArgs(['posture', '--json']),
        ),
      ).rejects.toThrow(/Invalid security (posture|verification) response/);
      expect(log).not.toHaveBeenCalled();
    },
  );

  test('posture prints live posture JSON and human summary', async () => {
    activeServer = await startMockServer((req, res) => {
      expect(req.url).toBe('/api/security/posture');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          data: posture,
        }),
      );
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runSecurityCommand(activeServer.baseUrl, parseCoreArgs(['posture']));
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Managed approval ceiling: auto'),
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Security audit chain: valid (3 events'),
    );

    logSpy.mockClear();
    await runSecurityCommand(
      activeServer.baseUrl,
      parseCoreArgs(['posture', '--json']),
    );
    const printed = JSON.parse(String(logSpy.mock.calls[0]?.[0]));
    expect(printed.managedApprovalCeiling).toBe('auto');
    expect(printed.auditLog.valid).toBe(true);
  });

  test('verify succeeds on valid chain and throws on tampered chain', async () => {
    let valid = true;
    activeServer = await startMockServer((req, res) => {
      expect(req.url).toBe('/api/security/audit/verify');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          data: valid
            ? {
                valid: true,
                eventCount: 1,
                headSeq: 1,
                headHmac: 'b'.repeat(64),
              }
            : {
                valid: false,
                eventCount: 0,
                headSeq: 0,
                headHmac: SECURITY_AUDIT_GENESIS_HMAC,
                problem: 'hmac-mismatch',
                failedLine: 1,
                detail: 'Line 1 HMAC verification failed.',
              },
        }),
      );
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runSecurityCommand(activeServer.baseUrl, parseCoreArgs(['verify']));
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('Security audit log verified'),
    );

    valid = false;
    await expect(
      runSecurityCommand(
        activeServer.baseUrl,
        parseCoreArgs(['verify', '--json']),
      ),
    ).rejects.toThrow(
      'Security audit chain verification failed (hmac-mismatch)',
    );
  });

  test('audit forwards bounded --limit and prints events', async () => {
    activeServer = await startMockServer((req, res) => {
      expect(req.url).toBe('/api/security/audit/events?limit=15');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          data: [
            {
              seq: 1,
              timestamp: '2026-12-08T00:00:00.000Z',
              category: 'unattended-grant',
              action: 'grant',
              severity: 'warn',
              actor: 'operator',
              subject: 'job:read_file',
              prevHmac: SECURITY_AUDIT_GENESIS_HMAC,
              hmac: 'c'.repeat(64),
            },
          ],
        }),
      );
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await runSecurityCommand(
      activeServer.baseUrl,
      parseCoreArgs(['audit', '--limit=15']),
    );
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining('unattended-grant:grant actor=operator'),
    );
  });

  test('verify rejects malformed non-boolean valid payloads', async () => {
    activeServer = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          success: true,
          data: {
            valid: 'true',
            eventCount: 0,
            headSeq: 0,
            headHmac: '0'.repeat(64),
          },
        }),
      );
    });

    await expect(
      runSecurityCommand(activeServer.baseUrl, parseCoreArgs(['verify'])),
    ).rejects.toThrow('Invalid security verification response');
  });
});
