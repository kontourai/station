/**
 * People can share an address, so a peer's failed attempts limit only the
 * credentials that fail. Drives real sockets against the production listener.
 */
import { once } from 'node:events';
import { REMOTE_AUTH_PROTOCOL_VERSION } from '@kontourai/station-contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import {
  RuntimeAuthFailureLimiter,
  type RuntimePeerClass,
} from '../../../security/runtime-request-security.js';
import { attachVoiceWebSocket } from '../voice.js';

const VALID = 'v'.repeat(43);
const listeners: WebSocketServer[] = [];
afterEach(async () => {
  for (const wss of listeners.splice(0))
    await new Promise<void>((resolve) => wss.close(() => resolve()));
});

async function startVoice(peerClass: RuntimePeerClass) {
  const voiceService = {
    createSession: vi.fn(),
    getActiveCount: vi.fn(() => 0),
  };
  const limiter = new RuntimeAuthFailureLimiter();
  const wss = attachVoiceWebSocket(0, voiceService as never, '127.0.0.1', {
    verifyCredential: (credential) => credential === VALID,
    recognizesDeviceCredential: () => true,
    classifyPeer: () => peerClass,
    limiter,
  })!;
  listeners.push(wss);
  await once(wss, 'listening');
  const { port } = wss.address() as { port: number };
  for (let i = 0; i < 10; i++) limiter.recordFailure('127.0.0.1');
  return { voiceService, limiter, port };
}

/** The close code, or `'accepted'` once a session starts. */
async function open(
  { port, voiceService }: Awaited<ReturnType<typeof startVoice>>,
  credential: string,
  carriage: 'cookie' | 'frame',
) {
  const before = voiceService.createSession.mock.calls.length;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`, {
    ...(carriage === 'cookie'
      ? { headers: { Cookie: `station-device=${credential}` } }
      : {}),
  });
  const closed = new Promise<number>((resolve) => ws.once('close', resolve));
  await once(ws, 'open');
  if (carriage === 'frame')
    ws.send(
      JSON.stringify({
        type: 'auth',
        protocolVersion: REMOTE_AUTH_PROTOCOL_VERSION,
        credential,
      }),
    );
  const outcome = await Promise.race([
    closed,
    vi
      .waitFor(() => {
        if (voiceService.createSession.mock.calls.length === before)
          throw new Error('not yet');
      })
      .then(
        () => 'accepted' as const,
        () => closed,
      ),
  ]);
  ws.terminate();
  return outcome;
}

describe('voice from an address with too many failed attempts', () => {
  it.each([
    ['cookie', 'loopback'],
    ['frame', 'remote'],
  ] as const)(
    'accepts a valid %s and still refuses a wrong one',
    async (carriage, peerClass) => {
      const voice = await startVoice(peerClass);
      expect(await open(voice, 'x'.repeat(43), carriage)).toBe(4429);
      expect(await open(voice, VALID, carriage)).toBe('accepted');
      // A valid session does not reset the address's limit.
      expect(await open(voice, 'x'.repeat(43), carriage)).toBe(4429);
    },
  );
});
