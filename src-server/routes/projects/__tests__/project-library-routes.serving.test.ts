import { expect, test } from 'vitest';
import { libraryStation } from './helpers/project-library-fixture.js';

const bytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

test.each([
  ['page.html', '<h1>Test</h1>', 'application/octet-stream', 'attachment'],
  ['drawing.svg', '<svg></svg>', 'application/octet-stream', 'attachment'],
  ['fake.png', 'not a png', 'application/octet-stream', 'attachment'],
  ['valid.png', bytes, 'image/png', 'inline'],
] as const)(
  'serves %s with the safe content policy',
  async (name, body, mediaType, disposition) => {
    const { app } = libraryStation();
    const base = '/api/projects/research/library/uploads';
    expect(
      (await app.request(`${base}?path=${name}`, { method: 'PUT', body }))
        .status,
    ).toBe(201);
    const read = await app.request(`${base}/content?path=${name}`);
    expect(read.status).toBe(200);
    expect(read.headers.get('content-type')).toBe(mediaType);
    expect(read.headers.get('content-disposition')).toMatch(
      new RegExp(`^${disposition}`),
    );
    expect(read.headers.get('x-content-type-options')).toBe('nosniff');
  },
);
