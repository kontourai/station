/**
 * `GET /api/projects/:slug/open-factory` (#6582) through the real Feature
 * Preview registry, the real reader and the published Flow Agents inspector,
 * over a copy of the repository's own Factory.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createProjectOpenFactoryReader } from '../../../services/projects/project-open-factory.js';
import { createLogger } from '../../../utils/logger.js';
import {
  createProjectOpenFactoryRoutes,
  type ProjectOpenFactoryAdmission,
  type ProjectOpenFactoryRouteDeps,
} from '../project-open-factory-routes.js';

const temp = trackTempDirs();
const HERE = dirname(fileURLToPath(import.meta.url));
const FACTORY = join(HERE, '../../../../factory.yaml');
const FOREMAN = join(HERE, '../../../../workers/foreman/worker.md');
const PREVIEW_ID = 'open-factory-inspection';

function factoryCheckout(): string {
  const root = join(temp('station-open-factory-route-'), 'checkout');
  mkdirSync(join(root, 'workers/foreman'), { recursive: true });
  writeFileSync(join(root, 'factory.yaml'), readFileSync(FACTORY));
  writeFileSync(join(root, 'workers/foreman/worker.md'), readFileSync(FOREMAN));
  return root;
}

async function routes(options: {
  enabled: boolean;
  root?: string;
  /** Who the caller is: the Project operator (default), or nobody admitted. */
  admission?: 'operator' | 'denied';
  current?: () => boolean;
  read?: ProjectOpenFactoryRouteDeps['read'];
}) {
  const home = temp('station-open-factory-home-');
  const previews = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'preview-test', level: 'error' }),
  );
  const preview = previews.bind({
    id: PREVIEW_ID,
    label: 'Open Factory inspection',
    description: 'test',
  });
  if (options.enabled) await previews.setEnabled(PREVIEW_ID, true);
  const reader = createProjectOpenFactoryReader();
  const authorize = vi.fn(async (_request: Request, slug: string) =>
    slug === 'atlas' && options.admission !== 'denied'
      ? ({
          projectId: 'id-1',
          isCurrent: options.current ?? (() => true),
        } satisfies ProjectOpenFactoryAdmission)
      : undefined,
  );
  const resolveCheckoutRoot = vi.fn(async () => options.root);
  const read = vi.fn(
    options.read ??
      ((projectId: string, root: string | undefined) =>
        reader.read(projectId, root)),
  );
  const app = createProjectOpenFactoryRoutes({
    preview,
    authorize,
    resolveCheckoutRoot,
    read,
  });
  return { app, previews, authorize, resolveCheckoutRoot, read };
}

