import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { ProjectMembershipScope } from '@kontourai/station-contracts/project-membership';
import { afterEach, describe, expect, test } from 'vitest';
import { ProjectMembershipStore } from '../project-membership-store.js';

const owner = humanPrincipal('deployment', 'owner-subject', 'Owner');
const member = humanPrincipal('deployment', 'member-subject', 'Member');
const scope: ProjectMembershipScope = {
  stationId: 'station-one',
  localProjectId: 'local-one',
  localProjectSlug: 'example',
  portableProjectId: 'prj_shared',
};
const NOON = '2026-09-12T12:00:00.000Z';
const LATER = '2026-09-12T12:10:00.000Z';
const LATEST = '2026-09-12T12:20:00.000Z';
const channels = [
  { roomId: 'general', lastSeq: 41 },
  { roomId: 'design', lastSeq: 0 },
];
const databases: DatabaseSync[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function harness() {
  const root = mkdtempSync(join(tmpdir(), 'station-member-joins-'));
  roots.push(root);
  const path = join(root, 'membership.sqlite');
  let clock = Date.parse(NOON);
  const open = () => {
    const db = new DatabaseSync(path);
    databases.push(db);
    return {
      db,
      store: new ProjectMembershipStore(db, scope.stationId, () => clock),
    };
  };
  const { db, store } = open();
  store.enable(scope, owner);
  const recorded = (principalId: string, from = db) =>
    from
      .prepare(
        'SELECT record FROM project_member_joins WHERE principal_id=? ORDER BY seq',
      )
      .all(principalId)
      .map((row) => JSON.parse(String(row.record)));
  const joinWith = (heads?: typeof channels) => {
    const offer = store.invite(scope, owner, {
      email: null,
      role: 'viewer',
      expiresAt: '2026-09-12T13:00:00.000Z',
    });
    store.accept(offer.token, member, [], heads);
  };
  return {
    db,
    store,
    open,
    recorded,
    joinWith,
    at: (time: string) => {
      clock = Date.parse(time);
    },
  };
}

describe('from when a member may have read along', () => {
  test('joining stores the time and the last message of every channel', () => {
    const h = harness();
    h.at(LATER);
    h.joinWith(channels);
    expect(h.recorded(member.id)).toEqual([
      { version: 1, joined: { kind: 'known', at: LATER, channels } },
    ]);
    expect(h.recorded(owner.id)).toEqual([
      { version: 1, joined: { kind: 'beginning' } },
    ]);
  });

  test('without the channels, the time is stored and says nothing about them', () => {
    const h = harness();
    h.joinWith();
    expect(h.recorded(member.id)).toEqual([
      { version: 1, joined: { kind: 'known', at: NOON } },
    ]);
  });

  test('another role and a transfer of ownership change nothing', () => {
    const h = harness();
    h.joinWith(channels);
    const before = [h.recorded(owner.id), h.recorded(member.id)];
    h.at(LATER);
    h.store.changeMember(
      scope,
      owner,
      member.id,
      1,
      { role: 'admin', status: 'active' },
      [{ roomId: 'general', lastSeq: 99 }],
    );
    h.store.transferOwnership(scope, owner, member.id);
    expect([h.recorded(owner.id), h.recorded(member.id)]).toEqual(before);
  });

  test.each(['invited anew', 'let back in'])(
    'somebody who left and is %s gets a second record beside the first',
    (way) => {
      const h = harness();
      h.joinWith(channels);
      h.at(LATER);
      const gone = [{ roomId: 'general', lastSeq: 50 }];
      h.store.changeMember(
        scope,
        owner,
        member.id,
        1,
        { role: 'viewer', status: 'revoked' },
        gone,
      );
      // What was said while they were away starts after 50.
      const first = {
        version: 1,
        joined: { kind: 'known', at: NOON, channels },
        left: { at: LATER, channels: gone },
      };
      expect(h.recorded(member.id)).toEqual([first]);
      h.at(LATEST);
      const now = [{ roomId: 'general', lastSeq: 60 }];
      if (way === 'invited anew') h.joinWith(now);
      else
        h.store.changeMember(
          scope,
          owner,
          member.id,
          2,
          { role: 'viewer', status: 'active' },
          now,
        );
      expect(h.recorded(member.id)).toEqual([
        first,
        { version: 1, joined: { kind: 'known', at: LATEST, channels: now } },
      ]);
    },
  );

  test('members from before this was recorded are unknown, once, and stay so', () => {
    const h = harness();
    h.joinWith(channels);
    h.db.exec('DROP TABLE project_member_joins');
    const unknown = [{ version: 1, joined: { kind: 'unknown' } }];
    for (let opened = 0; opened < 2; opened += 1) {
      const { db } = h.open();
      expect(h.recorded(member.id, db)).toEqual(unknown);
      expect(h.recorded(owner.id, db)).toEqual(unknown);
    }
  });

  test('somebody who had already left gets no record, and none is made up', () => {
    const h = harness();
    h.joinWith(channels);
    h.store.changeMember(scope, owner, member.id, 1, {
      role: 'viewer',
      status: 'revoked',
    });
    h.db.exec('DROP TABLE project_member_joins');
    const { db } = h.open();
    expect(h.recorded(member.id, db)).toEqual([]);
  });

  test('opening the file again changes no record', () => {
    const h = harness();
    h.joinWith(channels);
    const before = [h.recorded(owner.id), h.recorded(member.id)];
    const { db } = h.open();
    expect([h.recorded(owner.id, db), h.recorded(member.id, db)]).toEqual(
      before,
    );
  });

  test('the records go with their Project', () => {
    const h = harness();
    h.joinWith(channels);
    h.db.prepare('DELETE FROM project_members').run();
    h.db.prepare('DELETE FROM project_invitations').run();
    h.db.prepare('DELETE FROM shared_projects').run();
    expect([...h.recorded(owner.id), ...h.recorded(member.id)]).toEqual([]);
  });
});
