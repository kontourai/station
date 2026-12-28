import { describe, expect, test } from 'vitest';
import {
  peerUnderstandsStationPrincipals,
  translateStationPrincipalsForOlderPeer,
} from '../peer-principal-compat.js';

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: 201,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
  });

describe('RD-10 across versions: what an older remote Station reads', () => {
  test('its own principal, as an object or an id, reads in the older human form', async () => {
    const translated = await translateStationPrincipalsForOlderPeer(
      json({
        principal: { kind: 'station', id: 'station:peer-1', display: 'Peer' },
        sessions: [{ ownerUserId: 'station:peer-1', title: 'Delegated' }],
      }),
      'peer-1',
    );
    expect(translated.status).toBe(201);
    expect(await translated.json()).toEqual({
      principal: { kind: 'human', id: 'human:device:peer-1', display: 'Peer' },
      sessions: [{ ownerUserId: 'human:device:peer-1', title: 'Delegated' }],
    });
  });

  test('nothing else changes: another Station’s id string, an authority label, non-JSON and streams', async () => {
    const body = {
      authority: 'station:environment-a',
      owner: 'station:another-peer',
      note: 'station: is a word here',
    };
    expect(
      await (
        await translateStationPrincipalsForOlderPeer(json(body), 'peer-1')
      ).json(),
    ).toEqual(body);
    const text = new Response('station:peer-1', {
      headers: { 'Content-Type': 'text/plain' },
    });
    expect(await translateStationPrincipalsForOlderPeer(text, 'peer-1')).toBe(
      text,
    );
    const stream = new Response('data: {"id":"station:peer-1"}\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
    expect(await translateStationPrincipalsForOlderPeer(stream, 'peer-1')).toBe(
      stream,
    );
  });

  test('a peer declares the kind to read it unchanged', () => {
    expect(peerUnderstandsStationPrincipals('station')).toBe(true);
    expect(peerUnderstandsStationPrincipals('agent, Station')).toBe(true);
    expect(peerUnderstandsStationPrincipals(undefined)).toBe(false);
    expect(peerUnderstandsStationPrincipals('stations')).toBe(false);
  });
});
