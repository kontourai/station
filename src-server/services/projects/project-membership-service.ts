import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import type {
  ProjectAccessRefusalDetails,
  ProjectInvitationPreview,
  ProjectMemberAction,
  ProjectMemberRole,
  ProjectMembershipScope,
  ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import {
  FileStorageConflictError,
  FileStorageNotFoundError,
  ProjectNotFoundError,
} from '../../domain/project-file-transactions.js';
import { parseProjectPortableIdentity } from '../../domain/project-identity-record.js';
import type { IStorageAdapter } from '../../domain/storage-adapter.js';
import { assertSafeLayoutPathSegment } from '../../domain/storage-adapter.js';
import type { ProjectManifestStore } from './project-manifest-store.js';
import type { ChannelHead } from './project-member-joins.js';
import {
  ProjectMembershipRefusal,
  ProjectMembershipStore,
} from './project-membership-store.js';

export interface ProjectMembershipActor {
  principal: PrincipalRef;
  verifiedEmails: readonly string[];
}
export interface ProjectMembershipAuthority {
  /** Resolve and check current authentication/device authority on each invocation. */
  current(): Promise<ProjectMembershipActor>;
  /** Separate Station authority required only for the first sharing bootstrap. */
  operator(): Promise<void>;
}

/**
 * Caller-captured intent for a committed membership mutation.
 *
 * A page rendered as principal A can have both HttpOnly cookies replaced by
 * B in another window before its POST is sent. The Project scope pins the
 * Project incarnation, not the acting principal, and no client authority key
 * can observe HttpOnly cookie replacement — so the mutation carries the
 * principal id it was rendered for, and the service compares it against
 * freshly authenticated authority BEFORE committing anything. A mismatch
 * refuses with `forbidden`, even when B is independently an admin of the
 * same Project: A's stale intent must never commit as B.
 *
 * This is a comparison against authenticated authority, never authority
 * granted by a client claim — the supplied id grants nothing. Device
 * identity needs no separate pin here: the account tier wins the principal
 * composition, so any cross-account credential swap changes the resolved
 * principal (or fails closed as an identity conflict), while a same-account
 * device swap keeps the principal and the correct attribution.
 */
export interface ProjectMembershipMutationIntent {
  expectedActorId?: string;
}

export interface ProjectMembershipChange {
  readonly projectId: string;
  readonly principalId: string;
  readonly revision: number;
}

/** Somebody came in with an invitation. */
export interface ProjectMemberJoined {
  readonly scope: ProjectMembershipScope;
  readonly projectName: string;
  readonly member: PrincipalRef;
  readonly invitedBy: PrincipalRef;
  readonly invitationId: string;
  readonly ownerIds: readonly string[];
}

/** Couples membership transactions to the selected Project's current incarnation. */
export class ProjectMembershipService {
  private readonly listeners = new Set<
    (change: ProjectMembershipChange) => void
  >();
  private readonly joinListeners = new Set<
    (joined: ProjectMemberJoined) => void
  >();

  constructor(
    private readonly stationId: string,
    private readonly storage: IStorageAdapter,
    private readonly manifests: Pick<ProjectManifestStore, 'readRecord'> &
      Partial<Pick<ProjectManifestStore, 'completeProjectManifest'>>,
    private readonly members: ProjectMembershipStore,
  ) {}

  private channelHeads: (
    scope: ProjectMembershipScope,
  ) => readonly ChannelHead[] | undefined = () => undefined;

  /** The channels live in a store of their own, opened after this one. */
  readChannelsFrom(heads: (scope: ProjectMembershipScope) => ChannelHead[]) {
    this.channelHeads = (scope) => {
      try {
        return heads(scope);
      } catch {
        // Joining doesn't wait for the channels; the time is recorded alone.
        return undefined;
      }
    };
  }

  isSharedForCatalogue(slug: string): boolean {
    return this.members.isSharedSlug(slug);
  }

  subscribe(listener: (change: ProjectMembershipChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeJoined(listener: (joined: ProjectMemberJoined) => void): () => void {
    this.joinListeners.add(listener);
    return () => this.joinListeners.delete(listener);
  }

  private emitChange(projectId: string, principalId: string, revision: number) {
    const change = { projectId, principalId, revision };
    for (const listener of [...this.listeners]) {
      try {
        listener(change);
      } catch {
        /* A listener cannot undo a committed mutation. */
      }
    }
  }

  /** Everybody who ever was a member, for cleaning up after a deletion. */
  everMembers(localProjectId: string): string[] {
    return this.members.everMembers(localProjectId);
  }

  /**
   * Forgets who could see a Project that is gone. The last step of a deletion:
   * what comes before it still needs to know the members. Safe to run again.
   *
   * It refuses while that Project exists, whoever asks: this would take away
   * everybody's access to a living one.
   */
  deleteProject(localProjectId: string): boolean {
    // By id among all of them, since a slug can be used again. A Project whose
    // record can't be read makes this throw: unreadable is not gone.
    if (this.storage.listProjects().some(({ id }) => id === localProjectId))
      throw new ProjectMembershipRefusal('conflict');
    const people = this.members.everMembers(localProjectId);
    const complete = this.members.deleteProject(localProjectId);
    // Whoever is still connected is asked again, and finds nothing.
    for (const principalId of people)
      this.emitChange(localProjectId, principalId, Number.MAX_SAFE_INTEGER);
    return complete;
  }

  /** For the question before Delete, which only the operator is asked. */
  countMembers(localProjectId: string, ownerId: string): number {
    return this.members.countMembers(localProjectId, ownerId);
  }

  heldByOthers(localProjectId: string, ownerId: string) {
    return this.members.heldByOthers(localProjectId, ownerId);
  }

  async enable(
    slug: string,
    expectedLocalId: string,
    authority: ProjectMembershipAuthority,
    assertLiveAuthority?: () => void,
  ) {
    await authority.operator();
    const initial = await authority.current();
    return this.withProject(
      slug,
      undefined,
      async (scope) => {
        await authority.operator();
        const actor = await this.currentActor(authority, initial.principal.id);
        if (scope.localProjectId !== expectedLocalId)
          throw new ProjectMembershipRefusal('conflict');
        assertLiveAuthority?.();
        const revision = this.members.enable(scope, actor.principal);
        if (revision !== undefined)
          this.emitChange(scope.localProjectId, actor.principal.id, revision);
        const view = this.members.administration(scope, actor.principal);
        return view;
      },
      async (localId) => {
        await authority.operator();
        await this.currentActor(authority, initial.principal.id);
        if (localId !== expectedLocalId)
          throw new ProjectMembershipRefusal('conflict');
      },
    );
  }

  async withAgentAdministration<T>(
    slug: string,
    expectedProjectId: string,
    expectedActorId: string,
    authority: ProjectMembershipAuthority,
    operation: (scope: ProjectMembershipScope) => Promise<T>,
    /** `view` only for an operation that decides its own authority (#6397). */
    action: 'manage-members' | 'view' = 'manage-members',
  ): Promise<T> {
    const actor = await authority.current();
    if (actor.principal.id !== expectedActorId)
      throw new ProjectMembershipRefusal('forbidden');
    const scope = this.members.scopeForMember(slug, actor.principal, action);
    if (scope.localProjectId !== expectedProjectId)
      throw new ProjectMembershipRefusal('conflict');
    return this.withProject(slug, scope, async () => {
      const current = await this.currentActor(authority, expectedActorId);
      this.members.require(scope, current.principal, action);
      return operation(scope);
    });
  }

  /**
   * What a forbidden `administration` read may tell its caller. The caller
   * must be human and pass the current enable admission callback immediately
   * before the synchronous sharing-state read. Others get `undisclosed`.
   */
  async accessRefusal(
    slug: string,
    authority: ProjectMembershipAuthority,
    mayEnableRoute: (operator: boolean) => boolean,
  ): Promise<ProjectAccessRefusalDetails> {
    const undisclosed = { sharing: 'undisclosed', canEnable: false } as const;
    let operator = false;
    try {
      await authority.operator();
      operator = true;
    } catch (error) {
      if (!(error instanceof ProjectMembershipRefusal)) throw error;
    }
    try {
      if ((await authority.current()).principal.kind !== 'human')
        return undisclosed;
    } catch (error) {
      if (error instanceof ProjectMembershipRefusal) return undisclosed;
      throw error;
    }
    if (!mayEnableRoute(operator)) return undisclosed;
    return this.members.isSharedSlug(slug)
      ? { sharing: 'on', canEnable: false }
      : { sharing: 'off', canEnable: true };
  }

  async administration(slug: string, authority: ProjectMembershipAuthority) {
    const actor = await authority.current();
    // Authorization precedes reading any Project files or metadata.
    const scope = this.members.scopeForMember(
      slug,
      actor.principal,
      'manage-members',
    );
    return this.withProject(slug, scope, async () =>
      this.members.administration(
        scope,
        (await this.currentActor(authority, actor.principal.id)).principal,
      ),
    );
  }

  async readableProjectScopes(
    authority: ProjectMembershipAuthority,
  ): Promise<readonly ProjectMembershipScope[]> {
    const actor = await authority.current();
    const scopes = this.members.readableProjectScopes(actor.principal);
    const current = await this.currentActor(authority, actor.principal.id);
    const currentScopes = this.members.readableProjectScopes(current.principal);
    const admitted: ProjectMembershipScope[] = [];
    for (const scope of scopes) {
      if (
        !currentScopes.some(
          (candidate) =>
            candidate.localProjectId === scope.localProjectId &&
            candidate.portableProjectId === scope.portableProjectId &&
            candidate.localProjectSlug === scope.localProjectSlug,
        )
      )
        continue;
      try {
        await this.withProject(scope.localProjectSlug, scope, async () => {
          const live = await this.currentActor(authority, actor.principal.id);
          this.members.require(scope, live.principal, 'view');
        });
        admitted.push(scope);
      } catch (error) {
        // A Project deleted just now can still have its members on record.
        if (
          !(error instanceof ProjectMembershipRefusal) &&
          !(error instanceof ProjectNotFoundError)
        )
          throw error;
      }
    }
    const final = await this.currentActor(authority, actor.principal.id);
    const finalScopes = this.members.readableProjectScopes(final.principal);
    return admitted.filter((admittedScope) =>
      finalScopes.some(
        (scope) =>
          scope.localProjectId === admittedScope.localProjectId &&
          scope.portableProjectId === admittedScope.portableProjectId &&
          scope.localProjectSlug === admittedScope.localProjectSlug,
      ),
    );
  }

  async readableProjectAdmissions(
    authority: ProjectMembershipAuthority,
  ): Promise<
    readonly { scope: ProjectMembershipScope; member: ProjectMemberView }[]
  > {
    const admittedScopes = await this.readableProjectScopes(authority);
    const actor = await authority.current();
    return this.members
      .readableProjectAdmissions(actor.principal)
      .filter(({ scope }) =>
        admittedScopes.some(
          (admitted) =>
            admitted.localProjectId === scope.localProjectId &&
            admitted.portableProjectId === scope.portableProjectId &&
            admitted.localProjectSlug === scope.localProjectSlug,
        ),
      );
  }

  /**
   * Admissions of a principal Station resolved itself: a verified agent
   * session's recorded owner (browser tools, #90 D5). The caller vouches for
   * the id; this never authenticates anyone.
   */
  admissionsForResolvedPrincipal(
    principalId: string,
  ): readonly { scope: ProjectMembershipScope; member: ProjectMemberView }[] {
    return this.members.readableProjectAdmissionsForPrincipalId(principalId);
  }

  /** Resolve both assignments against the current local Project and its portable identity. */
  assignedReviewTeam(
    project: { id: string; slug: string },
    team: {
      portableProjectId: string;
      owner: { principalId: string; revision: number };
      reviewer: { principalId: string; revision: number };
    },
  ) {
    const manifest = this.manifests.readRecord(project.slug);
    if (
      !manifest ||
      parseProjectPortableIdentity(manifest).id !== team.portableProjectId
    )
      return undefined;
    const scope = {
      stationId: this.stationId,
      localProjectId: project.id,
      localProjectSlug: project.slug,
      portableProjectId: team.portableProjectId,
    };
    const owner = this.members.assignedHuman(
      scope,
      team.owner.principalId,
      team.owner.revision,
      'execute',
    );
    const reviewer = this.members.assignedHuman(
      scope,
      team.reviewer.principalId,
      team.reviewer.revision,
      'approve',
    );
    return owner && reviewer ? { owner, reviewer } : undefined;
  }

  /** See the store. */
  everShared(isOwner: (principalId: string) => boolean): boolean {
    return this.members.everShared(isOwner);
  }

  /** RD-2 startup migration only; see the store. */
  activeMemberPrincipalIds(): string[] {
    return this.members.activeMemberPrincipalIds();
  }

  /** Only inside an operation the caller was admitted to on this exact scope. */
  viewingMembers(scope: ProjectMembershipScope) {
    return this.members.viewingMembers(scope);
  }

  /** Discloses names: only for a caller admitted to administer the Project. */
  peopleHolding(localProjectId: string, action: ProjectMemberAction) {
    return this.members.peopleHolding(localProjectId, action);
  }

  /** Only for attribution after the caller has authorized this exact scope. */
  memberDisplayName(
    scope: ProjectMembershipScope,
    principalId: string,
  ): string | undefined {
    return this.members.memberDisplayName(scope, principalId);
  }

  /** The name of somebody who is in the Project now, not of who has left. */
  activeMemberName(
    scope: ProjectMembershipScope,
    principalId: string,
  ): string | undefined {
    return this.members.activeMemberName(scope, principalId);
  }

  async requireProjectRead(
    slug: string,
    authority: ProjectMembershipAuthority,
  ): Promise<ProjectMembershipScope> {
    const actor = await authority.current();
    const scope = this.members.scopeForMember(slug, actor.principal, 'view');
    await this.requireProjectScopeRead(scope, authority, actor.principal.id);
    return scope;
  }

  async requireProjectScopeRead(
    scope: ProjectMembershipScope,
    authority: ProjectMembershipAuthority,
    expectedPrincipalId?: string,
  ): Promise<void> {
    const actor = await authority.current();
    if (expectedPrincipalId && actor.principal.id !== expectedPrincipalId)
      throw new ProjectMembershipRefusal('forbidden');
    this.members.require(scope, actor.principal, 'view');
    await this.withProject(scope.localProjectSlug, scope, async () => {
      const current = await this.currentActor(authority, actor.principal.id);
      this.members.require(scope, current.principal, 'view');
    });
  }

  /** Execute a scoped domain operation while the Project incarnation is leased. */
  async withProjectAction<T>(
    scope: ProjectMembershipScope,
    action: ProjectMemberAction,
    authority: ProjectMembershipAuthority,
    expectedActorId: string,
    operation: (actor: ProjectMembershipActor, assertCurrent: () => void) => T,
    current: () => boolean,
  ): Promise<T> {
    const captured = structuredClone(scope);
    const initial = await this.currentActor(authority, expectedActorId);
    this.members.require(captured, initial.principal, action);
    return this.withProject(captured.localProjectSlug, captured, async () => {
      const actor = await this.currentActor(authority, expectedActorId);
      const assertCurrent = () => {
        if (!current()) throw new ProjectMembershipRefusal('forbidden');
        this.members.require(captured, actor.principal, action);
      };
      assertCurrent();
      return operation(actor, assertCurrent);
    });
  }

  /**
   * Re-authorize a delayed response or stream item, without retaining a lease.
   * Throws when access could not be checked, which is not a refusal.
   */
  async currentActionAdmission(
    scope: ProjectMembershipScope,
    action: ProjectMemberAction,
    authority: ProjectMembershipAuthority,
    expectedActorId: string,
    current: () => boolean,
  ): Promise<boolean> {
    try {
      await this.withProjectAction(
        scope,
        action,
        authority,
        expectedActorId,
        (_actor, assertCurrent) => assertCurrent(),
        current,
      );
      return true;
    } catch (error) {
      if (
        error instanceof ProjectMembershipRefusal &&
        error.code !== 'unavailable'
      )
        return false;
      throw error;
    }
  }

  async invite(
    scope: ProjectMembershipScope,
    input: {
      email: string | null;
      role: Exclude<ProjectMemberRole, 'owner'>;
      expiresAt: string;
    },
    authority: ProjectMembershipAuthority,
    intent?: ProjectMembershipMutationIntent,
  ) {
    const capturedScope = structuredClone(scope);
    const capturedInput = structuredClone(input);
    const capturedIntent = structuredClone(intent ?? {});
    return this.withManagement(
      capturedScope,
      authority,
      (actor) =>
        this.members.invite(capturedScope, actor.principal, capturedInput),
      capturedIntent,
    );
  }

  async mayRegister(input: {
    invitation: string;
    email?: string;
  }): Promise<boolean> {
    if (!this.members.mayRegister(input.invitation, input.email)) return false;
    const scope = this.members.invitationScope(input.invitation);
    try {
      return await this.withProject(scope.localProjectSlug, scope, async () =>
        this.members.mayRegister(input.invitation, input.email),
      );
    } catch (error) {
      if (
        (error instanceof ProjectMembershipRefusal &&
          error.code === 'conflict') ||
        error instanceof FileStorageConflictError ||
        error instanceof FileStorageNotFoundError
      )
        return false;
      throw error;
    }
  }

  async accept(token: string, authority: ProjectMembershipAuthority) {
    const initial = await authority.current();
    if (
      !this.members.mayRegister(token) &&
      !initial.verifiedEmails.some((email) =>
        this.members.mayRegister(token, email),
      )
    )
      throw new ProjectMembershipRefusal('invitation_invalid');
    const scope = this.members.invitationScope(token);
    return this.withProject(
      scope.localProjectSlug,
      scope,
      async (_scope, projectName) => {
        const actor = await this.currentActor(authority, initial.principal.id);
        const accepted = this.members.accept(
          token,
          actor.principal,
          actor.verifiedEmails,
          this.channelHeads(scope),
        );
        this.emitChange(
          scope.localProjectId,
          actor.principal.id,
          accepted.revision,
        );
        for (const listener of [...this.joinListeners]) {
          try {
            listener({
              scope: accepted.scope,
              projectName,
              member: actor.principal,
              invitedBy: accepted.invitation.invitedBy,
              invitationId: accepted.invitation.id,
              ownerIds: accepted.ownerIds,
            });
          } catch {
            /* A listener cannot undo a committed entry. */
          }
        }
        return accepted.scope;
      },
    );
  }

  async previewInvitation(token: string): Promise<ProjectInvitationPreview> {
    const { scope } = this.members.invitationPreview(token);
    return this.withProject(
      scope.localProjectSlug,
      scope,
      async (_scope, projectName) => {
        const { invitation } = this.members.invitationPreview(token);
        return {
          projectName,
          inviterName: invitation.invitedBy.display,
          role: invitation.role,
          actions: invitation.actions,
          expiresAt: invitation.expiresAt,
          recipientEmail: invitation.recipientEmail,
        };
      },
    );
  }

  async changeMember(
    scope: ProjectMembershipScope,
    targetId: string,
    revision: number,
    change: {
      role: Exclude<ProjectMemberRole, 'owner'>;
      status: 'active' | 'revoked';
      cancelInvitations?: boolean;
    },
    authority: ProjectMembershipAuthority,
    intent?: ProjectMembershipMutationIntent,
  ) {
    const capturedScope = structuredClone(scope);
    const capturedChange = structuredClone(change);
    const capturedIntent = structuredClone(intent ?? {});
    return this.withManagement(
      capturedScope,
      authority,
      (actor) => {
        this.members.changeMember(
          capturedScope,
          actor.principal,
          targetId,
          revision,
          capturedChange,
          this.channelHeads(capturedScope),
        );
        this.emitChange(capturedScope.localProjectId, targetId, revision + 1);
        return { changed: true as const };
      },
      capturedIntent,
    );
  }

  async transferOwnership(
    scope: ProjectMembershipScope,
    recipientId: string,
    authority: ProjectMembershipAuthority,
    intent?: ProjectMembershipMutationIntent,
  ) {
    const capturedScope = structuredClone(scope);
    const capturedIntent = structuredClone(intent ?? {});
    return this.withManagement(
      capturedScope,
      authority,
      (actor) => {
        const changes = this.members.transferOwnership(
          capturedScope,
          actor.principal,
          recipientId,
        );
        for (const change of changes)
          this.emitChange(
            capturedScope.localProjectId,
            change.principalId,
            change.revision,
          );
        return { changed: true as const };
      },
      capturedIntent,
    );
  }

  async revokeInvitation(
    scope: ProjectMembershipScope,
    invitationId: string,
    authority: ProjectMembershipAuthority,
    intent?: ProjectMembershipMutationIntent,
  ) {
    const capturedScope = structuredClone(scope);
    const capturedIntent = structuredClone(intent ?? {});
    return this.withManagement(
      capturedScope,
      authority,
      (actor) => {
        this.members.revokeInvitation(
          capturedScope,
          actor.principal,
          invitationId,
        );
        return { changed: true as const };
      },
      capturedIntent,
    );
  }

  /**
   * Fresh delivery check for token-bearing and admin-view payloads (the
   * `GET .../access` administration view, the `POST .../invitations`
   * `{ invitation, token }` response). Compares the captured actor id and
   * the exact captured Project scope against CURRENT management authority:
   * the same principal must still hold `manage-members` on the unchanged
   * Project incarnation at release time, not just at mutation time. An
   * invitation created before its inviter's revocation therefore never has
   * its token released afterwards.
   *
   * Short fresh reads only — never a mutex held through response
   * consumption, never a retry of the already-committed effect. Returns
   * false (the transport answers causeless `Project not found`) instead of
   * throwing for deliberate authorization outcomes.
   */
  async currentManagementAdmission(
    scope: ProjectMembershipScope,
    authority: ProjectMembershipAuthority,
    expectedPrincipalId: string,
  ): Promise<boolean> {
    try {
      const actor = await authority.current();
      if (actor.principal.id !== expectedPrincipalId) return false;
      this.members.require(scope, actor.principal, 'manage-members');
      await this.withProject(scope.localProjectSlug, scope, async () => {
        const live = await this.currentActor(authority, expectedPrincipalId);
        this.members.require(scope, live.principal, 'manage-members');
      });
      return true;
    } catch (error) {
      if (error instanceof ProjectMembershipRefusal) return false;
      throw error;
    }
  }

  /**
   * Fresh delivery check for contentless `{ changed: true }`
   * acknowledgements (`members`, `invitations/:id/revoke`, `transfer`).
   * An authorized self-demotion or self-revocation commits an effect that
   * removes the actor's own `manage-members` permission, so re-requiring
   * that permission after the effect would falsely report the committed
   * change as uncommitted. This check retains the current
   * credential/actor comparison (the principal id must be unchanged) and
   * the exact-scope incarnation comparison (a same-slug replacement still
   * refuses), without requiring the old permission and without leaking
   * protected content — the payload carries no member or token data.
   *
   * Same transport contract as above: short fresh reads, no retry, no held
   * mutex; deliberate refusals answer false.
   */
  async currentScopeAdmission(
    scope: ProjectMembershipScope,
    authority: ProjectMembershipAuthority,
    expectedPrincipalId: string,
  ): Promise<boolean> {
    try {
      const actor = await authority.current();
      if (actor.principal.id !== expectedPrincipalId) return false;
      await this.withProject(scope.localProjectSlug, scope, async () => {
        await this.currentActor(authority, expectedPrincipalId);
      });
      return true;
    } catch (error) {
      if (error instanceof ProjectMembershipRefusal) return false;
      throw error;
    }
  }

  private async currentActor(
    authority: ProjectMembershipAuthority,
    expectedId: string,
  ) {
    const actor = await authority.current();
    if (actor.principal.id !== expectedId)
      throw new ProjectMembershipRefusal('forbidden');
    return actor;
  }

  private async withManagement<T>(
    scope: ProjectMembershipScope,
    authority: ProjectMembershipAuthority,
    operation: (actor: ProjectMembershipActor) => T,
    intent?: ProjectMembershipMutationIntent,
  ): Promise<T> {
    const actor = await authority.current();
    if (
      intent?.expectedActorId !== undefined &&
      actor.principal.id !== intent.expectedActorId
    )
      throw new ProjectMembershipRefusal('forbidden');
    this.members.require(scope, actor.principal, 'manage-members');
    return this.withProject(scope.localProjectSlug, scope, async () =>
      operation(await this.currentActor(authority, actor.principal.id)),
    );
  }

  private async withProject<T>(
    slug: string,
    expected: ProjectMembershipScope | undefined,
    operation: (
      scope: ProjectMembershipScope,
      projectName: string,
    ) => Promise<T>,
    prepare?: (localId: string) => Promise<void>,
  ): Promise<T> {
    assertSafeLayoutPathSegment('project slug', slug);
    const revision = this.storage.projectRevision(slug);
    if (!revision.withCurrentRead)
      throw new ProjectMembershipRefusal('unavailable');
    const result = await revision.withCurrentRead(async (project) => {
      try {
        let manifest = this.manifests.readRecord(slug);
        if (!manifest && prepare) {
          await prepare(project.id);
          const prepared =
            await this.manifests.completeProjectManifest?.(project);
          if (!prepared || prepared.outcome === 'unavailable')
            throw new ProjectMembershipRefusal(
              'unavailable',
              prepared?.obstacle,
            );
          manifest = this.manifests.readRecord(slug);
        }
        if (!manifest) throw new ProjectMembershipRefusal('conflict');
        const identity = parseProjectPortableIdentity(manifest);
        const scope: ProjectMembershipScope = {
          stationId: this.stationId,
          localProjectId: project.id,
          localProjectSlug: project.slug,
          portableProjectId: identity.id,
        };
        if (
          expected &&
          (expected.stationId !== scope.stationId ||
            expected.localProjectId !== scope.localProjectId ||
            expected.localProjectSlug !== scope.localProjectSlug ||
            expected.portableProjectId !== scope.portableProjectId)
        )
          throw new ProjectMembershipRefusal('conflict');
        return {
          ok: true as const,
          value: await operation(scope, project.name),
        };
      } catch (error) {
        // The file transaction owner wraps unexpected callback errors as
        // storage failures. Preserve deliberate authorization outcomes as data
        // through that boundary, then throw only after releasing its guard.
        if (error instanceof ProjectMembershipRefusal)
          return { ok: false as const, error };
        throw error;
      }
    });
    if (!result.ok) throw result.error;
    return result.value;
  }
}
