import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { projectDeletionBlock } from '../../../services/projects/project-room-deletion.js';
import { pairedRoomHosts } from './fixtures/project-room-continuity.js';

// Each host also ticks by itself every 10 real seconds, while these tests move
// their own clock and run every tick themselves. On a slow runner a background
// source heartbeat could reach the standby after `advance()`, so the standby
// looked fresh and its takeover tick returned instead of refusing (#6688).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function fixture() {
  const pair = await pairedRoomHosts();
  const source = pair.startSource();
  await source.open();
  return Object.assign(pair, {
    source,
    restartSource: () => {
      source.close();
      return pair.startSource();
    },
  });
}
const post = (text: string) => ({ intentId: randomUUID(), text });
describe('Project room continuity over paired Station HTTP', () => {
  test('only the synchronized target takes over and accepts the next message after a restart', async () => {
    const f = await fixture();
    await f.source.mirror.tick();
    await expect(f.target.open()).rejects.toBeDefined();
    expect(await f.source.discover(false)).not.toHaveProperty('continuity');
    const initial = await f.source.discover();
    expect(initial.continuity).toMatchObject({ role: 'source', version: 0 });
    const message = post('last source message');
    await f.source.append(message);
    expect(await f.status()).toMatchObject({ phase: 'ready', version: 1 });
    f.restartTarget();
    f.advance();
    await f.target.mirror.tick();
    expect(await f.status()).toMatchObject({ phase: 'active' });
    const promoted = await f.target.discover();
    expect(promoted).toMatchObject({
      roomId: initial.roomId,
      continuity: {
        operationId: initial.continuity.operationId,
        targetStationId: initial.continuity.targetStationId,
        targetLocalProjectId: initial.continuity.targetLocalProjectId,
        role: 'active',
        version: 1,
      },
    });
    expect(await f.target.history()).toEqual([message.text]);
    await f.target.append(message);
    await f.target.append(post('now on target'));
    expect(await f.target.history()).toEqual([message.text, 'now on target']);
    await expect(f.source.append(post('stale'))).rejects.toMatchObject({
      code: 'writer_unavailable',
    });
    expect(await f.source.history()).toEqual([message.text]);
  });
  test.each(['before-publish', 'after-grant', 'after-publish'] as const)(
    'recovers %s without re-executing a send',
    async (fault) => {
      const f = await fixture();
      await f.source.mirror.tick();
      f.interrupt(fault);
      const message = post('only once');
      await expect(f.source.append(message)).rejects.toBeDefined();
      const source = f.restartSource();
      f.interrupt(undefined);
      if (fault !== 'after-publish') {
        f.advance();
        await f.target.mirror.tick();
        expect(await f.status()).toMatchObject({ phase: 'granted' });
        await expect(f.target.open()).rejects.toBeDefined();
      }
      await source.mirror.tick();
      await source.append(message);
      expect(await source.history()).toEqual(['only once']);
      f.advance();
      await f.target.mirror.tick();
      expect(await f.target.history()).toEqual(['only once']);
    },
  );
  test('sends neither pairing credential nor room bytes to a peer with the wrong public identity', async () => {
    const f = await fixture();
    await f.source.append(post('private message'));
    f.interrupt('wrong-identity');
    await expect(f.source.mirror.tick()).rejects.toMatchObject({
      code: 'writer_unavailable',
    });
    expect(f.traffic).toEqual([
      { method: 'GET', authorization: false, body: false },
    ]);
    expect(await f.status()).toMatchObject({ phase: 'waiting' });
    f.interrupt(undefined);
    await f.source.mirror.tick();
    expect(f.traffic).toContainEqual({
      method: 'POST',
      authorization: true,
      body: true,
    });
    expect(await f.status()).toMatchObject({ phase: 'ready' });
  });
  test('replaying an acknowledged arm or heartbeat cannot keep a dead writer in charge', async () => {
    const f = await fixture();
    await f.source.mirror.tick();
    await f.source.mirror.tick();
    f.restartTarget();
    f.advance();
    expect((await f.replay.get('arm')!()).status).toBe(204);
    expect((await f.replay.get('heartbeat')!()).status).toBe(409);
    await f.target.mirror.tick();
    expect(await f.status()).toMatchObject({ phase: 'active' });
  });
  test('a deleted original stays deleted: its channels go on only at the Station that takes over', async () => {
    const f = await fixture();
    await f.source.mirror.tick();
    const message = post('written before the deletion');
    await f.source.append(message);
    const project = {
      stationId: f.sourceStationId,
      localProjectId: f.source.projectId,
    };
    expect(f.source.store.copiesOf(project)).toEqual([
      {
        stationId: f.targetStationId,
        here: 'original',
        moving: false,
        unconfirmed: false,
        takesOver: true,
      },
    ]);
    await f.deleteSourceProject();
    f.source.store.deleteProject(project);
    // No sign of life goes out any more, so the other Station takes over.
    await expect(f.source.mirror.tick()).rejects.toBeDefined();
    f.advance();
    await f.target.mirror.tick();
    expect(await f.status()).toMatchObject({ phase: 'active' });
    expect(await f.target.history()).toEqual([message.text]);
    await f.target.append(post('goes on here'));

    // Nothing comes back: not by itself, not after a restart, and not when a
    // Project of the same name and identity is added again.
    const nothing = (source: typeof f.source) => {
      expect(source.store.remainsOf(project).rooms).toEqual([]);
      expect(source.store.countOf(project, 'nobody')).toEqual({
        messages: 0,
        byOtherPeople: 0,
      });
    };
    nothing(f.source);
    const restarted = f.restartSource();
    const again = await f.addSourceProjectAgain();
    expect(again.id).not.toBe(again.wasId);
    for (let tick = 0; tick < 3; tick += 1) {
      f.advance();
      await restarted.mirror.tick().catch(() => {});
      await f.target.mirror.tick().catch(() => {});
    }
    nothing(restarted);
    await expect(restarted.discover(false)).rejects.toThrow('404');
    expect(await f.target.history()).toEqual([message.text, 'goes on here']);
  });
  test('an original whose last messages the copy has not confirmed can’t be deleted', async () => {
    const f = await fixture();
    await f.source.mirror.tick();
    const project = {
      stationId: f.sourceStationId,
      localProjectId: f.source.projectId,
    };
    const block = () =>
      projectDeletionBlock(f.source.store.copiesOf(project), false);
    expect(block()).toBeUndefined();
    f.interrupt('before-publish');
    await f.source.append(post('not there yet')).catch(() => {});
    expect(block()).toBe('unconfirmed');
    expect(f.source.store.copiesOf(project)[0]?.takesOver).toBe(false);
    // Why: without its original, the copy would never open.
    f.interrupt(undefined);
    await f.source.mirror.tick();
    expect(block()).toBeUndefined();
  });
  test('refuses changed bytes, revoked pairings and disabled previews', async () => {
    const f = await fixture();
    f.interrupt('tamper');
    await expect(f.source.mirror.tick()).rejects.toBeDefined();
    expect(await f.status()).toMatchObject({ phase: 'waiting' });
    f.interrupt(undefined);
    await f.source.mirror.tick();
    f.revoke();
    f.advance();
    await expect(f.target.mirror.tick()).rejects.toBeDefined();
    await expect(f.source.append(post('no access'))).rejects.toBeDefined();
    f.disable();
    await expect(f.source.append(post('off'))).rejects.toBeDefined();
    await expect(f.target.open()).rejects.toBeDefined();
    expect(await f.source.history()).toEqual([]);
  });
});

