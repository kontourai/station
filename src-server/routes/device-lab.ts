import type { DeviceLabCommand } from '@kontourai/station-contracts/mobile-device';
import { Hono } from 'hono';
import { z } from 'zod';
import { readBoundedRequestBody } from '../security/bounded-request-body.js';
import { isValidBrowserProjectId } from '../services/browser/browser-session-registry.js';
import { type DeviceLab, LabError } from '../services/devices/device-lab.js';
import type { DeviceToolchainRoutesDeps } from './device-toolchain.js';
import { isNonPersonCaller } from './plugins/plugin-person-approval.js';

const provider = z.enum([
  'local',
  'physical',
  'expo',
  'simlock',
  'aws',
  'browserstack',
  'sauce',
  'firebase',
]);
const field = z
  .string()
  .trim()
  .max(512)
  .regex(/^[^\r\n]*$/);
const account = z
  .object({
    provider,
    label: field.pipe(z.string().min(1).max(80)),
    platform: z.enum(['ios', 'android']),
    model: field.pipe(z.string().min(1)),
    app: field,
    username: field,
    secret: z
      .string()
      .max(8192)
      .regex(/^[^\r\n]*$/),
    dailyMinutes: z.number().int().min(5).max(1440),
  })
  .strict()
  .refine((a) => {
    if (a.provider === 'local') return !a.username && !a.app && !a.secret;
    if (a.provider === 'physical')
      return (
        !a.username &&
        !a.app &&
        !a.secret &&
        (a.platform === 'ios'
          ? /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{8}-[a-fA-F0-9]{16})$/.test(a.model)
          : /^(?!emulator-)[a-zA-Z0-9][a-zA-Z0-9_.-]{2,127}$/.test(a.model))
      );
    if (!a.secret) return false;
    if (a.provider === 'expo')
      return (
        !a.username &&
        a.model === 'auto' &&
        z.string().uuid().safeParse(a.app).success
      );
    if (a.provider === 'simlock') return !a.username && !a.app;
    if (!a.username || a.username.includes(':')) return false;
    switch (a.provider) {
      case 'aws':
        return (
          /^arn:aws:devicefarm:us-west-2:\d*:device:[\w-]+$/.test(a.model) &&
          /^arn:aws:devicefarm:us-west-2:\d+:project:[\w-]+$/.test(a.app)
        );
      case 'firebase':
        return (
          a.platform === 'android' &&
          /^[a-z0-9-]+$/.test(a.username) &&
          /^[\w-]+\/\d+$/.test(a.model) &&
          /^gs:\/\/[a-z0-9.-]+\/[\w./-]+\.apk$/.test(a.app)
        );
      case 'sauce':
        return /^storage:(?:filename=)?[\w.-]+$/.test(a.app);
      case 'browserstack':
        return /^bs:\/\/[\w.-]+$/.test(a.app);
    }
  });
