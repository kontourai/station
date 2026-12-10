import { expect, test, vi } from 'vitest';
import { FileTreeService } from '../../../services/projects/file-tree-service.js';
import { createCodingRoutes } from '../coding.js';

test.each([
  ['absent', undefined],
  [
    'unavailable',
    async () => {
      throw new Error('membership resolver unavailable');
    },
  ],
  ['without a caller', async () => ({ kind: 'none' as const })],
] as const)(
  'refuses before resolving the Project when membership is %s',
  async (_description, memberCaller) => {
    const resolveProjectFolder = vi.fn();
    const app = createCodingRoutes(new FileTreeService(), {
      resolveProjectFolder,
      ...(memberCaller ? { memberCaller } : {}),
    });

    const response = await app.request('/git/status?projectSlug=example');

    expect(response.status).toBe(404);
    expect(await response.text()).toBe(
      '{"success":false,"error":"Project not found"}',
    );
    expect(resolveProjectFolder).not.toHaveBeenCalled();
  },
);