describe('GET /api/projects/:slug/open-factory', () => {
  test('answers the repository Factory for the Project operator while the preview is on', async () => {
    const { app } = await routes({ enabled: true, root: factoryCheckout() });
    const res = await app.request('/atlas/open-factory');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      version: 'station.project-open-factory/v1',
      projectId: 'id-1',
      state: 'inspected',
      status: 'complete',
      executionApproval: 'not-granted',
      inventory: {
        factory: { name: 'Station change review' },
        workers: [{ name: 'foreman' }],
      },
    });
  });

  test('while the preview is off it refuses with the discriminant and looks nothing up', async () => {
    const { app, authorize, resolveCheckoutRoot, read } = await routes({
      enabled: false,
      root: factoryCheckout(),
    });
    for (const slug of ['atlas', 'hidden-project']) {
      const res = await app.request(`/${slug}/open-factory`);
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({
        success: false,
        error:
          'Enable Open Factory inspection in Settings → Advanced → Feature previews.',
        code: 'feature_preview_disabled',
        previewId: PREVIEW_ID,
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      });
    }
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveCheckoutRoot).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  test('a choice changed after composition applies to the next request', async () => {
    const { app, previews } = await routes({
      enabled: false,
      root: factoryCheckout(),
    });
    expect((await app.request('/atlas/open-factory')).status).toBe(404);
    await previews.setEnabled(PREVIEW_ID, true);
    expect((await app.request('/atlas/open-factory')).status).toBe(200);
    await previews.setEnabled(PREVIEW_ID, false);
    const off = await app.request('/atlas/open-factory');
    expect(off.status).toBe(404);
    expect((await json(off)).code).toBe('feature_preview_disabled');
  });

  test('a caller who is not the Project operator, and an unknown Project, are both not found and read nothing', async () => {
    const denied = await routes({
      enabled: true,
      admission: 'denied',
      root: factoryCheckout(),
    });
    const refused = await denied.app.request('/atlas/open-factory');
    expect(refused.status).toBe(404);
    expect(await json(refused)).toEqual({
      success: false,
      error: 'Project not found',
    });
    expect(denied.resolveCheckoutRoot).not.toHaveBeenCalled();
    expect(denied.read).not.toHaveBeenCalled();

    const operator = await routes({ enabled: true, root: factoryCheckout() });
    const unknown = await operator.app.request('/missing/open-factory');
    expect(unknown.status).toBe(404);
    expect(await json(unknown)).toEqual({
      success: false,
      error: 'Project not found',
    });
    expect(operator.read).not.toHaveBeenCalled();
  });

  test('turning the preview off during a read withholds the result', async () => {
    const checkout = factoryCheckout();
    const { app, previews, read } = await routes({
      enabled: true,
      root: checkout,
    });
    read.mockImplementationOnce(async (projectId, root) => {
      const view = await createProjectOpenFactoryReader().read(projectId, root);
      await previews.setEnabled(PREVIEW_ID, false);
      return view;
    });
    const res = await app.request('/atlas/open-factory');
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('Station change review');
  });

  test('access lost while the Factory is read withholds the answer', async () => {
    let current = true;
    const { app } = await routes({
      enabled: true,
      root: factoryCheckout(),
      current: () => current,
      read: async (projectId, root) => {
        const view = await createProjectOpenFactoryReader().read(
          projectId,
          root,
        );
        current = false;
        return view;
      },
    });
    const res = await app.request('/atlas/open-factory');
    expect(res.status).toBe(404);
    const text = await res.text();
    expect(text).toContain('Project not found');
    expect(text).not.toContain('Station change review');
  });

  test('a Project without a checkout or without factory.yaml says so', async () => {
    const none = await routes({ enabled: true, root: undefined });
    expect(
      (await json(await none.app.request('/atlas/open-factory'))).data,
    ).toMatchObject({
      state: 'absent',
      reason: 'no-checkout',
    });
    const empty = await routes({
      enabled: true,
      root: temp('station-open-factory-empty-'),
    });
    expect(
      (await json(await empty.app.request('/atlas/open-factory'))).data,
    ).toMatchObject({
      state: 'absent',
      reason: 'no-factory',
    });
  });

  test('a malformed declaration is a successful answer carrying its diagnostics', async () => {
    const root = factoryCheckout();
    writeFileSync(
      join(root, 'factory.yaml'),
      'schemaVersion: "0.2.0"\nname: Broken\nblueprint:\n  worker: nobody\n  start:\n    to: missing\n  stages: {}\n',
    );
    const { app } = await routes({ enabled: true, root });
    const res = await app.request('/atlas/open-factory');
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data.status).toBe('invalid');
    expect(data.diagnostics.length).toBeGreaterThan(0);
    for (const diagnostic of data.diagnostics)
      expect(diagnostic).toMatchObject({
        severity: expect.stringMatching(/^(error|warning)$/),
        code: expect.any(String),
        message: expect.any(String),
        hint: expect.any(String),
      });
  });

  test('a reader failure answers 503 without its internal detail', async () => {
    const { app } = await routes({
      enabled: true,
      root: factoryCheckout(),
      read: async () => {
        throw new Error('EACCES: /Users/someone/private/checkout');
      },
    });
    const res = await app.request('/atlas/open-factory');
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain('/Users/someone');
    expect(JSON.parse(text)).toMatchObject({ success: false });
  });
});
