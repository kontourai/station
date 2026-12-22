import { chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { createReviewedTariffRoutes } from '../../routes/operations/reviewed-tariff-routes.js';
import { ReviewedTariffConfigurationService } from '../reviewed-tariff-config.js';
import { binding, catalog, route } from './reviewed-tariff-fixture.js';

const makeDirectory = trackTempDirs();

test('operator review route updates the same private pricing owner used by ingestion, with exact source metadata and no provider calls', async () => {
  const root = makeDirectory('tariff-route-');
  chmodSync(root, 0o700);
  const writer = new ReviewedTariffConfigurationService(root);
  const ingestion = new ReviewedTariffConfigurationService(root);
  let current = true;
  const app = createReviewedTariffRoutes({
    service: () => writer,
    enabled: () => true,
    authorize: async () => ({
      actorId: 'person:verified',
      assertCurrent() {
        if (!current) throw new Error('revoked');
      },
    }),
  });
  const captureInput = {
    provider: 'acp',
    model: 'model',
    route,
    observedAt: '2026-08-10T00:00:00.000Z',
  };
  expect(await ingestion.capture(captureInput)).toBeUndefined();
  const response = await app.request('http://station.test/reviewed-tariffs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 0,
      operationId: '0199a001-0000-7000-8000-000000000001',
      catalog,
      bindings: [binding],
    }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toHaveProperty(
    'data.reviewedBy',
    'person:verified',
  );
  const first = await ingestion.capture(captureInput);
  expect(first).toMatchObject({
    inputPerMillion: 2,
    publishedTariff: { routeId: 'provider-direct' },
  });
  const read = vi.spyOn(ingestion, 'read');
  expect(await ingestion.capture(captureInput)).toEqual(first);
  expect(read).not.toHaveBeenCalled();
  current = false;
  expect(
    (await app.request('http://station.test/reviewed-tariffs')).status,
  ).toBe(403);
});

function reviewRequest(operation: string) {
  return {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      expectedRevision: 0,
      operationId: `0199a001-0000-7000-8000-00000000000${operation}`,
      catalog,
      bindings: [binding],
    }),
  };
}

test('with the preview off, reads and reviews answer 404 and nothing is written', async () => {
  const root = makeDirectory('tariff-route-off-');
  chmodSync(root, 0o700);
  const service = new ReviewedTariffConfigurationService(root);
  const authorize = vi.fn(async () => ({
    actorId: 'person:verified',
    assertCurrent() {},
  }));
  const app = createReviewedTariffRoutes({
    service: () => service,
    enabled: () => false,
    authorize,
  });
  for (const init of [undefined, reviewRequest('2')]) {
    const response = await app.request(
      'http://station.test/reviewed-tariffs',
      init,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'reviewed-usage-tariffs',
    });
  }
  expect(authorize).not.toHaveBeenCalled();
  expect(service.read()).toEqual({ state: 'not-configured' });
});

test('turning the preview off refuses a review already waiting on the file lock, and turning it on again finds nothing written', async () => {
  const root = makeDirectory('tariff-route-queued-');
  chmodSync(root, 0o700);
  const service = new ReviewedTariffConfigurationService(root);
  let enabled = true;
  const app = createReviewedTariffRoutes({
    service: () => service,
    enabled: () => enabled,
    authorize: async () => ({
      actorId: 'person:verified',
      assertCurrent() {},
    }),
  });
  const file = join(root, 'reviewed-usage-tariffs.json');
  const review = vi.spyOn(service, 'review');
  const read = vi.spyOn(service, 'read');
  const release = await acquireFileMutationLockAsync(`${file}.mutation`);
  const queued = app.request(
    'http://station.test/reviewed-tariffs',
    reviewRequest('3'),
  );
  // Admitted and validated, the review now waits on the held lock.
  await vi.waitFor(() => expect(review).toHaveBeenCalledOnce());
  expect(read).not.toHaveBeenCalled();
  enabled = false;
  await release();
  const response = await queued;
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({
    code: 'feature_preview_disabled',
  });
  expect(existsSync(file)).toBe(false);
  enabled = true;
  const after = await app.request('http://station.test/reviewed-tariffs');
  expect(await after.json()).toMatchObject({
    data: { state: 'not-configured' },
  });
});
