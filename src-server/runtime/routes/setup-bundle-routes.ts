import type { SchedulerAutomationCreator } from '@kontourai/station-contracts/scheduler';
import {
  InvalidSetupBundleError,
  parseSetupBundleImportRequest,
  SETUP_BUNDLE_MAX_BYTES,
} from '@kontourai/station-contracts/setup-bundle';
import { sanitizeFreeText } from '@kontourai/station-shared/redaction';
import { type Context, Hono } from 'hono';
import { readBoundedRequestBody } from '../../security/bounded-request-body.js';
import { FeaturePreviewDisabledError } from '../../services/feature-previews/feature-preview-refusal.js';
import type { SetupBundleService } from '../../services/setup-bundle/setup-bundle-service.js';
import type { Logger } from '../../utils/logger.js';

export function createSetupBundleRoutes(options: {
  service: SetupBundleService;
  operator(request: Request): Promise<{ assertCurrent(): Promise<void> }>;
  jobOwner(context: Context): SchedulerAutomationCreator | undefined;
  logger: Logger;
}) {
  const app = new Hono();
  const run = async (c: Context, action: 'export' | 'preview' | 'import') => {
    c.header('Cache-Control', 'no-store');
    let assertCurrent: () => Promise<void>;
    let creator: SchedulerAutomationCreator | undefined;
    try {
      const operator = await options.operator(c.req.raw);
      assertCurrent = async () => {
        c.req.raw.signal.throwIfAborted();
        await operator.assertCurrent();
      };
      creator = options.jobOwner(c);
    } catch {
      return c.json(
        { success: false, error: 'Station operator access required.' },
        403,
      );
    }
    if (!creator)
      return c.json(
        { success: false, error: 'Station operator access required.' },
        403,
      );
    const service = options.service;
    try {
      service.assertEnabled();
      const body = await readBoundedRequestBody(
        c.req.raw,
        SETUP_BUNDLE_MAX_BYTES,
      );
      if (body.status === 'too-large')
        return c.json(
          {
            success: false,
            error: 'Setup Bundle request exceeds the byte limit.',
          },
          413,
        );
      if (body.status !== 'ok')
        throw new InvalidSetupBundleError('Expected a JSON request body.');
      let input: unknown;
      try {
        input = JSON.parse(body.body);
      } catch {
        throw new InvalidSetupBundleError('Expected a JSON request body.');
      }
      await assertCurrent();
      if (action === 'export') {
        const data = await service.exportBundle(input, creator);
        await assertCurrent();
        service.assertEnabled();
        return c.json({ success: true, data });
      }
      const { bundle, conflictPolicy, expectedPlanDigest, takeBack } =
        parseSetupBundleImportRequest(input);
      const importOptions = {
        creator,
        conflictPolicy,
        expectedPlanDigest,
        takeBack,
        assertCurrent,
      };
      const data =
        action === 'preview'
          ? await service.previewImport(bundle, importOptions)
          : await service.applyImport(bundle, importOptions);
      await assertCurrent();
      service.assertEnabled();
      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof FeaturePreviewDisabledError)
        return c.json(error.refusal, 404);
      if (error instanceof InvalidSetupBundleError) {
        const message = sanitizeFreeText(error.message);
        return c.json({ success: false, error: message }, 400);
      }
      try {
        await assertCurrent();
      } catch {
        return c.json(
          { success: false, error: 'Station operator access required.' },
          403,
        );
      }
      options.logger.warn('Setup Bundle request failed', { action, error });
      return c.json(
        { success: false, error: 'Setup Bundle operation is unavailable.' },
        503,
      );
    }
  };
  app.post('/export', (c) => run(c, 'export'));
  app.post('/preview', (c) => run(c, 'preview'));
  app.post('/import', (c) => run(c, 'import'));
  return app;
}
