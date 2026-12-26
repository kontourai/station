import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type {
  ProjectMemberAction,
  ProjectMembershipScope,
} from '@kontourai/station-contracts/project-membership';
import type { ProjectRoomActor } from '@kontourai/station-contracts/project-room';
import { ProjectIdentityNotPreparedError } from '../../domain/project-file-transactions.js';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { assertSafeLayoutPathSegment } from '../../domain/storage-adapter.js';
import {
  isProjectAccessUnanswered,
  ProjectAccessUnansweredError,
} from '../../services/projects/project-access-recheck.js';
import type { ProjectManifestStore } from '../../services/projects/project-manifest-store.js';
import type {
  ProjectMembershipAuthority,
  ProjectMembershipService,
} from '../../services/projects/project-membership-service.js';
import { ProjectMembershipRefusal } from '../../services/projects/project-membership-store.js';
import type {
  ProjectRoomAccessPort,
  ProjectRoomCapabilities,
} from '../../services/projects/project-room-service.js';

import { ProjectRoomRefusal } from '../../services/projects/project-room-store.js';

interface Dependencies {
  stationId: string;
  mirrorWrite?<T>(
    scope: ProjectMembershipScope,
    current: () => void,
    operation: () => T,
  ): Promise<T>;
  storage: IStorageAdapter;
  manifests: Pick<ProjectManifestStore, 'readRecord'>;
  membership?: ProjectMembershipService;
  member(request: Request): Promise<ProjectMembershipAuthority | undefined>;
  authority(request: Request): ProjectMembershipAuthority;
  current(request: Request): boolean;
  /**
   * The sign-in behind the request, when the deployment has one. `refresh`
   * asks its provider again, since every other check here reads the last
   * answer; `silent` says that answer was none at all.
   */
  account?: {
    refresh(request: Request): Promise<unknown>;
    silent(request: Request): boolean;
  };
  /** Current transport and independent execution permission, not membership. */
  allows(request: Request, slug: string, action: ProjectMemberAction): boolean;
}
const actorFor = (principal: PrincipalRef): ProjectRoomActor => {
  if (principal.kind !== 'human')
    throw new ProjectMembershipRefusal('forbidden');
  return { id: principal.id, displayName: principal.display, kind: 'person' };
};
const scopeMatches = (a: ProjectMembershipScope, b: ProjectMembershipScope) =>
  a.stationId === b.stationId &&
  a.localProjectId === b.localProjectId &&
  a.portableProjectId === b.portableProjectId &&
  a.localProjectSlug === b.localProjectSlug;