const slot = z.string().uuid();
const schema = z.union([
  z
    .object({
      kind: z.literal('policy'),
      provider,
      enabled: z.boolean(),
      gateway: field,
    })
    .strict()
    .refine(
      (c) =>
        c.provider !== 'simlock' ||
        !c.enabled ||
        /^https:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(c.gateway),
    ),
  z
    .object({
      kind: z.literal('connect'),
      owner: z.enum(['project', 'operator']),
      storage: z.enum(['keyring', 'file']).optional(),
      account,
    })
    .strict(),
  z
    .object({
      kind: z.literal('grant'),
      slot,
      enabled: z.boolean(),
      confirmPersistent: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('reserve'),
      slot,
      minutes: z.number().int().min(5).max(60),
      confirmCharge: z.boolean(),
      confirmPersistent: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.enum(['return', 'retry', 'reconcile']),
      slot,
      reservation: slot,
    })
    .strict(),
  z
    .object({ kind: z.enum(['protect', 'disconnect', 'leave', 'queue']), slot })
    .strict(),
  z.object({ kind: z.literal('stream'), slot, reservation: slot }).strict(),
  z.object({ kind: z.literal('launch'), slot, reservation: slot }).strict(),
  z
    .object({
      kind: z.literal('screen'),
      slot,
      reservation: slot,
      tap: z
        .object({
          x: z.number().min(0).lt(1),
          y: z.number().min(0).lt(1),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);

export function createDeviceLabRoutes(
  deps: DeviceToolchainRoutesDeps,
  lab: DeviceLab,
) {
  const app = new Hono();
  app.on(['GET', 'POST'], '/', async (c) => {
    const request = c.req.raw;
    const denied = { success: false, code: 'access-denied' };
    const invalid = { success: false, code: 'invalid-request' };
    if (!lab.enabled())
      return c.json(
        {
          success: false,
          error: 'Device lab is disabled.',
          code: 'feature_preview_disabled',
          previewId: 'device-lab',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        },
        404,
      );
    if (isNonPersonCaller(request)) return c.json(denied, 403);
    const slug = c.req.query('projectSlug');
    const project =
      slug && isValidBrowserProjectId(slug)
        ? deps.access.resolveProject(slug)?.id
        : null;
    if (slug !== undefined && !project) return c.json(denied, 403);
    const operator = await deps.access.authorizeOperator(request);
    const authorize = async () =>
      operator
        ? deps.access.authorizeOperator(request)
        : !!project &&
          (await deps.access.authorizeProject(request, project, 'drive'))
            ?.kind === 'project-admin';
    const current = () =>
      deps.isRequestPrincipalCurrent(request) &&
      (!slug || deps.access.resolveProject(slug)?.id === project);
    if (!(await authorize()) || !current()) return c.json(denied, 403);
    const actor = { operator, project: project ?? null };
    try {
      if (request.method === 'POST') {
        const body = await readBoundedRequestBody(request, 16384);
        if (body.status !== 'ok') return c.json(invalid, 400);
        let parsed: unknown;
        try {
          parsed = JSON.parse(body.body);
        } catch {
          return c.json(invalid, 400);
        }
        const result = schema.safeParse(parsed);
        if (!result.success) return c.json(invalid, 400);
        if (!(await authorize()) || !current()) return c.json(denied, 403);
        if (result.data.kind === 'launch') {
          const launch = await lab.launch(
            actor,
            result.data.slot,
            result.data.reservation,
          );
          if (!(await authorize()) || !current()) return c.json(denied, 403);
          return c.json({ success: true, data: { launch } });
        }
        if (result.data.kind === 'stream') {
          const { slot, reservation } = result.data;
          const stream = await lab.stream(
            actor,
            slot,
            reservation,
            request.signal,
            async () => current() && (await authorize()),
          );
          return new Response(stream, {
            headers: {
              'Content-Type': 'application/octet-stream',
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
        if (result.data.kind === 'screen') {
          const { slot, reservation, tap } = result.data;
          const image = await lab.screen(
            actor,
            slot,
            reservation,
            tap,
            request.signal,
            current,
          );
          if (!(await authorize()) || !current()) return c.json(denied, 403);
          c.header('Cache-Control', 'no-store');
          return c.json({ success: true, data: { image } });
        }
        await lab.run(actor, result.data satisfies DeviceLabCommand, current);
      }
      if (!(await authorize()) || !current()) return c.json(denied, 403);
      const data = lab.view(
        actor,
        operator
          ? deps.listProjects()
          : project && slug
            ? [{ id: project, slug }]
            : [],
      );

      return c.json({ success: true, data });
    } catch (error) {
      if (error instanceof LabError)
        return c.json(
          { success: false, code: error.code },
          error.code === 'denied' ? 403 : 409,
        );
      return c.json({ success: false, code: 'provider-unavailable' }, 502);
    }
  });
  return app;
}
