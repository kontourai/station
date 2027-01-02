import type { LayoutTemplate } from '@kontourai/station-contracts/layout';
import { Hono } from 'hono';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { templateOps } from '../../telemetry/metrics.js';
import {
  errorMessage,
  getBody,
  param,
  templateCreateSchema,
  validate,
} from '../schemas/schemas.js';

export function createTemplateRoutes(storageAdapter: IStorageAdapter) {
  const app = new Hono();

  app.get('/', (c) => {
    try {
      templateOps.add(1, { op: 'list' });
      const stored = storageAdapter.listTemplates();
      const typeFilter = c.req.query('type');
      const data =
        typeFilter === undefined
          ? stored
          : stored.filter((template) => template.type === typeFilter);
      return c.json({ success: true, data });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  app.get('/:id', (c) => {
    try {
      const t = storageAdapter.getTemplate(param(c, 'id'));
      if (!t) return c.json({ success: false, error: 'Not found' }, 404);
      return c.json({ success: true, data: t });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 500);
    }
  });

  app.post('/', validate(templateCreateSchema), async (c) => {
    try {
      const body = getBody(c);
      const template: LayoutTemplate = {
        id: crypto.randomUUID(),
        name: body.name,
        description: body.description,
        icon: body.icon,
        type: body.type,
        config: body.config ?? {},
        createdAt: new Date().toISOString(),
      };
      await storageAdapter.saveTemplate(template);
      templateOps.add(1, { op: 'apply' });
      return c.json({ success: true, data: template }, 201);
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 400);
    }
  });

  app.delete('/:id', async (c) => {
    try {
      await storageAdapter.deleteTemplate(param(c, 'id'));
      return c.json({ success: true });
    } catch (e: unknown) {
      return c.json({ success: false, error: errorMessage(e) }, 400);
    }
  });

  return app;
}
