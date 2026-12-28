import { defaultNotificationPreferences } from '@kontourai/station-contracts/notification-preferences';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { readNotificationEnvelope } from '@kontourai/station-shared/notification-envelope';
import { afterEach, expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../domain/file-storage-adapter.js';
import { plan } from '../notifications/delivery/policy.js';
import { NotificationService } from '../notifications/notification-service.js';
import { EventBus } from '../orchestration/event-bus.js';
import { ProjectManifestStore } from './project-manifest-store.js';
import { notifyProjectMemberJoined } from './project-member-joined-notifications.js';
import { createProjectMembershipRuntime } from './project-membership-runtime.js';
import type {
  ProjectMemberJoined,
  ProjectMembershipAuthority,
} from './project-membership-service.js';
import { ProjectService } from './project-service.js';

const temp = trackTempDirs();
const close: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of close.splice(0).reverse()) await dispose();
});
const owner = humanPrincipal('fixture', 'owner', 'Tom');
const admin = humanPrincipal('fixture', 'admin', 'Ada');
const maya = humanPrincipal('fixture', 'maya', 'Maya');

async function fixture() {
  const home = temp('member-joined-');
  const storage = new FileStorageAdapter(home);
  const project = await new ProjectService(
    storage,
    new ProjectManifestStore(home, storage),
  ).createProject({ name: 'Atlas', slug: 'atlas' });
  const membership = createProjectMembershipRuntime(home, 'station', storage);
  close.push(() => membership.close());
  const as = (
    principal: ReturnType<typeof humanPrincipal>,
  ): ProjectMembershipAuthority => ({
    current: async () => ({ principal, verifiedEmails: [] }),
    operator: async () => {
      if (principal.id !== owner.id) throw new Error('operator required');
    },
  });
  const { scope } = await membership.service.enable(
    'atlas',
    project.id,
    as(owner),
  );
  const joined: ProjectMemberJoined[] = [];
  membership.service.subscribeJoined((event) => joined.push(event));
  const invite = async (
    by: ReturnType<typeof humanPrincipal>,
    role: 'admin' | 'viewer',
  ) =>
    (
      await membership.service.invite(
        scope,
        {
          email: null,
          role,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
        as(by),
      )
    ).token;
  const service = new NotificationService(new EventBus(), home, 999_999, {
    projectMembership: membership.service,
  });
  close.push(() => service.shutdown());
  const titles = async (person: { id: string }) =>
    (await service.listForPrincipal(person.id)).map(({ title, body }) => ({
      title,
      body,
    }));
  return { membership, as, invite, joined, service, titles };
}

test('the owner and the person who sent the link learn who came in with it, once', async () => {
  const f = await fixture();
  await f.membership.service.accept(
    await f.invite(owner, 'admin'),
    f.as(admin),
  );
  await notifyProjectMemberJoined(f.service, f.joined[0]!);
  expect(await f.titles(owner)).toEqual([
    { title: 'Ada joined Atlas', body: 'With an invitation link you sent.' },
  ]);

  await f.membership.service.accept(
    await f.invite(admin, 'viewer'),
    f.as(maya),
  );
  await notifyProjectMemberJoined(f.service, f.joined[1]!);
  // A repeated delivery updates the one record.
  await notifyProjectMemberJoined(f.service, f.joined[1]!);
  expect(await f.titles(owner)).toContainEqual({
    title: 'Maya joined Atlas',
    body: 'With an invitation link sent by Ada.',
  });
  expect(await f.titles(owner)).toHaveLength(2);
  expect(await f.titles(admin)).toEqual([
    { title: 'Maya joined Atlas', body: 'With an invitation link you sent.' },
  ]);
  expect(await f.titles(maya)).toEqual([]);
  const [line] = await f.service.listForPrincipal(admin.id);
  expect(readNotificationEnvelope(line)?.target).toEqual({
    kind: 'path',
    path: '/projects/atlas/settings?section=people',
  });
});

test('it is a line in the Inbox and nothing else, with every alert switched on', async () => {
  const f = await fixture();
  await f.membership.service.accept(
    await f.invite(owner, 'viewer'),
    f.as(maya),
  );
  await notifyProjectMemberJoined(f.service, f.joined[0]!);
  const [line] = await f.service.listForPrincipal(owner.id);
  expect(line?.status).toBe('delivered');
  const env = readNotificationEnvelope(line)!;
  const steps = (envelope: typeof env) =>
    plan({
      env: envelope,
      now: Date.now(),
      prefs: defaultNotificationPreferences(),
      surfaces: [
        {
          id: 'device:phone',
          principalId: owner.id,
          channels: ['in-app', 'web-push'],
        },
      ],
      focus: new Map(),
      liveInApp: new Set(['device:phone'] as const),
      priorDeliveries: new Set(),
    }).map(({ channel, action }) => `${channel}: ${action}`);
  expect(steps(env)).toEqual(['in-app: send', 'web-push: skip']);
  // The same line, if it could interrupt, would reach the phone.
  expect(steps({ ...env, interrupt: 'default' })).toContain('web-push: send');
});

test('a refused invitation announces nobody', async () => {
  const f = await fixture();
  const token = await f.invite(owner, 'viewer');
  await f.membership.service.accept(token, f.as(maya));
  await expect(f.membership.service.accept(token, f.as(admin))).rejects.toThrow(
    'invitation_invalid',
  );
  expect(f.joined).toHaveLength(1);
});
