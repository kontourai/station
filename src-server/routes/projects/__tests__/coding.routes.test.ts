import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import {
  bindRuntimeLocalOperator,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';

vi.mock('../../../telemetry/metrics.js', () => ({
  codingOps: { add: vi.fn() },
  fileTreeOps: { add: vi.fn() },
}));

const { createCodingRoutes } = await import('../coding.js');
const { FileTreeService } = await import(
  '../../../services/projects/file-tree-service.js'
);

let project: string;
let nonRepoDir: string;

beforeAll(() => {
  project = mkdtempSync(join(tmpdir(), 'station-coding-project-'));
  // A fresh temp dir under the OS tmp root is not a git work tree.
  nonRepoDir = mkdtempSync(join(tmpdir(), 'station-nonrepo-'));
});

afterAll(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(nonRepoDir, { recursive: true, force: true });
});

/** The routes for Project `p`, whose folder is `root`. */
function appFor(root = project) {
  return createCodingRoutes(new FileTreeService(), {
    memberCaller: async () => undefined,
    resolveProjectFolder: (slug) => (slug === 'p' ? root : undefined),
  });
}

/** Mounted behind the principal the auth boundary stamps for the operator
 * credential, which `/exec` requires of a caller without a grant. */
function asOperator(app: Hono) {
  const mounted = new Hono();
  mounted.use('*', async (c, next) => {
    setRuntimeAuthenticatedRequestPrincipal(c.req.raw, {
      kind: 'credential',
      credential: 'operator',
      authority: 'operator-credential',
      source: 'bearer',
    });
    bindRuntimeLocalOperator(c.req.raw);
    await next();
  });
  mounted.route('/', app);
  return mounted;
}

describe('Coding Routes', () => {
  test('duplicate creates and renames preserve both files and identify the name conflict', async () => {
    const app = asOperator(appFor());
    const path = join(project, 'names');
    mkdirSync(path);
    writeFileSync(join(path, 'draft.txt'), 'draft');
    writeFileSync(join(path, 'taken.txt'), 'keep');
    for (const [op, args] of [
      ['create', { target: 'taken.txt', type: 'file' }],
      ['create', { target: 'taken.txt', type: 'directory' }],
      ['rename', { from: 'draft.txt', to: 'taken.txt' }],
    ] as const) {
      const response = await app.request(`/files/${op}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectSlug: 'p', path, ...args }),
      });
      expect(response.status).toBe(409);
      expect(await json(response)).toMatchObject({
        success: false,
        code: 'file-exists',
      });
      expect(readFileSync(join(path, 'taken.txt'), 'utf8')).toBe('keep');
      expect(readFileSync(join(path, 'draft.txt'), 'utf8')).toBe('draft');
    }
  });

  test('GET /files refuses a request that names no Project', async () => {
    const res = await appFor().request(
      `/files?path=${encodeURIComponent(project)}`,
    );
    expect(res.status).toBe(400);
    expect((await json(res)).code).toBe('project-required');
  });

  test('GET /files returns 409 for a nonexistent path', async () => {
    const res = await appFor().request(
      `/files?projectSlug=p&path=${encodeURIComponent(join(project, 'nope'))}`,
    );
    expect(res.status).toBe(409);
  });

  test('GET /files/search returns 400 without query', async () => {
    const res = await appFor().request('/files/search?projectSlug=p');
    expect(res.status).toBe(400);
  });

  test('GET /files/search preserves the data array and adds scan metadata', async () => {
    const body = await json(
      await appFor().request('/files/search?projectSlug=p&query=&maxResults=2'),
    );
    expect(Array.isArray(body.data)).toBe(true);
    expect(typeof body.scanTruncated).toBe('boolean');
  });

  test('GET /files/search finds a file past the old 5,000-entry scan cap', async () => {
    const root = join(project, 'crowded-search');
    for (let directory = 0; directory < 52; directory += 1) {
      const bulk = join(root, `bulk-${String(directory).padStart(2, '0')}`);
      mkdirSync(bulk, { recursive: true });
      for (let file = 0; file < 100; file += 1)
        writeFileSync(join(bulk, `filler-${file}.txt`), '');
    }
    mkdirSync(join(root, 'zz-late'));
    writeFileSync(join(root, 'zz-late', 'route-target.ts'), '');
    const body = await json(
      await appFor(root).request(
        '/files/search?projectSlug=p&query=route-target&maxResults=201',
      ),
    );
    expect(body).toMatchObject({
      success: true,
      scanTruncated: false,
      data: [
        expect.objectContaining({
          path: join('zz-late', 'route-target.ts'),
          type: 'file',
        }),
      ],
    });
  });

  test('GET /files/content returns 400 without the file param', async () => {
    const res = await appFor().request('/files/content?projectSlug=p');
    expect(res.status).toBe(400);
  });

  test('GET /files/content answers 409 for a nonexistent workspace root', async () => {
    const res = await appFor('/nonexistent').request(
      '/files/content?projectSlug=p&file=file.txt',
    );
    expect(res.status).toBe(409);
  });

  test('POST /exec never returns raw CLI stderr on a command failure', async () => {
    const res = await asOperator(appFor()).request('/exec', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectSlug: 'p',
        command:
          'sh -c "printf \'https://provider.example.test/private?token=secret-value\\n\' >&2; exit 7"',
      }),
    });
    const body = await json(res);

    expect(body).toEqual({
      success: false,
      error: { code: 'command_failed', exitCode: 7 },
    });
    expect(JSON.stringify(body)).not.toContain('provider');
    expect(JSON.stringify(body)).not.toContain('secret-value');
  });

  describe('git routes on a non-repo directory', () => {
    test('GET /git/log returns 200 with an empty list on a non-repo', async () => {
      const res = await appFor(nonRepoDir).request(
        `/git/log?projectSlug=p&path=${encodeURIComponent(nonRepoDir)}`,
      );
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.success).toBe(true);
      expect(body.data).toEqual([]);
    });
  });
});
