import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  isPrincipalRef,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import {
  GRANTABLE_PROJECT_ROLES,
  PROJECT_MEMBER_ROLES,
  PROJECT_MEMBERSHIP_VERSION,
  type ProjectAccessAdministrationView,
  type ProjectInvitationView,
  type ProjectMemberAction,
  type ProjectMemberRole,
  type ProjectMembershipScope,
  type ProjectMemberView,
} from '@kontourai/station-contracts/project-membership';
import type { ProjectSetupObstacle } from '@kontourai/station-contracts/project-setup';
import { z } from 'zod/v3';
import {
  eraseRows,
  overwriteDeletedText,
  tableExists,
} from '../../utils/erase-rows.js';
import { isDeploymentAccountPrincipalId } from '../identity/deployment-authentication-service.js';
import {
  type ChannelHead,
  PROJECT_MEMBER_JOINS,
  recordJoined,
  recordLeft,
  recordUnknownJoins,
} from './project-member-joins.js';

export class ProjectMembershipRefusal extends Error {
  constructor(
    readonly code:
      | 'forbidden'
      | 'conflict'
      | 'invitation_invalid'
      /** The invitation was good until its Project was deleted. */
      | 'project_gone'
      | 'unavailable',
    /** Sharing needs the Project's identity, and this is in its way. */
    readonly obstacle?: ProjectSetupObstacle,
  ) {
    super(`Project access ${code}.`);
  }
}
const principalSchema = z.custom<PrincipalRef>(isPrincipalRef);
const roleSchema = z.enum([...GRANTABLE_PROJECT_ROLES, 'owner']);
const memberSchema = z
  .object({
    principal: principalSchema,
    role: roleSchema,
    status: z.enum(['active', 'revoked']),
    revision: z.number().int().positive(),
    grantedBy: principalSchema,
    updatedAt: z.string().datetime(),
  })
  .strict();
const invitationSchema = z
  .object({
    id: z.string().min(1),
    recipientEmail: z.string().email().nullable(),
    role: z.enum(GRANTABLE_PROJECT_ROLES),
    invitedBy: principalSchema,
    status: z.enum(['pending', 'accepted', 'revoked']),
    expiresAt: z.string().datetime(),
    createdAt: z.string().datetime(),
  })
  .strict();