describe('Project room continuity with an independent witness', () => {
  async function witnessed() {
    const f = await pairedRoomHosts(true);
    const source = f.startSource();
    await source.open();
    await source.mirror.tick();
    return { ...f, source };
  }
  test.each(['source', 'target'] as const)(
    'refuses enrollment before fencing when the %s witness pairing is missing',
    async (role) => {
      const f = await pairedRoomHosts(true);
      f.revokeWitness!(role);
      const source = f.startSource();
      await source.open();
      await expect(source.mirror.tick()).rejects.toMatchObject({
        code: 'writer_unavailable',
      });
      await source.append(post('still local'));
      expect(await source.history()).toEqual(['still local']);
      expect(await f.witnessStatus!()).toMatchObject({ phase: 'waiting' });
      expect(await f.status()).toMatchObject({ phase: 'waiting' });
    },
  );
  test('can’t be deleted while only the witness knows the last message', async () => {
    const f = await witnessed();
    const block = () =>
      projectDeletionBlock(
        f.source.store.copiesOf({
          stationId: f.sourceStationId,
          localProjectId: f.source.projectId,
        }),
        false,
      );
    await f.source.mirror.tick();
    expect(block()).toBeUndefined();
    await f.source.append(post('only here so far'));
    expect(block()).toBe('unconfirmed');
    await f.source.mirror.tick();
    expect(block()).toBeUndefined();
  });
  test('keeps writing during standby loss, then requires an exact copy before takeover', async () => {
    const f = await witnessed();
    expect(await f.status()).toMatchObject({
      phase: 'ready',
      witnessed: true,
      version: 0,
    });
    f.interrupt('standby-offline');
    await f.source.append(post('first private message'));
    await expect(f.source.mirror.tick()).rejects.toBeDefined();
    await f.source.append(post('second private message'));
    expect(await f.source.history()).toEqual([
      'first private message',
      'second private message',
    ]);
    f.advance();
    await expect(f.target.mirror.tick()).rejects.toBeDefined();
    expect(await f.status()).toMatchObject({ phase: 'ready', version: 0 });
    await expect(f.target.open()).rejects.toBeDefined();
    f.interrupt('after-checkpoint');
    await expect(f.source.mirror.tick()).rejects.toBeDefined();
    expect(await f.status()).toMatchObject({ version: 2 });
    f.interrupt(undefined);
    f.source.close();
    const source = f.startSource();
    await source.mirror.tick();
    expect((await f.replay.get('checkpoint')!()).status).toBe(409);
    f.restartWitness!();
    f.advance();
    await f.target.mirror.tick();
    expect(await f.target.history()).toEqual([
      'first private message',
      'second private message',
    ]);
    await f.target.append(post('new writer'));
    await expect(source.append(post('stale source'))).rejects.toMatchObject({
      code: 'writer_unavailable',
    });
    expect((await f.replay.get('enroll')!()).status).toBe(409);
    expect(
      f.witnessBodies.map((body) => JSON.parse(body).command.kind),
    ).toContain('settle');
    expect(f.witnessBodies.join('')).not.toMatch(
      /private message|snapshot|new writer/,
    );
  });
  test('a source grant and a racing promotion cannot both win', async () => {
    const f = await witnessed();
    f.advance();
    const [send, promotion] = await Promise.allSettled([
      f.source.append(post('race')),
      f.target.mirror.tick(),
    ]);
    expect(
      [send, promotion].filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1);
    const sourceWon = send.status === 'fulfilled';
    expect(await f.witnessStatus!()).toMatchObject({
      phase: sourceWon ? 'ready' : 'active',
      version: sourceWon ? 1 : 0,
    });
    expect(await f.source.history()).toEqual(sourceWon ? ['race'] : []);
    if (sourceWon) await expect(f.target.open()).rejects.toBeDefined();
    else {
      await f.target.append(post('successor'));
      expect(await f.target.history()).toEqual(['successor']);
    }
  });
  test('removing witness configuration cannot downgrade an existing source to standby-only grants', async () => {
    const f = await witnessed();
    f.source.close();
    const { witness: _, ...config } = JSON.parse(
      readFileSync(f.sourcePath, 'utf8'),
    );
    writeFileSync(f.sourcePath, JSON.stringify(config));
    const source = f.startSource();
    await expect(source.mirror.tick()).rejects.toMatchObject({
      code: 'writer_unavailable',
    });
    await expect(source.append(post('downgrade'))).rejects.toMatchObject({
      code: 'writer_unavailable',
    });
    expect(await source.history()).toEqual([]);
    expect(await f.witnessStatus!()).toMatchObject({
      phase: 'ready',
      version: 0,
    });
  });
  test('refuses both a new write and automatic promotion while the witness is unreachable', async () => {
    const f = await witnessed();
    f.interrupt('witness-offline');
    f.advance();
    await expect(f.target.mirror.tick()).rejects.toBeDefined();
    await expect(f.source.append(post('unwitnessed'))).rejects.toBeDefined();
    expect(await f.source.history()).toEqual([]);
    await expect(f.target.open()).rejects.toBeDefined();
  });
  test('a current witness heartbeat prevents takeover across a source to standby partition', async () => {
    const f = await witnessed();
    f.advance();
    f.interrupt('standby-offline');
    await expect(f.source.mirror.tick()).rejects.toBeDefined();
    await expect(f.target.mirror.tick()).rejects.toBeDefined();
    expect(await f.status()).toMatchObject({ phase: 'ready', version: 0 });
    await f.source.append(post('still here'));
    expect(await f.source.history()).toEqual(['still here']);
  });
  test.each(['after-grant', 'after-settle'] as const)(
    'reconciles %s after both source and witness restart',
    async (fault) => {
      const f = await witnessed();
      const message = post('receipt');
      f.interrupt(fault);
      await expect(f.source.append(message)).rejects.toBeDefined();
      f.source.close();
      f.restartWitness!();
      expect(await f.witnessStatus!()).toMatchObject(
        fault === 'after-grant'
          ? { phase: 'granted', version: 0 }
          : { phase: 'ready', version: 1 },
      );
      f.advance();
      await expect(f.target.mirror.tick()).rejects.toBeDefined();
      await expect(f.target.open()).rejects.toBeDefined();
      f.interrupt(undefined);
      const source = f.startSource();
      await source.mirror.tick();
      await source.append(message);
      await source.mirror.tick();
      f.advance();
      await f.target.mirror.tick();
      expect(await f.target.history()).toEqual(['receipt']);
    },
  );
  test('a lost promotion response permanently fences source admission and permits only the same takeover', async () => {
    const f = await witnessed();
    f.advance();
    f.interrupt('after-promote');
    await expect(f.target.mirror.tick()).rejects.toBeDefined();
    await expect(f.target.open()).rejects.toBeDefined();
    f.restartWitness!();
    f.interrupt(undefined);
    await expect(f.source.append(post('late source'))).rejects.toBeDefined();
    expect(await f.source.history()).toEqual([]);
    const retry = f.target.mirror.tick();
    await f.target.mirror.tick();
    expect(await f.status()).toMatchObject({ phase: 'active' });
    await retry;
    await f.target.append(post('successor'));
    expect(await f.target.history()).toEqual(['successor']);
  });
  test('checks the dedicated witness pairing again on each grant', async () => {
    const f = await witnessed();
    f.revokeWitness!('source');
    await expect(f.source.append(post('revoked'))).rejects.toBeDefined();
    expect(await f.source.history()).toEqual([]);
  });
});
