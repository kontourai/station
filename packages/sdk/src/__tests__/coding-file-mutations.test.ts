import { afterEach, expect, test, vi } from 'vitest';
import { StationHttpError } from '../client/http';
import {
  createCodingFile,
  deleteCodingFile,
  renameCodingFile,
} from '../query-domains/chatRuntimeCoding';

afterEach(() => vi.unstubAllGlobals());

test('file writes preserve name conflicts and accept a delete without data', async () => {
  const location = { projectSlug: 'example', workingDir: '/repo' };
  const apiBase = 'https://station.test';
  const conflict = () =>
    Response.json(
      { success: false, code: 'file-exists', error: 'Name taken' },
      { status: 409 },
    );
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(conflict())
      .mockResolvedValueOnce(conflict())
      .mockResolvedValueOnce(Response.json({ success: true })),
  );
  const refusal = expect.objectContaining({
    status: 409,
    code: 'file-exists',
  });
  const create = createCodingFile(location, 'taken', 'file', apiBase);
  await expect(create).rejects.toBeInstanceOf(StationHttpError);
  await expect(create).rejects.toEqual(refusal);
  await expect(
    renameCodingFile(location, 'draft', 'taken', apiBase),
  ).rejects.toEqual(refusal);
  await expect(
    deleteCodingFile(location, 'draft', apiBase),
  ).resolves.toBeUndefined();
});
