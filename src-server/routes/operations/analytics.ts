/**
 * Analytics Routes - usage stats and achievements
 */

import { parseEngineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { MS_PER_DAY } from '@kontourai/station-contracts/time';
import type {
  UsageExportPage,
  UsageExportRequest,
} from '@kontourai/station-contracts/usage-export';
import type {
  UsageReceipt,
  UsageRollupGroupBy,
} from '@kontourai/station-contracts/usage-rollup';
import type { UsageStats } from '@kontourai/station-contracts/usage-stats';
import { isDeclaredUsageProvider } from '@kontourai/station-shared/usage-fold';
import { type Context, Hono } from 'hono';
import type { landingOverhead } from '../../analytics/landing-tax.js';
import { LocalUsageReceiptSource } from '../../analytics/local-usage-receipt-source.js';
import type { UsageAggregator } from '../../analytics/usage-aggregator.js';
import {
  RemoteStationUsageReceiptSource,
  type UsageRollupReadAuthority,
  type UsageRollupService,
  UsageRollupService as UsageRollupServiceImpl,
  type UsageTaskOutcomeSource,
} from '../../analytics/usage-rollup-service.js';
import type { FeaturePreviewSelector } from '../../services/feature-previews/feature-preview-registry.js';
import type { AuthorityObservationRequestContext } from '../../services/identity/authority-observation.js';
import type { PeerCredential } from '../../services/peers/peer-credential-store.js';
import { guardProjectResponse } from '../../services/projects/project-response-guard.js';
import { analyticsOps } from '../../telemetry/metrics.js';
import {
  credentialProfileRefSchema,
  errorMessage,
} from '../schemas/schemas.js';

/**
 * Model connection ids are opaque configuration keys rather than clean
 * identities, so the filter checks a bounded, printable shape only.
 */
const USAGE_MODEL_CONNECTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function withoutConnectionAttribution(receipt: UsageReceipt): UsageReceipt {
  const {
    connectionId: _connectionId,
    modelConnectionId: _modelConnectionId,
    ...transfer
  } = receipt;
  return transfer;
}

function publicUsageStats(stats: UsageStats) {
  const { byPrincipal: _operatorPrincipals, ...publicStats } = stats;
  return publicStats;
}

export function createAnalyticsRoutes(
  usageAggregator: UsageAggregator | undefined,
  usageRollupService?: UsageRollupService,
  readAuthorityForRequest?: (request: Request) => UsageRollupReadAuthority,
  configuredPeers?: () => readonly (PeerCredential & { credential: string })[],
  localStationId = 'local',
  canReadStationUsage?: (request: Request) => boolean,
  usageExport?: (
    context: AuthorityObservationRequestContext,
    request: UsageExportRequest,
  ) => Promise<{ page: UsageExportPage; assertCurrent(): Promise<void> }>,
  taskOutcomesForRequest?: (context: Context) => UsageTaskOutcomeSource,
  agentUsage?: {
    preview: FeaturePreviewSelector;
    listAgents(): Promise<readonly { slug: string; name: string }[]>;
  },
  landing?: {
    enabled(): boolean;
    read(
      request: Request,
      receipts: readonly UsageReceipt[],
    ): ReturnType<typeof landingOverhead>;
  },
) {
  const app = new Hono();

  app.get('/usage-export', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!usageExport)
      return c.json({ error: { code: 'usage_export_unavailable' } }, 503);
    const query = new URL(c.req.url).searchParams;
    if (
      [...query.keys()].some(
        (key) =>
          !['from', 'to', 'scope', 'pageSize', 'cursor'].includes(key) ||
          query.getAll(key).length !== 1,
      )
    )
      return c.json({ error: { code: 'invalid_usage_export' } }, 400);
    const scope = query.get('scope') ?? 'individual';
    if (scope !== 'individual' && scope !== 'personal-account')
      return c.json({ error: { code: 'invalid_usage_export' } }, 400);
    const { UsageExportRejected } = await import(
      '../../analytics/usage-export-reader.js'
    );
    const { AuthorityObservationRejected, guardAuthorityObservationResponse } =
      await import('../../services/identity/authority-observation.js');
    try {
      const selected = await usageExport(
        { env: c.env, req: c.req },
        {
          from: query.get('from') ?? '',
          to: query.get('to') ?? '',
          scope,
          ...(query.has('pageSize')
            ? { pageSize: Number(query.get('pageSize')) }
            : {}),
          ...(query.has('cursor') ? { cursor: query.get('cursor')! } : {}),
        },
      );
      return await guardAuthorityObservationResponse(
        c.json({ success: true, data: selected.page }),
        selected.assertCurrent,
      );
    } catch (error) {
      if (
        error instanceof UsageExportRejected ||
        error instanceof AuthorityObservationRejected
      )
        return c.json({ error: { code: error.code } }, error.status);
      return c.json({ error: { code: 'usage_export_unavailable' } }, 503);
    }
  });

  app.get('/station-usage', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (canReadStationUsage?.(c.req.raw) !== true) {
      return c.json(
        { success: false, error: 'Station operator access required' },
        403,
      );
    }
    if (!usageAggregator) {
      return c.json(
        { success: false, error: 'Analytics not initialized' },
        500,
      );
    }
    try {
      const stats = await usageAggregator.readStats();
      analyticsOps.add(1, { op: 'get_station_usage' });
      return c.json({
        success: true,
        data: stats,
        scope: { kind: 'station', stationId: localStationId },
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/usage', async (c) => {
    try {
      if (!usageAggregator) {
        return c.json(
          { success: false, error: 'Analytics not initialized' },
          500,
        );
      }
      analyticsOps.add(1, { op: 'get_usage' });
      const stats = publicUsageStats(await usageAggregator.readStats());
      const from = c.req.query('from');
      const to = c.req.query('to');
      if (from || to) {
        const defaultFrom = new Date(Date.now() - 14 * MS_PER_DAY)
          .toISOString()
          .split('T')[0];
        const defaultTo = new Date().toISOString().split('T')[0];
        const f = from || defaultFrom;
        const t = to || defaultTo;
        const filtered: typeof stats.byDate = {};
        for (const [date, day] of Object.entries(stats.byDate || {})) {
          if (date >= f && date <= t) filtered[date] = day;
        }
        // Compute range summary
        const days = Object.values(filtered);
        const totalDays = Math.max(
          1,
          Math.round(
            (new Date(t).getTime() - new Date(f).getTime()) / MS_PER_DAY,
          ) + 1,
        );
        const activeDays = days.length;
        const totalMessages = days.reduce((s, d) => s + d.messages, 0);
        const totalCost = days.reduce((s, d) => s + d.cost, 0);
        const avgPerDay = activeDays > 0 ? totalMessages / activeDays : 0;
        const rangeSummary = {
          totalDays,
          activeDays,
          totalMessages,
          totalCost,
          avgPerDay,
        };
        return c.json({
          success: true,
          data: { ...stats, byDate: filtered, rangeSummary },
        });
      }
      return c.json({ success: true, data: stats });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  const resolveExactWindow = (
    c: Context,
    days: number,
  ): { from: string; to: string } | undefined => {
    const requestedFrom = c.req.query('from');
    const requestedTo = c.req.query('to');
    const hasExactWindow =
      requestedFrom !== undefined || requestedTo !== undefined;
    const to = hasExactWindow
      ? requestedTo
      : new Date().toISOString().slice(0, 10);
    const from = hasExactWindow
      ? requestedFrom
      : new Date(Date.now() - (days - 1) * MS_PER_DAY)
          .toISOString()
          .slice(0, 10);
    if (
      !from ||
      !to ||
      !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
      from > to ||
      ![7, 14, 30].includes(
        Math.round(
          (Date.parse(`${to}T00:00:00.000Z`) -
            Date.parse(`${from}T00:00:00.000Z`)) /
            MS_PER_DAY,
        ) + 1,
      )
    ) {
      return undefined;
    }
    return { from, to };
  };

  app.get('/usage-rollup', async (c) => {
    if (!usageAggregator && !usageRollupService) {
      return c.json(
        { success: false, error: 'Analytics not initialized' },
        500,
      );
    }
    const days = Number(c.req.query('days') ?? '14');
    if (![7, 14, 30].includes(days)) {
      return c.json(
        { success: false, error: 'days must be 7, 14, or 30' },
        400,
      );
    }
    const groupBy = c.req.query('groupBy');
    if (
      groupBy === 'agent' &&
      !agentUsage?.preview.select({
        enabled: () => true,
        disabled: () => false,
      })
    ) {
      return c.json(
        {
          success: false,
          error:
            'Enable Usage by agent in Settings → Advanced → Feature previews.',
          code: 'feature_preview_disabled',
          previewId: 'usage-by-agent',
          settingsPath:
            '/settings?view=feature-previews&highlight=feature-previews',
        },
        404,
      );
    }
    const provider = c.req.query('provider');
    const profileQuery = c.req.query('credentialProfileRef');
    if (
      profileQuery !== undefined &&
      (!provider ||
        (profileQuery !== '' &&
          !credentialProfileRefSchema.safeParse(profileQuery).success))
    )
      return c.json(
        { success: false, error: 'Invalid engine account filter.' },
        400,
      );
    const credentialProfileRef =
      profileQuery === undefined ? undefined : profileQuery || null;
    // Any provider kind declared to report usage may filter; a declared kind
    // with no receipts answers an empty rollup with unknown coverage. Other
    // ids (typos, connection ids, engines that report nothing) are refused.
    if (provider !== undefined && !isDeclaredUsageProvider(provider))
      return c.json(
        { success: false, error: 'Unsupported engine usage filter.' },
        400,
      );
    const connectionId = c.req.query('connectionId');
    if (
      connectionId !== undefined &&
      parseEngineConnectionId(connectionId) === undefined
    )
      return c.json(
        { success: false, error: 'Invalid connection usage filter.' },
        400,
      );
    const modelConnectionId = c.req.query('modelConnectionId');
    if (
      modelConnectionId !== undefined &&
      !USAGE_MODEL_CONNECTION_ID_PATTERN.test(modelConnectionId)
    )
      return c.json(
        { success: false, error: 'Invalid provider usage filter.' },
        400,
      );
    // #5068: a Project is this Station's own; its slug is the filter.
    const projectSlug = c.req.query('projectSlug');
    if (
      projectSlug !== undefined &&
      !/^[a-z0-9][a-z0-9-]{0,127}$/.test(projectSlug)
    )
      return c.json(
        { success: false, error: 'Invalid Project usage filter.' },
        400,
      );
    // Connection ids and Project slugs name this Station's own
    // configuration. Another Station's are unrelated, so these filters and
    // groupings never combine with peer usage.
    const connectionScoped =
      connectionId !== undefined ||
      modelConnectionId !== undefined ||
      projectSlug !== undefined ||
      groupBy === 'connection' ||
      groupBy === 'modelConnection' ||
      groupBy === 'project';
    if (connectionScoped && c.req.query('localOnly') !== '1')
      return c.json(
        {
          success: false,
          error: 'Connection usage is local to this Station; pass localOnly=1.',
        },
        400,
      );
    const allowed = new Set<string>([
      'provider',
      'model',
      'station',
      'conversation',
      'task',
      'project',
      'agent',
      'day',
      'connection',
      'modelConnection',
    ] satisfies UsageRollupGroupBy[]);
    if (groupBy !== undefined && !allowed.has(groupBy)) {
      return c.json(
        { success: false, error: 'invalid usage rollup grouping' },
        400,
      );
    }
    const pageSize = Number(c.req.query('pageSize') ?? '50');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      return c.json({ success: false, error: 'pageSize must be 1-100' }, 400);
    }
    const window = resolveExactWindow(c, days);
    if (!window) {
      return c.json(
        { success: false, error: 'window must be an exact 7, 14, or 30 days' },
        400,
      );
    }
    const { from, to } = window;
    try {
      const authority = readAuthorityForRequest?.(c.req.raw);
      if (!authority) {
        return c.json(
          { success: false, error: 'Usage rollup read denied' },
          403,
        );
      }
      const localOnly = groupBy === 'agent' || c.req.query('localOnly') === '1';
      const peers = localOnly ? [] : (configuredPeers?.() ?? []);
      const queriedPeers = peers.slice(0, 2);
      const taskSource = taskOutcomesForRequest?.(c);
      const service =
        usageRollupService ??
        new UsageRollupServiceImpl(
          [
            new LocalUsageReceiptSource(localStationId, usageAggregator!),
            ...queriedPeers.map(
              (peer) =>
                new RemoteStationUsageReceiptSource(
                  peer.environmentId,
                  peer.apiBase,
                  peer.credential,
                  peer.scope,
                ),
            ),
          ],
          peers.slice(2).map((peer) => ({
            stationId: peer.environmentId,
            state: 'unknown' as const,
            reason: 'not queried: usage source cap is 3 Stations',
            window: { from, to },
          })),
          taskSource,
        );
      const data = await service.read(
        {
          from,
          to,
          provider,
          credentialProfileRef,
          ...(connectionId !== undefined ? { connectionId } : {}),
          ...(modelConnectionId !== undefined ? { modelConnectionId } : {}),
          ...(projectSlug !== undefined ? { projectSlug } : {}),
          groupBy: groupBy as UsageRollupGroupBy | undefined,
          cursor: c.req.query('cursor'),
          pageSize,
          drilldown: c.req.query('drilldown') !== '0',
          // A paired Station is authenticated by the peer credential and is
          // the only caller that needs bounded source material to compose its
          // own rollup. Never expose it to ordinary browser callers.
          includeAggregate:
            groupBy !== 'agent' &&
            c.req.query('localOnly') === '1' &&
            c.req.query('includeAggregate') === '1',
        },
        authority,
      );
      if (
        groupBy === 'agent' &&
        agentUsage &&
        data.rows.some((row) => row.agentId)
      ) {
        const agents = await agentUsage.listAgents().catch(() => []);
        const names = new Map(agents.map(({ slug, name }) => [slug, name]));
        for (const row of data.rows) {
          const name = row.agentId ? names.get(row.agentId) : undefined;
          if (name) row.agentName = name;
        }
      }
      if (taskSource?.isCurrent && !(await taskSource.isCurrent())) {
        data.taskOutcomes = data.taskOutcomes?.map((outcome) => ({
          stationId: outcome.stationId,
          taskId: outcome.taskId,
          receiptCount: outcome.receiptCount,
          reportedCostBuckets: outcome.reportedCostBuckets,
          state: 'unavailable',
        }));
      }
      // Peer transfer (`includeAggregate`) keeps its existing receipt shape:
      // connection attribution stays on this Station's own projection.
      if (data.aggregateReceipts) {
        data.receipts = data.receipts.map(withoutConnectionAttribution);
        data.aggregateReceipts = data.aggregateReceipts.map(
          withoutConnectionAttribution,
        );
      }
      analyticsOps.add(1, { op: 'get_usage_rollup' });
      const response = c.json({ success: true, data });
      return taskSource?.isCurrent &&
        data.taskOutcomes?.some((outcome) => outcome.state === 'available')
        ? guardProjectResponse(response, () => taskSource.isCurrent!())
        : response;
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/landing-tax', async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!landing?.enabled())
      return c.json(
        {
          success: false,
          code: 'feature_preview_disabled',
          previewId: 'pull-request-agent-feedback',
        },
        404,
      );
    if (!canReadStationUsage?.(c.req.raw))
      return c.json(
        { success: false, error: 'Local owner access required' },
        403,
      );
    if (!usageAggregator && !usageRollupService) {
      return c.json(
        { success: false, error: 'Analytics not initialized' },
        500,
      );
    }
    const days = Number(c.req.query('days') ?? '14');
    if (![7, 14, 30].includes(days)) {
      return c.json(
        { success: false, error: 'days must be 7, 14, or 30' },
        400,
      );
    }
    const projectSlug = c.req.query('projectSlug');
    if (
      projectSlug !== undefined &&
      !/^[a-z0-9][a-z0-9-]{0,127}$/.test(projectSlug)
    ) {
      return c.json(
        { success: false, error: 'Invalid Project usage filter.' },
        400,
      );
    }
    const window = resolveExactWindow(c, days);
    if (!window) {
      return c.json(
        { success: false, error: 'window must be an exact 7, 14, or 30 days' },
        400,
      );
    }
    const { from, to } = window;
    try {
      const authority = readAuthorityForRequest?.(c.req.raw);
      if (!authority) {
        return c.json(
          { success: false, error: 'Landing tax analytics read denied' },
          403,
        );
      }
      const service =
        usageRollupService ??
        new UsageRollupServiceImpl([
          new LocalUsageReceiptSource(localStationId, usageAggregator!),
        ]);
      const rollup = await service.read(
        {
          from,
          to,
          ...(projectSlug !== undefined ? { projectSlug } : {}),
          drilldown: false,
          includeAggregate: true,
        },
        authority,
      );
      if (!landing.enabled() || !canReadStationUsage?.(c.req.raw))
        return c.json({ success: false, error: 'Access changed' }, 403);
      const receipts = (rollup.aggregateReceipts ?? []).filter(
        (receipt) => receipt.stationId === localStationId,
      );
      const data = {
        window: rollup.window,
        coverage: rollup.coverage,
        ...landing.read(c.req.raw, receipts),
      };
      analyticsOps.add(1, { op: 'get_landing_tax' });
      return c.json({ success: true, data });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.get('/achievements', async (c) => {
    try {
      if (!usageAggregator) {
        return c.json(
          { success: false, error: 'Analytics not initialized' },
          500,
        );
      }
      const achievements = await usageAggregator.getAchievements();
      analyticsOps.add(1, { op: 'get_achievements' });
      return c.json({ success: true, data: achievements });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.post('/rescan', async (c) => {
    try {
      if (!usageAggregator) {
        return c.json(
          { success: false, error: 'Analytics not initialized' },
          500,
        );
      }
      const stats = publicUsageStats(
        await usageAggregator.fullRescan({ rebuild: true }),
      );
      analyticsOps.add(1, { op: 'rescan' });
      return c.json({
        success: true,
        data: stats,
        message: 'Full rescan completed',
      });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  app.delete('/usage', async (c) => {
    try {
      if (!usageAggregator) {
        return c.json(
          { success: false, error: 'Analytics not initialized' },
          500,
        );
      }
      await usageAggregator.reset();
      analyticsOps.add(1, { op: 'delete_usage' });
      return c.json({ success: true, message: 'Usage stats reset' });
    } catch (error: unknown) {
      return c.json({ success: false, error: errorMessage(error) }, 500);
    }
  });

  return app;
}
