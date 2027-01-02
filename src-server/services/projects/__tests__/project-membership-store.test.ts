import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import { afterEach, describe, expect, test } from 'vitest';
import { ProjectMembershipStore } from '../project-membership-store.js';
import { ProjectSharedTaskStore } from '../project-shared-task-store.js';

const owner = humanPrincipal('deployment', 'owner-subject', 'Owner');
const member = humanPrincipal('deployment', 'member-subject', 'Member');
const outsider = humanPrincipal('deployment', 'outsider-subject', 'Outsider');
const scope: ProjectMembershipScope = {
  stationId: 'station-one',
  localProjectId: 'local-one',
  localProjectSlug: 'example',
  portableProjectId: 'prj_shared',
};
const databases: DatabaseSync[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'station-membership-'));
  roots.push(root);
  const path = join(root, 'membership.sqlite');
  let clock = Date.parse('2026-09-12T12:00:00.000Z');
  const open = () => {
    const db = new DatabaseSync(path);
    databases.push(db);
    return {
      db,
      store: new ProjectMembershipStore(db, scope.stationId, () => clock),
    };
  };
  const result = open();
  result.store.enable(scope, owner);
  return {
    ...result,
    open,
    expire: () => {
      clock += 2 * 3600_000;
    },
    move: (minutes: number) => {
      clock += minutes * 60_000;
    },
  };
}
const invitation = (role: 'viewer' | 'contributor' | 'admin' = 'viewer') => ({
  email: 'member@example.test',
  role,
  expiresAt: '2026-09-12T13:00:00.000Z',
});

