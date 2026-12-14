import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { pairedRoomHosts } from './fixtures/project-room-continuity.js';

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
describe.skipIf(process.platform === 'win32')(
  'Project room continuity over paired Station HTTP',
  () => {
    test('only the synchronized target takes over and accepts the next message after a restart', async () => {
      const f = await fixture();
      await f.source.mirror.tick();
      await expect(f.target.open()).rejects.toBeDefined();
      const message = post('last source message');
      await f.source.append(message);
      expect(await f.status()).toMatchObject({ phase: 'ready', version: 1 });
      f.restartTarget();
      f.advance();
      await f.target.mirror.tick();
      expect(await f.status()).toMatchObject({ phase: 'active' });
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
  },
);