/** Project Room authority composes membership with the runtime's current transport grant. */
export function createProjectRoomAccess(
  deps: Dependencies,
): ProjectRoomAccessPort {
  const current = (
    request: Request,
    slug: string,
    action: ProjectMemberAction,
  ) =>
    !request.signal.aborted &&
    deps.current(request) &&
    deps.allows(request, slug, action);
  const caps = (
    request: Request,
    slug: string,
    permitted: readonly ProjectMemberAction[],
  ): ProjectRoomCapabilities => ({
    view: permitted.includes('view') && current(request, slug, 'view'),
    discuss: permitted.includes('discuss') && current(request, slug, 'discuss'),
    edit: permitted.includes('edit') && current(request, slug, 'edit'),
    execute: permitted.includes('execute') && current(request, slug, 'execute'),
  });
  async function personal<T>(
    request: Request,
    slug: string,
    action: ProjectMemberAction,
    expectedActorId: string | undefined,
    expectedScope: ProjectMembershipScope | undefined,
    operation: (
      scope: ProjectMembershipScope,
      actor: ProjectRoomActor,
      capabilities: ProjectRoomCapabilities,
      assertCurrent: () => void,
    ) => T,
  ): Promise<T> {
    assertSafeLayoutPathSegment('project slug', slug);
    const authority = deps.authority(request);
    const actor = actorFor((await authority.current()).principal);
    if (
      (expectedActorId && actor.id !== expectedActorId) ||
      !current(request, slug, action)
    )
      throw new ProjectMembershipRefusal('forbidden');
    const revision = deps.storage.projectRevision(slug);
    if (!revision.withCurrentRead)
      throw new ProjectMembershipRefusal('unavailable');
    const result = await revision.withCurrentRead(async (project) => {
      try {
        const record = deps.manifests.readRecord(slug);
        if (!record)
          throw new ProjectIdentityNotPreparedError(
            `Project '${slug}' has no identity yet`,
          );
        const identity = parseProjectPortableIdentity(record);
        const scope: ProjectMembershipScope = {
          stationId: deps.stationId,
          localProjectId: project.id,
          localProjectSlug: slug,
          portableProjectId: identity.id,
        };
        if (expectedScope && !scopeMatches(scope, expectedScope))
          throw new ProjectMembershipRefusal('conflict');
        const finalActor = actorFor((await authority.current()).principal);
        const assertCurrent = () => {
          if (finalActor.id !== actor.id || !current(request, slug, action))
            throw new ProjectMembershipRefusal('forbidden');
        };
        assertCurrent();
        const run = () =>
          operation(
            scope,
            finalActor,
            caps(request, slug, ['view', 'discuss', 'edit', 'execute']),
            assertCurrent,
          );
        return {
          ok: true as const,
          value:
            deps.mirrorWrite && action !== 'view'
              ? await deps.mirrorWrite(scope, assertCurrent, run)
              : await run(),
        };
      } catch (error) {
        if (
          error instanceof ProjectMembershipRefusal ||
          error instanceof ProjectRoomRefusal ||
          error instanceof ProjectIdentityNotPreparedError
        )
          return { ok: false as const, error };
        throw error;
      }
    });
    if (!result.ok) throw result.error;
    return result.value;
  }
  const act: ProjectRoomAccessPort['withAction'] = async (
    request,
    slug,
    action,
    expectedActorId,
    operation,
  ) => {
    if (!current(request, slug, action))
      throw new ProjectMembershipRefusal('forbidden');
    const member = await deps.member(request);
    if (!member)
      return personal(
        request,
        slug,
        action,
        expectedActorId,
        undefined,
        operation,
      );
    const membership = deps.membership;
    if (!membership) throw new ProjectMembershipRefusal('forbidden');
    const actor = actorFor((await member.current()).principal);
    if (expectedActorId && actor.id !== expectedActorId)
      throw new ProjectMembershipRefusal('forbidden');
    const scope = await membership.requireProjectRead(slug, member);
    return membership.withProjectAction(
      scope,
      action,
      member,
      actor.id,
      (live, assertCurrent) => {
        const admitted = membership
          .admissionsForResolvedPrincipal(live.principal.id)
          .find((item) => scopeMatches(item.scope, scope));
        if (!admitted) throw new ProjectMembershipRefusal('forbidden');
        return operation(
          scope,
          actorFor(live.principal),
          caps(request, slug, admitted.member.actions),
          assertCurrent,
        );
      },
      () => current(request, slug, action),
    );
  };
  async function admitted(
    request: Request,
    scope: ProjectMembershipScope,
    actorId: string,
    action: ProjectMemberAction,
  ): Promise<boolean> {
    try {
      if (!current(request, scope.localProjectSlug, action)) return false;
      const member = await deps.member(request);
      if (member)
        return deps.membership
          ? await deps.membership.currentActionAdmission(
              scope,
              action,
              member,
              actorId,
              () => current(request, scope.localProjectSlug, action),
            )
          : false;
      await personal(
        request,
        scope.localProjectSlug,
        action,
        actorId,
        scope,
        (_scope, _actor, _caps, assertCurrent) => {
          assertCurrent();
          return true;
        },
      );
      return true;
    } catch (error) {
      // No answer is not a no. Neither one allows anything.
      if (isProjectAccessUnanswered(error)) throw error;
      return false;
    }
  }
  return {
    async withAction(request, ...input) {
      try {
        return await act(request, ...input);
      } catch (error) {
        // A refusal while the sign-in provider is silent is not a no.
        throw error instanceof ProjectMembershipRefusal &&
          deps.account?.silent(request)
          ? new ProjectAccessUnansweredError(error)
          : error;
      }
    },
    members(scope, actor) {
      // People, by their current names; the reader is always one of them.
      const people = (deps.membership?.viewingMembers(scope) ?? [])
        .filter((principal) => principal.kind === 'human')
        .map(actorFor);
      return people.some((person) => person.id === actor.id)
        ? people
        : [{ ...actor }, ...people];
    },
    async current(request, scope, actorId, action) {
      // This device's own access ending is a clear no, whoever is silent.
      if (!deps.current(request)) return false;
      await deps.account?.refresh(request);
      const allowed = await admitted(request, scope, actorId, action);
      if (!allowed && deps.account?.silent(request))
        throw new ProjectAccessUnansweredError();
      return allowed;
    },
  };
}