describe('Project membership and invitation authority', () => {
  test('invitation eligibility grants nothing until the exact verified recipient accepts once', () => {
    const { store, db, open } = harness();
    const offered = store.invite(scope, owner, invitation());
    expect(store.mayRegister(offered.token, 'member@example.test')).toBe(true);
    expect(() => store.require(scope, member, 'view')).toThrow('forbidden');
    expect(() =>
      store.accept(offered.token, member, ['other@example.test']),
    ).toThrow('invitation_invalid');
    expect(store.administration(scope, owner).invitations[0]?.status).toBe(
      'pending',
    );
    expect(
      store.accept(offered.token, member, ['member@example.test']),
    ).toEqual({
      scope,
      revision: 1,
      // Whom Station tells that somebody joined, and by whose invitation.
      invitation: expect.objectContaining({
        id: offered.invitation.id,
        invitedBy: expect.objectContaining({ id: owner.id }),
        status: 'accepted',
      }),
      ownerIds: [owner.id],
    });
    expect(store.require(scope, member, 'view').role).toBe('viewer');
    for (const action of [
      'execute',
      'manage-members',
      'manage-extensions',
      'manage-compute',
    ] as const)
      expect(() => store.require(scope, member, action)).toThrow('forbidden');
    const reopened = open().store;
    expect(reopened.require(scope, member, 'view').principal.id).toBe(
      member.id,
    );
    expect(() =>
      reopened.accept(offered.token, member, ['member@example.test']),
    ).toThrow('invitation_invalid');
    expect(store.mayRegister(offered.token, 'member@example.test')).toBe(false);
    expect(
      JSON.stringify(db.prepare('SELECT * FROM project_invitations').all()),
    ).not.toContain(offered.token);
  });

  test('keeps the repository fixed for past members, live invitations and shared Tasks', () => {
    const { store, db, expire } = harness();
    const held = () => store.heldByOthers(scope.localProjectId, owner.id);
    // The owner alone, with sharing switched on.
    expect(held()).toBeUndefined();
    const offered = store.invite(scope, owner, invitation());
    expect(held()).toBe('people');
    expect(store.heldByOthers('local-two', owner.id)).toBeUndefined();
    store.accept(offered.token, member, ['member@example.test']);
    const { revision } = store.require(scope, member, 'view');
    store.changeMember(scope, owner, member.id, revision, {
      role: 'viewer',
      status: 'revoked',
    });
    // Whoever was in it knows the repository it had.
    expect(held()).toBe('people');

    const other = {
      ...scope,
      localProjectId: 'local-two',
      localProjectSlug: 'two',
    };
    store.enable(other, owner);
    const second = () => store.heldByOthers('local-two', owner.id);
    store.invite(other, owner, invitation());
    expect(second()).toBe('people');
    // An invitation nobody can accept any more.
    expire();
    expect(second()).toBeUndefined();
    new ProjectSharedTaskStore(db).share({
      scope: other,
      taskId: 'task',
      taskCreatedAt: '2026-09-12T12:00:00.000Z',
      sharedBy: owner.id,
    });
    expect(second()).toBe('tasks');
  });

  test('current inviter authority, expiration and cancellation are checked again at acceptance', () => {
    const { store, expire } = harness();
    const admin = store.invite(scope, owner, invitation('admin'));
    store.accept(admin.token, member, ['member@example.test']);
    const delegated = store.invite(scope, member, {
      ...invitation(),
      email: 'outsider@example.test',
    });
    const revision = store.require(scope, member, 'manage-members').revision;
    store.changeMember(scope, owner, member.id, revision, {
      role: 'viewer',
      status: 'active',
    });
    expect(store.mayRegister(delegated.token, 'outsider@example.test')).toBe(
      false,
    );
    expect(() =>
      store.accept(delegated.token, outsider, ['outsider@example.test']),
    ).toThrow('forbidden');
    const cancelled = store.invite(scope, owner, invitation());
    store.revokeInvitation(scope, owner, cancelled.invitation.id);
    expect(() =>
      store.accept(cancelled.token, outsider, ['member@example.test']),
    ).toThrow('invitation_invalid');
    const expired = store.invite(scope, owner, invitation());
    expire();
    expect(
      store
        .administration(scope, owner)
        .invitations.find((item) => item.id === expired.invitation.id)?.status,
    ).toBe('expired');
    expect(() =>
      store.accept(expired.token, outsider, ['member@example.test']),
    ).toThrow('invitation_invalid');
  });

  test('administration requires current Project scope and preserves the last owner until ownership transfers', () => {
    const { store } = harness();
    expect(() => store.administration(scope, outsider)).toThrow('forbidden');
    expect(() => store.enable(scope, outsider)).toThrow('forbidden');
    expect(() =>
      store.changeMember(scope, owner, owner.id, 1, {
        role: 'viewer',
        status: 'revoked',
      }),
    ).toThrow('conflict');
    expect(store.require(scope, owner, 'manage-members').role).toBe('owner');
    const offered = store.invite(scope, owner, invitation('admin'));
    store.accept(offered.token, member, ['member@example.test']);
    expect(() =>
      store.require(
        { ...scope, localProjectId: 'another-local-id' },
        member,
        'view',
      ),
    ).toThrow('forbidden');
    expect(() =>
      store.require(
        { ...scope, portableProjectId: 'unrelated' },
        member,
        'view',
      ),
    ).toThrow('forbidden');
    expect(() =>
      store.require({ ...scope, stationId: 'another-station' }, member, 'view'),
    ).toThrow('forbidden');
    expect(() => store.transferOwnership(scope, member, owner.id)).toThrow(
      'forbidden',
    );
    store.transferOwnership(scope, owner, member.id);
    expect(store.require(scope, member, 'manage-compute').role).toBe('owner');
    expect(store.require(scope, owner, 'manage-members').role).toBe('admin');
    expect(() => store.require(scope, owner, 'manage-extensions')).toThrow(
      'forbidden',
    );
  });

  describe('an invitation made before a removal', () => {
    const link = (role: 'viewer' | 'admin' = 'viewer') => ({
      ...invitation(role),
      email: null,
    });
    /** A viewer who joined, with `old` still open when they are removed. */
    function removed(
      old: ReturnType<typeof link> | ReturnType<typeof invitation>,
      between: (h: ReturnType<typeof harness>) => void = (h) => h.move(1),
    ) {
      const h = harness();
      const first = h.store.invite(scope, owner, link());
      const kept = h.store.invite(scope, owner, old);
      h.store.accept(first.token, member, []);
      between(h);
      h.store.changeMember(scope, owner, member.id, 1, {
        role: 'viewer',
        status: 'revoked',
      });
      const enter = (token: string) =>
        h.store.accept(token, member, ['member@example.test']);
      const stillOut = () =>
        expect(() => h.store.require(scope, member, 'view')).toThrow(
          'forbidden',
        );
      stillOut();
      return { ...h, kept, enter, stillOut };
    }

    test.each([
      ['a link without an address', link()],
      ['a link with a higher role', link('admin')],
      ['an invitation to their own address', invitation()],
    ])('%s no longer lets that person in', (_name, old) => {
      const h = removed(old);
      h.move(1);
      expect(() => h.enter(h.kept.token)).toThrow('invitation_invalid');
      h.stillOut();
      // Only for them: somebody else may still use it.
      h.store.accept(h.kept.token, outsider, ['member@example.test']);
      expect(h.store.require(scope, outsider, 'view').status).toBe('active');
    });

    test('made in the same moment as the removal counts as before it', () => {
      const h = removed(link(), () => {});
      expect(() => h.enter(h.kept.token)).toThrow('invitation_invalid');
      h.stillOut();
    });

    test('a clock set back before the removal opens nothing, and a new invitation still works', () => {
      const h = removed(link('admin'), ({ move }) => move(-30));
      expect(() => h.enter(h.kept.token)).toThrow('invitation_invalid');
      h.stillOut();
      h.move(-30);
      const fresh = h.store.invite(scope, owner, link());
      h.enter(fresh.token);
      expect(h.store.require(scope, member, 'view').role).toBe('viewer');
    });

    test('an unreadable time lets nobody back in', () => {
      const h = removed(link());
      h.db
        .prepare(
          "UPDATE project_invitations SET record=json_set(record, '$.createdAt', 'later') WHERE id=?",
        )
        .run(h.kept.invitation.id);
      expect(() => h.enter(h.kept.token)).toThrow('unavailable');
      h.stillOut();
    });

    test('correcting the role of somebody who is out does not close a newer invitation', () => {
      const h = removed(link());
      h.move(1);
      const fresh = h.store.invite(scope, owner, link());
      h.move(1);
      h.store.changeMember(scope, owner, member.id, 2, {
        role: 'commenter',
        status: 'revoked',
      });
      expect(() => h.enter(h.kept.token)).toThrow('invitation_invalid');
      h.enter(fresh.token);
      expect(h.store.require(scope, member, 'view').role).toBe('viewer');
    });

    test('restored access keeps its role, and a second removal closes what came between', () => {
      const h = removed(link('admin'));
      h.store.changeMember(scope, owner, member.id, 2, {
        role: 'viewer',
        status: 'active',
      });
      expect(() => h.enter(h.kept.token)).toThrow('conflict');
      expect(h.store.require(scope, member, 'view').role).toBe('viewer');
      h.move(1);
      const between = h.store.invite(scope, owner, link('admin'));
      h.move(1);
      h.store.changeMember(scope, owner, member.id, 3, {
        role: 'viewer',
        status: 'revoked',
      });
      for (const { token } of [h.kept, between])
        expect(() => h.enter(token)).toThrow('invitation_invalid');
      h.stillOut();
    });

    test('entry and removal through two connections never leave the person in', () => {
      const h = removed(link());
      h.move(1);
      const fresh = h.store.invite(scope, owner, link());
      const other = h.open().store;
      // The entry lands first: the owner's removal was asked of an older state.
      other.accept(fresh.token, member, []);
      expect(() =>
        h.store.changeMember(scope, owner, member.id, 2, {
          role: 'viewer',
          status: 'revoked',
        }),
      ).toThrow('conflict');
      h.store.changeMember(scope, owner, member.id, 3, {
        role: 'viewer',
        status: 'revoked',
      });
      // The removal lands first: no connection lets them in with what was out.
      for (const store of [h.store, other])
        expect(() => store.accept(h.kept.token, member, [])).toThrow(
          'invitation_invalid',
        );
      h.stillOut();
    });

    test('a removal can cancel the open links and what that person sent, and nothing else', () => {
      const h = harness();
      const joined = h.store.invite(scope, owner, link('admin'));
      h.store.accept(joined.token, member, []);
      const offers = {
        open: h.store.invite(scope, owner, link()),
        sentByThem: h.store.invite(scope, member, {
          ...invitation(),
          email: 'friend@example.test',
        }),
        somebodyElse: h.store.invite(scope, owner, {
          ...invitation(),
          email: 'tom@example.test',
        }),
      };
      const state = () => {
        const all = h.store.administration(scope, owner).invitations;
        return Object.fromEntries(
          Object.entries(offers).map(([name, offer]) => [
            name,
            all.find(({ id }) => id === offer.invitation.id)?.status,
          ]),
        );
      };
      // Refused as a whole when the page was out of date.
      expect(() =>
        h.store.changeMember(scope, owner, member.id, 9, {
          role: 'admin',
          status: 'revoked',
          cancelInvitations: true,
        }),
      ).toThrow('conflict');
      expect(state()).toEqual({
        open: 'pending',
        sentByThem: 'pending',
        somebodyElse: 'pending',
      });
      h.store.changeMember(scope, owner, member.id, 1, {
        role: 'admin',
        status: 'revoked',
        cancelInvitations: true,
      });
      expect(state()).toEqual({
        open: 'revoked',
        sentByThem: 'revoked',
        somebodyElse: 'pending',
      });
      expect(() => h.store.accept(offers.open.token, outsider, [])).toThrow(
        'invitation_invalid',
      );
    });

    test('what a removed person sent admits nobody, even when it was not cancelled', () => {
      const h = harness();
      const joined = h.store.invite(scope, owner, link('admin'));
      h.store.accept(joined.token, member, []);
      const sent = h.store.invite(scope, member, link());
      h.store.changeMember(scope, owner, member.id, 1, {
        role: 'admin',
        status: 'revoked',
      });
      expect(() => h.store.accept(sent.token, outsider, [])).toThrow(
        'forbidden',
      );
    });
  });

  test('revocation and stale management revisions are enforced across separate store connections', () => {
    const { store, open } = harness();
    const offer = store.invite(scope, owner, invitation('contributor'));
    store.accept(offer.token, member, ['member@example.test']);
    const second = open().store;
    const revision = second.require(scope, member, 'execute').revision;
    store.changeMember(scope, owner, member.id, revision, {
      role: 'contributor',
      status: 'revoked',
    });
    expect(() => second.require(scope, member, 'view')).toThrow('forbidden');
    expect(() =>
      second.changeMember(scope, owner, member.id, revision, {
        role: 'admin',
        status: 'active',
      }),
    ).toThrow('conflict');
    expect(() => second.administration(scope, member)).toThrow('forbidden');
  });

  test('corrupt principal records cannot borrow another member key and a different Station cannot open the authority', () => {
    const { store, db } = harness();
    const row = db
      .prepare('SELECT record FROM project_members WHERE principal_id=?')
      .get(owner.id);
    const stored = JSON.parse(String(row!.record));
    stored.principal = outsider;
    db.prepare('UPDATE project_members SET record=? WHERE principal_id=?').run(
      JSON.stringify(stored),
      owner.id,
    );
    expect(() => store.require(scope, owner, 'manage-members')).toThrow(
      'unavailable',
    );
    expect(() => new ProjectMembershipStore(db, 'another-station')).toThrow(
      'unavailable',
    );
  });

  test('sharing is remembered: an invitation, and a member who was removed', () => {
    const isOwner = (id: string) => id === owner.id;
    const { store, db } = harness();
    // Turning sharing on makes the owner its one member.
    expect(store.everShared(isOwner)).toBe(false);
    const offered = store.invite(scope, owner, invitation());
    expect(store.everShared(isOwner)).toBe(true);
    store.accept(offered.token, member, ['member@example.test']);
    // Also with the invitation gone and the member no longer active.
    db.prepare('DELETE FROM project_invitations').run();
    db.prepare(
      "UPDATE project_members SET record = json_set(record, '$.status', 'revoked') WHERE principal_id = ?",
    ).run(member.id);
    expect(store.activeMemberPrincipalIds()).toEqual([owner.id]);
    expect(store.everShared(isOwner)).toBe(true);
  });

  test('unreadable schema state is preserved instead of silently creating missing authority tables', () => {
    const { db } = harness();
    db.exec('DROP TABLE project_invitations');
    expect(() => new ProjectMembershipStore(db, scope.stationId)).toThrow(
      'unavailable',
    );
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name='project_invitations'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      db.prepare('SELECT version FROM project_access_authority').get()?.version,
    ).toBe('station.project-membership/v1');
  });
});
