// @vitest-environment node
import { describe, expect, test } from 'vitest';
import {
  isLeafScopeDeclared,
  requiredPairingScope,
} from '../../../security/pairing-route-scopes.js';
import { invitationRoutes } from '../../../services/identity/account-sharing-origins.js';
import { createSystemStatusRoutes } from '../system-status-routes.js';

describe('GET /api/system/routes', () => {
  test('answers the Station routes when the deployment serves them', async () => {
    const routes = createSystemStatusRoutes({
      resolveStationRoutes: async () => ({
        environmentId: 'env-home',
        routes: [{ kind: 'lan', url: 'http://192.168.50.16:3774' }],
      }),
    } as never);
    const response = await routes.request('/routes');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      environmentId: 'env-home',
      routes: [{ kind: 'lan', url: 'http://192.168.50.16:3774' }],
    });
  });

  test('answers 404 where the deployment does not serve them', async () => {
    const routes = createSystemStatusRoutes({} as never);
    expect((await routes.request('/routes')).status).toBe(404);
  });

  test('is a declared read-tier leaf, like the identity read', () => {
    expect(isLeafScopeDeclared('GET', '/api/system/routes')).toBe(true);
    expect(requiredPairingScope('GET', '/api/system/routes')).toBeTruthy();
    expect(requiredPairingScope('GET', '/api/system/routes')).toBe(
      requiredPairingScope('GET', '/api/system/identity'),
    );
  });
});

test('only the invitation projection includes password routes accepted by both origin policies', async () => {
  const publicOrigin = 'https://station.example';
  let enabled = false;
  const alternate = 'https://lan.example';
  const allowedBrowserOrigins = [
    publicOrigin,
    alternate,
    alternate,
    'https://localhost',
    'https://127.0.0.2',
    'https://[::]',
    'https://admin.example',
    'http://192.168.0.5',
    'https://api.example:5443',
    'https://not-admitted.example',
  ];
  const app = createSystemStatusRoutes({
    resolveStationRoutes: async () => ({
      environmentId: 'station-one',
      routes: [],
    }),
    invitationRoutes: () =>
      invitationRoutes(
        { publicOrigin, allowedBrowserOrigins },
        { admits: async (origin) => origin !== 'https://not-admitted.example' },
        5443,
        () => enabled,
        'https://admin.example',
      ),
  } as never);
  expect(await (await app.request('/routes')).json()).not.toHaveProperty(
    'invitation',
  );
  expect(
    await (await app.request('/routes?purpose=invitation')).json(),
  ).not.toHaveProperty('invitation');
  enabled = true;
  const response = await app.request('/routes?purpose=invitation');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({
    environmentId: 'station-one',
    routes: [],
    invitation: { defaultOrigin: publicOrigin, passwordOrigins: [alternate] },
  });
});
