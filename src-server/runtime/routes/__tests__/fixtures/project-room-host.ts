import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { createProjectRoomRoutes } from '../../../../routes/projects/project-room-routes.js';
import { ProjectRoomService } from '../../../../services/projects/project-room-service.js';
import { createProjectRoomRuntime } from '../../../../services/projects/project-room-store.js';
import { createProjectRoomAccess } from '../../project-room-access.js';
import { createProjectRoomContinuity } from '../../project-room-continuity.js';

type Host = Omit<
  Parameters<typeof createProjectRoomContinuity>[0],
  'rooms' | 'preview'
> & {
  id: string;
  project: { id: string; slug: string };
};
export function startRoomHost(
  host: Host,
  fetcher: typeof fetch,
  now: () => number,
  enabled: () => boolean,
) {
  const owner = humanPrincipal('fixture', 'owner', 'Asha');
  const runtime = createProjectRoomRuntime(host.home);
  const mirror = createProjectRoomContinuity({
    ...host,
    rooms: runtime.store,
    now,
    fetcher,
    preview: {
      select: (branches) =>
        enabled() ? branches.enabled() : branches.disabled(),
    },
  });
  const access = createProjectRoomAccess({
    ...host,
    stationId: host.id,
    member: async () => undefined,
    current: () => true,
    allows: () => true,
    runsAgents: (_request, id) => id === owner.id,
    authority: () => ({
      current: async () => ({ principal: owner, verifiedEmails: [] }),
      operator: async () => {},
    }),
    mirrorWrite: mirror.write,
  });
  const service = new ProjectRoomService(runtime.store, access);
  const request = new Request(
    `http://station.test/api/projects/${host.project.slug}/room`,
  );
  const close = () => {
    service.close();
    mirror.close();
    runtime.close();
  };
  return {
    mirror,
    discover: async (follow = true) => {
      const app = createProjectRoomRoutes(service, undefined, mirror.follow);
      const response = await app.request(
        `/${host.project.slug}/room${follow ? '?continuity=1' : ''}`,
      );
      if (!response.ok)
        throw new Error(`Room discovery failed (${response.status})`);
      const reply = await response.json();
      if (!reply || typeof reply !== 'object' || !('data' in reply))
        throw new Error('Missing room');
      return reply.data as {
        roomId: string;
        continuity: {
          operationId: string;
          targetStationId: string;
          targetLocalProjectId: string;
        };
      };
    },
    close,
    store: runtime.store,
    projectId: host.project.id,
    open: () => service.open(request, host.project.slug),
    append: async (input: { intentId: string; text: string }) => {
      const { data } = await service.discover(request, host.project.slug);
      return service.append(
        request,
        host.project.slug,
        {
          expectedProjectId: host.project.id,
          expectedActorId: owner.id,
          expectedRoomId: data.roomId,
        },
        input,
      );
    },
    history: async () =>
      (
        await service.history(request, host.project.slug, 0, 50)
      ).data.messages.map((m) => m.text),
  };
}