type MemberRecord = z.infer<typeof memberSchema>;
type InvitationRecord = z.infer<typeof invitationSchema>;
/** Damaged stays removable: it must not hold up a deletion. */
function safeJson(value: unknown): unknown {
  try {
    return JSON.parse(String(value));
  } catch {
    return undefined;
  }
}
const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/** One authoritative Station's membership/invitation transactions, independent of device or compute grants. */
export class ProjectMembershipStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly stationId: string,
    private readonly now: () => number = Date.now,
  ) {
    if (!stationId.trim()) throw new ProjectMembershipRefusal('unavailable');
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    // Edited and deleted text is overwritten, so that deleting is final.
    overwriteDeletedText(db);
    this.transaction(() => {
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('project_access_authority', 'shared_projects', 'project_members', 'project_invitations')",
        )
        .all();
      if (tables.length > 0) {
        if (tables.length !== 4)
          throw new ProjectMembershipRefusal('unavailable');
        const authority = db
          .prepare(
            'SELECT station_id, version FROM project_access_authority WHERE singleton=1',
          )
          .get();
        if (
          authority?.station_id !== stationId ||
          authority.version !== PROJECT_MEMBERSHIP_VERSION
        )
          throw new ProjectMembershipRefusal('unavailable');
        db.exec(PROJECT_MEMBER_JOINS);
        recordUnknownJoins(db);
        return;
      }
      db.exec(`CREATE TABLE project_access_authority (singleton INTEGER PRIMARY KEY CHECK(singleton=1), station_id TEXT NOT NULL, version TEXT NOT NULL) STRICT;
        CREATE TABLE shared_projects (local_id TEXT PRIMARY KEY, portable_id TEXT NOT NULL, local_slug TEXT NOT NULL UNIQUE) STRICT;
        CREATE TABLE project_members (project_id TEXT NOT NULL REFERENCES shared_projects(local_id), principal_id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(project_id, principal_id)) STRICT;
        CREATE TABLE project_invitations (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES shared_projects(local_id), token_hash TEXT NOT NULL UNIQUE, record TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO project_access_authority VALUES (1, ?, ?)').run(
        stationId,
        PROJECT_MEMBERSHIP_VERSION,
      );
      db.exec(PROJECT_MEMBER_JOINS);
    });
    // Only a link's fingerprint and its end: no name, address or Project.
    db.exec(
      'CREATE TABLE IF NOT EXISTS ended_project_invitations (token_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL) STRICT',
    );
  }

  /**
   * Everybody who ever was a member of this Project, whether or not they still
   * are and whether or not the Project still exists. It answers no question
   * about access.
   */
  everMembers(localProjectId: string): string[] {
    return this.db
      .prepare(
        'SELECT principal_id FROM project_members WHERE project_id=? ORDER BY principal_id',
      )
      .all(localProjectId)
      .map((row) => String(row.principal_id));
  }
  /**
   * How many people besides `ownerId` lose this Project with it. Membership
   * lets in accounts only: the Station's owner is a member too, under any of
   * their own devices, and needs no membership.
   */
  countMembers(localProjectId: string, ownerId: string): number {
    return this.db
      .prepare('SELECT record FROM project_members WHERE project_id=?')
      .all(localProjectId)
      .map((row) => this.parseMember(row.record))
      .filter(
        ({ status, principal }) =>
          status === 'active' &&
          principal.id !== ownerId &&
          isDeploymentAccountPrincipalId(principal.id),
      ).length;
  }
  /** A revoked member may still have a copy of the original identity. */
  heldByOthers(
    localProjectId: string,
    ownerId: string,
  ): 'people' | 'tasks' | undefined {
    if (
      this.everMembers(localProjectId).some(
        (id) => id !== ownerId && isDeploymentAccountPrincipalId(id),
      )
    )
      return 'people';
    if (
      this.invitationRecords({ localProjectId }).some(
        (invitation) => this.invitationView(invitation).status === 'pending',
      )
    )
      return 'people';
    if (!tableExists(this.db, 'project_shared_tasks')) return undefined;
    return this.db
      .prepare(
        'SELECT 1 FROM project_shared_tasks WHERE local_project_id=? LIMIT 1',
      )
      .get(localProjectId)
      ? 'tasks'
      : undefined;
  }
  /**
   * Removes a deleted Project's invitations, members and shared Tasks. An open
   * invitation keeps its fingerprint until it would have run out, so that
   * whoever opens it learns that the Project is gone, and nothing else. The slug
   * is free again: a new Project of that name has another id, so nobody who was
   * let into the old one is let into it.
   */
  deleteProject(localProjectId: string): boolean {
    return eraseRows(this.db, () => {
      const now = new Date(this.now()).toISOString();
      this.db
        .prepare('DELETE FROM ended_project_invitations WHERE expires_at<=?')
        .run(now);
      for (const row of this.db
        .prepare(
          'SELECT token_hash, record FROM project_invitations WHERE project_id=?',
        )
        .all(localProjectId)) {
        const { data: invitation } = invitationSchema.safeParse(
          safeJson(row.record),
        );
        if (invitation?.status === 'pending' && invitation.expiresAt > now)
          this.db
            .prepare(
              'INSERT OR REPLACE INTO ended_project_invitations VALUES (?, ?)',
            )
            .run(String(row.token_hash), invitation.expiresAt);
      }
      if (tableExists(this.db, 'project_shared_tasks'))
        this.db
          .prepare('DELETE FROM project_shared_tasks WHERE local_project_id=?')
          .run(localProjectId);
      // Both refer to the shared Project, so it goes last.
      for (const table of ['project_invitations', 'project_members'])
        this.db
          .prepare(`DELETE FROM ${table} WHERE project_id=?`)
          .run(localProjectId);
      this.db
        .prepare('DELETE FROM shared_projects WHERE local_id=?')
        .run(localProjectId);
    });
  }

  /** Caller must hold current Project revision and independently verified operator bootstrap authority. */
  enable(
    scope: ProjectMembershipScope,
    owner: PrincipalRef,
  ): number | undefined {
    this.assertScopeStation(scope);
    if (!isPrincipalRef(owner) || owner.kind !== 'human')
      throw new ProjectMembershipRefusal('forbidden');
    return this.transaction(() => {
      const existing = this.db
        .prepare(
          'SELECT portable_id, local_slug FROM shared_projects WHERE local_id=?',
        )
        .get(scope.localProjectId);
      if (existing) {
        this.assertScope(scope);
        this.require(scope, owner, 'manage-members');
        return;
      }
      this.db
        .prepare('INSERT INTO shared_projects VALUES (?, ?, ?)')
        .run(
          scope.localProjectId,
          scope.portableProjectId,
          scope.localProjectSlug,
        );
      return this.putMember(scope, owner, 'owner', 'active', owner, 'beginning')
        .revision;
    });
  }

  require(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
    action: ProjectMemberAction,
  ): ProjectMemberView {
    if (!isPrincipalRef(actor)) throw new ProjectMembershipRefusal('forbidden');
    this.assertScope(scope);
    const member = this.member(scope, actor.id);
    if (
      !isPrincipalRef(actor) ||
      !member ||
      member.status !== 'active' ||
      !this.actions(member.role).includes(action)
    )
      throw new ProjectMembershipRefusal('forbidden');
    return { ...member, actions: this.actions(member.role) };
  }

  /** Check an assignment in a stored policy. This never authenticates a caller. */
  assignedHuman(
    scope: ProjectMembershipScope,
    principalId: string,
    revision: number,
    action: ProjectMemberAction,
  ) {
    this.assertScope(scope);
    const member = this.member(scope, principalId);
    if (
      member?.status === 'active' &&
      member.principal.kind === 'human' &&
      member.revision === revision &&
      this.actions(member.role).includes(action)
    )
      return member.principal;
    return undefined;
  }

  /** Historical attribution within an already-authorized Project scope. */
  memberDisplayName(
    scope: ProjectMembershipScope,
    principalId: string,
  ): string | undefined {
    this.assertScope(scope);
    return this.member(scope, principalId)?.principal.display;
  }

  activeMemberName(
    scope: ProjectMembershipScope,
    principalId: string,
  ): string | undefined {
    this.assertScope(scope);
    const member = this.member(scope, principalId);
    return member?.status === 'active' ? member.principal.display : undefined;
  }

  administration(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
  ): ProjectAccessAdministrationView {
    return this.transaction(() => {
      this.require(scope, actor, 'manage-members');
      const members = this.memberRecords(scope);
      const invitations = this.invitationRecords(scope);
      return {
        version: PROJECT_MEMBERSHIP_VERSION,
        actingPrincipal: structuredClone(actor),
        scope: structuredClone(scope),
        members: members.map((member) => ({
          ...member,
          actions: this.actions(member.role),
        })),
        invitations: invitations.map((invitation) =>
          this.invitationView(invitation),
        ),
      };
    });
  }

  invite(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
    input: {
      email: string | null;
      role: Exclude<ProjectMemberRole, 'owner'>;
      expiresAt: string;
    },
  ): { invitation: ProjectInvitationView; token: string } {
    const email =
      input.email === null ? null : input.email.trim().toLowerCase();
    if (
      (email !== null &&
        (!z.string().email().safeParse(email).success || email.length > 320)) ||
      !GRANTABLE_PROJECT_ROLES.includes(input.role)
    )
      throw new ProjectMembershipRefusal('invitation_invalid');
    const expiry = Date.parse(input.expiresAt);
    if (
      !Number.isFinite(expiry) ||
      expiry <= this.now() ||
      expiry > this.now() + 7 * 86400_000
    )
      throw new ProjectMembershipRefusal('invitation_invalid');
    return this.transaction(() => {
      this.requireGrant(scope, actor, input.role);
      const token = randomBytes(32).toString('base64url');
      const invitation: InvitationRecord = {
        id: randomUUID(),
        recipientEmail: email,
        role: input.role,
        invitedBy: structuredClone(actor),
        status: 'pending',
        expiresAt: new Date(expiry).toISOString(),
        // Always later than every removal, so a new invitation works again
        // even where the clock was set back in between.
        createdAt: new Date(
          Math.max(
            this.now(),
            ...this.memberRecords(scope)
              .filter((member) => member.status === 'revoked')
              .map((member) => Date.parse(member.updatedAt) + 1),
          ),
        ).toISOString(),
      };
      this.db
        .prepare('INSERT INTO project_invitations VALUES (?, ?, ?, ?)')
        .run(
          invitation.id,
          scope.localProjectId,
          digest(token),
          JSON.stringify(invitation),
        );
      return { invitation: this.invitationView(invitation), token };
    });
  }

  /** Whether the Project at `slug` has been shared. Discloses sharing state: authorize the caller first. */
  isSharedSlug(slug: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM shared_projects WHERE local_slug=?')
        .get(slug) !== undefined
    );
  }

  scopeForMember(
    slug: string,
    actor: PrincipalRef,
    action: ProjectMemberAction,
  ): ProjectMembershipScope {
    const row = this.db
      .prepare(
        'SELECT local_id, portable_id FROM shared_projects WHERE local_slug=?',
      )
      .get(slug);
    if (
      !row ||
      typeof row.local_id !== 'string' ||
      typeof row.portable_id !== 'string'
    )
      throw new ProjectMembershipRefusal('forbidden');
    const scope = {
      stationId: this.stationId,
      localProjectId: row.local_id,
      portableProjectId: row.portable_id,
      localProjectSlug: slug,
    };
    this.require(scope, actor, action);
    return scope;
  }

  readableProjectScopes(actor: PrincipalRef): ProjectMembershipScope[] {
    return this.readableProjectAdmissions(actor).map(({ scope }) => scope);
  }

  readableProjectAdmissions(actor: PrincipalRef): Array<{
    scope: ProjectMembershipScope;
    member: ProjectMemberView;
  }> {
    if (!isPrincipalRef(actor)) throw new ProjectMembershipRefusal('forbidden');
    return this.readableProjectAdmissionsForPrincipalId(actor.id);
  }

  /**
   * The same admissions, keyed on a principal id Station resolved itself
   * (a verified agent session's recorded owner, #90 D5). Never an id from
   * request input: there is no authenticated actor to compare it with here.
   */
  readableProjectAdmissionsForPrincipalId(principalId: string): Array<{
    scope: ProjectMembershipScope;
    member: ProjectMemberView;
  }> {
    if (typeof principalId !== 'string' || principalId.length === 0)
      throw new ProjectMembershipRefusal('forbidden');
    return this.db
      .prepare(
        'SELECT shared_projects.local_id, shared_projects.portable_id, shared_projects.local_slug, project_members.record FROM shared_projects JOIN project_members ON project_members.project_id=shared_projects.local_id WHERE project_members.principal_id=? ORDER BY shared_projects.local_slug',
      )
      .all(principalId)
      .flatMap((row) => {
        if (
          typeof row.local_id !== 'string' ||
          typeof row.portable_id !== 'string' ||
          typeof row.local_slug !== 'string'
        )
          throw new ProjectMembershipRefusal('unavailable');
        const member = this.parseMember(row.record);
        return member.status === 'active' &&
          this.actions(member.role).includes('view')
          ? [
              {
                scope: {
                  stationId: this.stationId,
                  localProjectId: row.local_id,
                  portableProjectId: row.portable_id,
                  localProjectSlug: row.local_slug,
                },
                member: { ...member, actions: this.actions(member.role) },
              },
            ]
          : [];
      });
  }

  /**
   * Active members who may view this exact Project incarnation, in principal
   * order (#4799). Discloses the roster: call only inside an admitted
   * operation on this scope. A Project that was never shared has none.
   */
  viewingMembers(scope: ProjectMembershipScope): PrincipalRef[] {
    const shared = this.db
      .prepare(
        'SELECT portable_id, local_slug FROM shared_projects WHERE local_id=?',
      )
      .get(scope.localProjectId);
    if (!shared) return [];
    this.assertScope(scope);
    return this.db
      .prepare(
        'SELECT record FROM project_members WHERE project_id=? ORDER BY principal_id',
      )
      .all(scope.localProjectId)
      .map((row) => this.parseMember(row.record))
      .filter(
        (member) =>
          member.status === 'active' &&
          this.actions(member.role).includes('view'),
      )
      .map((member) => structuredClone(member.principal));
  }

  /**
   * Every principal holding an active membership in any Project. For the RD-2
   * startup migration's "does this Station have another person" count only;
   * discloses rosters, so never return it to a caller.
   */
  activeMemberPrincipalIds(): string[] {
    const ids = new Set<string>();
    for (const row of this.db
      .prepare('SELECT record FROM project_members')
      .all()) {
      const member = this.parseMember(row.record);
      if (member.status === 'active') ids.add(member.principal.id);
    }
    return [...ids];
  }

  /**
   * Whether any Project was ever shared with somebody other than `owner`:
   * members who were removed and every invitation count. For telling whether
   * the owner has always been alone here.
   */
  everShared(isOwner: (principalId: string) => boolean): boolean {
    if (this.db.prepare('SELECT 1 FROM project_invitations LIMIT 1').get())
      return true;
    return (
      this.db
        .prepare('SELECT principal_id FROM project_members')
        .all() as Array<{ principal_id: string }>
    ).some(({ principal_id }) => !isOwner(principal_id));
  }

  /**
   * Active people who hold `action` in this local Project, for choices Station
   * offers an already admitted administrator.
   */
  peopleHolding(
    localProjectId: string,
    action: ProjectMemberAction,
  ): ProjectMemberView[] {
    return this.db
      .prepare(
        'SELECT record FROM project_members WHERE project_id=? ORDER BY principal_id',
      )
      .all(localProjectId)
      .map((row) => this.parseMember(row.record))
      .filter(
        (member) =>
          member.status === 'active' &&
          member.principal.kind === 'human' &&
          this.actions(member.role).includes(action),
      )
      .map((member) => ({ ...member, actions: this.actions(member.role) }));
  }

  invitationScope(token: string): ProjectMembershipScope {
    const { scope, invitation } = this.pendingInvitation(token);
    this.requireGrant(scope, invitation.invitedBy, invitation.role);
    return scope;
  }

  invitationPreview(token: string) {
    return this.transaction(() => {
      const { scope, invitation } = this.pendingInvitation(token);
      this.requireGrant(scope, invitation.invitedBy, invitation.role);
      return { scope, invitation: this.invitationView(invitation) };
    });
  }

  /** Eligibility for account enrollment; does not consume the invitation or grant membership. */
  mayRegister(token: string, email?: string): boolean {
    try {
      return this.transaction(() => {
        const { scope, invitation } = this.pendingInvitation(token);
        this.requireGrant(scope, invitation.invitedBy, invitation.role);
        return (
          invitation.recipientEmail === null ||
          invitation.recipientEmail === email?.trim().toLowerCase()
        );
      });
    } catch (error) {
      if (
        error instanceof ProjectMembershipRefusal &&
        error.code !== 'unavailable'
      )
        return false;
      throw error;
    }
  }

  /** Verified contacts come only from the authentication owner, never the acceptance JSON. */
  accept(
    token: string,
    actor: PrincipalRef,
    verifiedEmails: readonly string[],
    /** The Project's channels now, when they can be read. */
    channels?: readonly ChannelHead[],
  ): {
    scope: ProjectMembershipScope;
    revision: number;
    invitation: ProjectInvitationView;
    ownerIds: string[];
  } {
    if (!isPrincipalRef(actor) || actor.kind !== 'human')
      throw new ProjectMembershipRefusal('forbidden');
    return this.transaction(() => {
      const { scope, invitation } = this.pendingInvitation(token);
      if (
        invitation.recipientEmail !== null &&
        !verifiedEmails.some(
          (email) => email.trim().toLowerCase() === invitation.recipientEmail,
        )
      )
        throw new ProjectMembershipRefusal('invitation_invalid');
      this.requireGrant(scope, invitation.invitedBy, invitation.role);
      const existing = this.member(scope, actor.id);
      if (existing?.status === 'active')
        throw new ProjectMembershipRefusal('conflict');
      // Removing somebody also ends every invitation made before it, for that
      // person. Decided here, in the write that lets them in: equal or
      // unreadable times count as before.
      if (
        existing &&
        !(Date.parse(invitation.createdAt) > Date.parse(existing.updatedAt))
      )
        throw new ProjectMembershipRefusal('invitation_invalid');
      const member = this.putMember(
        scope,
        actor,
        invitation.role,
        'active',
        invitation.invitedBy,
        channels,
      );
      this.db
        .prepare('UPDATE project_invitations SET record=? WHERE id=?')
        .run(
          JSON.stringify({ ...invitation, status: 'accepted' }),
          invitation.id,
        );
      return {
        scope,
        revision: member.revision,
        invitation: this.invitationView({ ...invitation, status: 'accepted' }),
        ownerIds: this.db
          .prepare('SELECT record FROM project_members WHERE project_id=?')
          .all(scope.localProjectId)
          .map((row) => this.parseMember(row.record))
          .filter(({ role, status }) => role === 'owner' && status === 'active')
          .map(({ principal }) => principal.id),
      };
    });
  }

  changeMember(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
    targetId: string,
    expectedRevision: number,
    change: {
      role: Exclude<ProjectMemberRole, 'owner'>;
      status: 'active' | 'revoked';
      /**
       * With a removal: also cancel the open links that name nobody, and the
       * invitations this person sent.
       */
      cancelInvitations?: boolean;
    },
    channels?: readonly ChannelHead[],
  ): void {
    this.transaction(() => {
      this.require(scope, actor, 'manage-members');
      if (
        !z
          .object({
            role: z.enum(GRANTABLE_PROJECT_ROLES),
            status: z.enum(['active', 'revoked']),
            cancelInvitations: z.boolean().optional(),
          })
          .strict()
          .safeParse(change).success ||
        (change.cancelInvitations && change.status !== 'revoked')
      )
        throw new ProjectMembershipRefusal('conflict');
      const target = this.member(scope, targetId);
      if (!target || target.revision !== expectedRevision)
        throw new ProjectMembershipRefusal('conflict');
      this.requireGrant(scope, actor, target.role);
      this.requireGrant(scope, actor, change.role);
      if (target.role === 'owner')
        throw new ProjectMembershipRefusal('conflict');
      this.putMember(
        scope,
        target.principal,
        change.role,
        change.status,
        actor,
        channels,
        change.status === 'active'
          ? undefined
          : target.status === 'revoked'
            ? // Still the same removal: only the role was corrected.
              Date.parse(target.updatedAt)
            : // Never earlier than an invitation that is already out.
              Math.max(
                this.now(),
                ...this.invitationRecords(scope).map((invitation) =>
                  Date.parse(invitation.createdAt),
                ),
              ),
      );
      if (!change.cancelInvitations) return;
      for (const invitation of this.invitationRecords(scope)) {
        if (
          this.invitationView(invitation).status !== 'pending' ||
          (invitation.recipientEmail !== null &&
            invitation.invitedBy.id !== targetId)
        )
          continue;
        this.requireGrant(scope, actor, invitation.role);
        this.cancelInvitation(invitation);
      }
    });
  }

  transferOwnership(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
    recipientId: string,
  ): { principalId: string; revision: number }[] {
    return this.transaction(() => {
      if (
        this.require(scope, actor, 'manage-members').role !== 'owner' ||
        actor.id === recipientId
      )
        throw new ProjectMembershipRefusal('forbidden');
      const recipient = this.member(scope, recipientId);
      if (recipient?.status !== 'active')
        throw new ProjectMembershipRefusal('conflict');
      const promoted = this.putMember(
        scope,
        recipient.principal,
        'owner',
        'active',
        actor,
      );
      const demoted = this.putMember(scope, actor, 'admin', 'active', actor);
      return [
        { principalId: actor.id, revision: demoted.revision },
        { principalId: recipientId, revision: promoted.revision },
      ];
    });
  }

  revokeInvitation(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
    invitationId: string,
  ): void {
    this.transaction(() => {
      this.require(scope, actor, 'manage-members');
      const row = this.db
        .prepare(
          'SELECT record FROM project_invitations WHERE id=? AND project_id=?',
        )
        .get(invitationId, scope.localProjectId);
      if (!row) throw new ProjectMembershipRefusal('invitation_invalid');
      const invitation = this.parseInvitation(row.record);
      this.requireGrant(scope, actor, invitation.role);
      if (invitation.status !== 'pending')
        throw new ProjectMembershipRefusal('conflict');
      this.cancelInvitation(invitation);
    });
  }

  private cancelInvitation(invitation: InvitationRecord): void {
    this.db
      .prepare('UPDATE project_invitations SET record=? WHERE id=?')
      .run(JSON.stringify({ ...invitation, status: 'revoked' }), invitation.id);
  }

  private memberRecords(scope: ProjectMembershipScope): MemberRecord[] {
    return this.db
      .prepare(
        'SELECT record FROM project_members WHERE project_id=? ORDER BY principal_id',
      )
      .all(scope.localProjectId)
      .map((row) => this.parseMember(row.record));
  }

  private invitationRecords(
    scope: Pick<ProjectMembershipScope, 'localProjectId'>,
  ): InvitationRecord[] {
    return this.db
      .prepare(
        'SELECT record FROM project_invitations WHERE project_id=? ORDER BY id',
      )
      .all(scope.localProjectId)
      .map((row) => this.parseInvitation(row.record));
  }

  private pendingInvitation(token: string): {
    scope: ProjectMembershipScope;
    invitation: InvitationRecord;
  } {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new ProjectMembershipRefusal('invitation_invalid');
    const row = this.db
      .prepare(
        'SELECT i.record, p.local_id, p.portable_id, p.local_slug FROM project_invitations i JOIN shared_projects p ON p.local_id=i.project_id WHERE token_hash=?',
      )
      .get(digest(token));
    if (!row && this.endedInvitation(token))
      throw new ProjectMembershipRefusal('project_gone');
    if (
      !row ||
      typeof row.local_id !== 'string' ||
      typeof row.portable_id !== 'string' ||
      typeof row.local_slug !== 'string'
    )
      throw new ProjectMembershipRefusal('invitation_invalid');
    const invitation = this.parseInvitation(row.record);
    if (
      invitation.status !== 'pending' ||
      Date.parse(invitation.expiresAt) <= this.now()
    )
      throw new ProjectMembershipRefusal('invitation_invalid');
    return {
      scope: {
        stationId: this.stationId,
        localProjectId: row.local_id,
        localProjectSlug: row.local_slug,
        portableProjectId: row.portable_id,
      },
      invitation,
    };
  }
  private endedInvitation(token: string): boolean {
    const expiresAt = this.db
      .prepare(
        'SELECT expires_at FROM ended_project_invitations WHERE token_hash=?',
      )
      .get(digest(token))?.expires_at;
    return typeof expiresAt === 'string' && Date.parse(expiresAt) > this.now();
  }
  private requireGrant(
    scope: ProjectMembershipScope,
    actor: PrincipalRef,
    role: ProjectMemberRole,
  ): void {
    const authority = this.require(scope, actor, 'manage-members');
    if (
      !this.actions(role).every((action) => authority.actions.includes(action))
    )
      throw new ProjectMembershipRefusal('forbidden');
  }
  private member(
    scope: ProjectMembershipScope,
    principalId: string,
  ): MemberRecord | undefined {
    const row = this.db
      .prepare(
        'SELECT record FROM project_members WHERE project_id=? AND principal_id=?',
      )
      .get(scope.localProjectId, principalId);
    if (!row) return undefined;
    const member = this.parseMember(row.record);
    if (member.principal.id !== principalId)
      throw new ProjectMembershipRefusal('unavailable');
    return member;
  }
  private putMember(
    scope: ProjectMembershipScope,
    principal: PrincipalRef,
    role: ProjectMemberRole,
    status: MemberRecord['status'],
    grantedBy: PrincipalRef,
    /** Where the channels stand, for somebody who joins or leaves with this. */
    channels?: 'beginning' | readonly ChannelHead[],
    at = this.now(),
  ): MemberRecord {
    const before = this.member(scope, principal.id);
    const record = memberSchema.parse({
      principal,
      role,
      status,
      revision: (before?.revision ?? 0) + 1,
      grantedBy,
      updatedAt: new Date(at).toISOString(),
    });
    this.db
      .prepare(
        'INSERT INTO project_members VALUES (?, ?, ?) ON CONFLICT(project_id, principal_id) DO UPDATE SET record=excluded.record',
      )
      .run(scope.localProjectId, principal.id, JSON.stringify(record));
    // A change of role is neither joining nor leaving.
    const now = {
      at: record.updatedAt,
      ...(channels && channels !== 'beginning' ? { channels } : {}),
    };
    if (status === 'active' && before?.status !== 'active')
      recordJoined(
        this.db,
        scope.localProjectId,
        principal.id,
        channels === 'beginning'
          ? { kind: channels }
          : { kind: 'known', ...now },
      );
    if (status === 'revoked' && before?.status === 'active')
      recordLeft(this.db, scope.localProjectId, principal.id, now);
    return record;
  }
  private actions(role: ProjectMemberRole): ProjectMemberAction[] {
    return [...PROJECT_MEMBER_ROLES[role]];
  }
  private invitationView(invitation: InvitationRecord): ProjectInvitationView {
    return {
      ...invitation,
      status:
        invitation.status === 'pending' &&
        Date.parse(invitation.expiresAt) <= this.now()
          ? 'expired'
          : invitation.status,
      actions: this.actions(invitation.role),
    };
  }
  private parseMember(value: unknown): MemberRecord {
    return this.parse(value, memberSchema);
  }
  private parseInvitation(value: unknown): InvitationRecord {
    return this.parse(value, invitationSchema);
  }
  private parse<T>(value: unknown, schema: z.ZodType<T>): T {
    try {
      return schema.parse(JSON.parse(String(value)));
    } catch {
      throw new ProjectMembershipRefusal('unavailable');
    }
  }
  private assertScopeStation(scope: ProjectMembershipScope): void {
    if (
      scope.stationId !== this.stationId ||
      !scope.localProjectId.trim() ||
      !scope.localProjectSlug.trim() ||
      !scope.portableProjectId.trim()
    )
      throw new ProjectMembershipRefusal('forbidden');
  }
  private assertScope(scope: ProjectMembershipScope): void {
    this.assertScopeStation(scope);
    const row = this.db
      .prepare(
        'SELECT portable_id, local_slug FROM shared_projects WHERE local_id=?',
      )
      .get(scope.localProjectId);
    if (
      row?.portable_id !== scope.portableProjectId ||
      row?.local_slug !== scope.localProjectSlug
    )
      throw new ProjectMembershipRefusal('forbidden');
  }
  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
