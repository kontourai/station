import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  FeaturePreviewRegistry,
  featurePreviewStateStore,
} from '../../../services/feature-previews/feature-preview-registry.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { WorkFollowUp } from '../../../services/projects/work-follow-up.js';
import { createLogger } from '../../../utils/logger.js';
import type { ConfigureRuntimeRoutesContext } from '../runtime-routes.js';
import { bindWorkFollowUp } from '../runtime-work-follow-up.js';

const temp = trackTempDirs();
const noon = Date.parse('2026-12-22T12:00:00.000Z');

/** A home whose Work map preview an older build saved, with alerts and a 9:00 summary chosen. */
async function olderHome(saved: boolean) {
  const home = temp('work-map-graduation-');
  const olderBuild = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'work-map-test', level: 'error' }),
  );
  olderBuild.bind({ id: 'work-follow-up', label: 'Work map', description: '' });
  await olderBuild.setEnabled('work-follow-up', saved);
  await new WorkFollowUp({
    home,
    owner: () => true,
    hasTurn: () => true,
    inputs: () => {
      throw new Error('Saving settings reads no work.');
    },
  }).save(new Request('http://station.test'), {
    kind: 'settings',
    revision: 0,
    alerts: true,
    digestHour: 9,
  });
  return home;
}

/** The runtime binding over an empty personal Station. */
function bind(home: string) {
  const warn = vi.fn();
  const context = {
    configLoader: { getProjectHomeDir: () => home },
    featurePreviews: { keepGraduated: vi.fn() },
    logger: { warn },
    orchestrationEventStore: { workMapSessions: () => new Map() },
    orchestrationService: { listActiveTurnThreadIds: () => [] },
    projectService: { listProjects: () => [] },
    taskGraphService: {
      workMapCandidates: () => ({
        tasks: [],
        chats: [],
        dispatches: [],
        keeps: [],
        links: [],
      }),
    },
  } as unknown as ConfigureRuntimeRoutesContext;
  const work = bindWorkFollowUp(context, {
    current: () => true,
    taskReadable: () => true,
    authority: () => {
      throw new Error('The scheduler reads as the local owner.');
    },
    links: { candidates: () => [] } as never,
    resolutions: { read: () => ({}), readHidden: () => ({}) } as never,
  });
  if (!work) throw new Error('Work map was not composed.');
  return { work, warn };
}

const settings = (home: string) =>
  JSON.parse(readFileSync(join(home, 'work-follow-up.json'), 'utf8')).settings;
const settled = (home: string) =>
  vi.waitFor(() =>
    expect(featurePreviewStateStore(home).read()['work-follow-up']).toEqual({
      enabled: expect.any(Boolean),
      migratedTo: 'graduated',
    }),
  );

test('Work map graduation: a saved "off" turns alerts and the daily summary off once, before any notice', async () => {
  const home = await olderHome(false);
  const notify = new NotificationService(new EventBus(), home);
  const { work, warn } = bind(home);
  // Held until the choice settles: nothing is read or sent.
  await work.tick(noon, new AbortController().signal, notify);
  await settled(home);
  expect(settings(home)).toEqual({
    revision: 2,
    digestHour: null,
    alerts: false,
  });
  await work.tick(noon + 120_000, new AbortController().signal, notify);
  expect(await notify.list()).toEqual([]);
  expect(warn).not.toHaveBeenCalled();
});

test('Work map graduation: a saved "on" keeps alerts and the daily summary', async () => {
  const home = await olderHome(true);
  const notify = new NotificationService(new EventBus(), home);
  const { work } = bind(home);
  await settled(home);
  expect(settings(home)).toEqual({ revision: 1, digestHour: 9, alerts: true });
  await work.tick(noon, new AbortController().signal, notify);
  expect((await notify.list()).map((n) => n.title)).toEqual([
    'Daily work summary',
  ]);
});
