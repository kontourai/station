import { expect, vi } from 'vitest';
import { readJson } from './read-json.js';

/**
 * A list of engines or providers once none is still being asked. The first
 * read answers at once and only begins asking them.
 */
export function settledRows(
  app: { request(path: string): Response | Promise<Response> },
  path: string,
): Promise<any> {
  return vi.waitFor(
    async () => {
      const body = await readJson(await app.request(path));
      expect(
        body.data.filter(
          (row: { readiness?: string }) => row.readiness === 'checking',
        ),
      ).toEqual([]);
      return body;
    },
    { timeout: 3_000 },
  );
}
