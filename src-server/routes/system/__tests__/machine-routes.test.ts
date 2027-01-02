import { cpus, totalmem } from 'node:os';
import { describe, expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { requiredPairingScope } from '../../../security/pairing-route-scopes.js';
import { createSystemRoutes } from '../system.js';

describe('GET /api/system/machine', () => {
  test('the composed system routes report exactly the stable facts of this computer', async () => {
    const app = createSystemRoutes({} as never, {});
    const response = await app.request('/machine');
    expect(response.status).toBe(200);
    // Exact: a load figure, name, address or path added here must fail.
    expect(await readJson(response)).toEqual({
      success: true,
      data: {
        platform: process.platform,
        arch: process.arch,
        totalMemoryBytes: totalmem(),
        logicalCpuCount: cpus().length,
      },
    });
  });

  test('a caller needs the read grant', () => {
    expect(requiredPairingScope('GET', '/api/system/machine')).toBe(
      requiredPairingScope('GET', '/api/system/resource-posture'),
    );
  });
});
