import { describe, expect, test, vi } from 'vitest';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createTemplateRoutes } from '../templates.js';

const makeTempDir = trackTempDirs();

function createMockStorageAdapter() {
  const templates = new Map<string, any>();
  return {
    listTemplates: vi.fn(() => [...templates.values()]),
    getTemplate: vi.fn((id: string) => templates.get(id) || null),
    saveTemplate: vi.fn((t: any) => templates.set(t.id, t)),
    deleteTemplate: vi.fn((id: string) => templates.delete(id)),
  };
}

describe('Template Routes', () => {
  test('GET / returns empty list', async () => {
    const app = createTemplateRoutes(createMockStorageAdapter() as any);
    const body = await json(await app.request('/'));
    expect(body.success).toBe(true);
    expect(body.data).toEqual([]);
  });

  test('lists only saved templates of the requested type, including agent', async () => {
    const home = makeTempDir('station-templates-');
    const app = createTemplateRoutes(new FileStorageAdapter(home));
    const list = async (suffix = '') => {
      const response = await app.request('/' + suffix);
      expect(response.status).toBe(200);
      return (await json(response)).data;
    };
    const save = async (type: string) => {
      const response = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, name: 'Saved ' + type, config: { type } }),
      });
      expect(response.status).toBe(201);
      return (await json(response)).data;
    };

    const layout = await save('layout');
    expect(await list('?type=agent')).toEqual([]);
    const agent = await save('agent');
    expect(await list('?type=agent')).toEqual([agent]);
    expect(await list('?type=layout')).toEqual([layout]);
    expect(await list('?type=unknown')).toEqual([]);
    expect(await list()).toEqual([layout, agent]);
    const reopened = createTemplateRoutes(new FileStorageAdapter(home));
    const detail = await reopened.request('/' + agent.id);
    expect(detail.status).toBe(200);
    expect((await json(detail)).data).toEqual(agent);
  });

  test('POST / creates a template', async () => {
    const adapter = createMockStorageAdapter();
    const app = createTemplateRoutes(adapter as any);
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Test',
        description: 'A test',
        type: 'agent',
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.name).toBe('Test');
    expect(adapter.saveTemplate).toHaveBeenCalled();
  });

  test('GET /:id returns 404 for missing', async () => {
    const app = createTemplateRoutes(createMockStorageAdapter() as any);
    const res = await app.request('/nonexistent');
    expect(res.status).toBe(404);
  });

  test('DELETE /:id removes template', async () => {
    const adapter = createMockStorageAdapter();
    const app = createTemplateRoutes(adapter as any);
    const res = await app.request('/t1', { method: 'DELETE' });
    const body = await json(res);
    expect(body.success).toBe(true);
    expect(adapter.deleteTemplate).toHaveBeenCalledWith('t1');
  });
});
