/**
 * An address the operator added is for pairing alone. The credential-free
 * voice WebSocket reads the same production `stationOriginPolicy` the HTTP
 * API does, so a page on an added address passes the pairing half of that
 * policy and is refused here, while a configured origin is still admitted.
 *
 * This drives a real `ws` upgrade against the production listener.
 */
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import { stationOriginPolicy } from '../../../security/station-browser-origins.js';
import { attachVoiceWebSocket } from '../voice.js';

const ADDED = 'https://laptop.example.test';
const CONFIGURED = 'https://configured.example.test';
const STRANGER = 'https://elsewhere.example.test';
const SERVER_PORT = 47_690;

const listeners: WebSocketServer[] = [];

afterEach(async () => {
  for (const wss of listeners.splice(0))
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  delete process.env.ALLOWED_ORIGINS;
});

async function startVoice() {
  process.env.ALLOWED_ORIGINS = CONFIGURED;
  const voiceService = {
    createSession: vi.fn(),
    getActiveCount: vi.fn(() => 0),
  };
  const policy = stationOriginPolicy({
    port: SERVER_PORT,
    host: '127.0.0.1',
    pairingOnly: () => [ADDED],
  });
  const wss = attachVoiceWebSocket(0, voiceService as never, '127.0.0.1', {
    verifyCredential: () => false,
    browserOrigins: policy,
  });
  if (!wss) throw new Error('voice websocket was not created');
  listeners.push(wss);
  await once(wss, 'listening');
  const address = wss.address();
  if (!address || typeof address === 'string')
    throw new Error('missing address');
  return { voiceService, policy, port: address.port };
}

/** `'open'` when the upgrade is admitted, else the client's error text. */
async function upgrade(port: number, origin: string): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/?agent=station-voice`, {
    origin,
  });
  const outcome = await new Promise<string>((resolve) => {
    ws.once('error', (error) => resolve(error.message));
    ws.once('open', () => resolve('open'));
  });
  if (outcome === 'open') {
    ws.close();
    await once(ws, 'close');
  }
  return outcome;
}

describe('voice websocket: an added address is for pairing only', () => {
  it('refuses a page on an added address that may pair, and admits a configured origin', async () => {
    const { voiceService, policy, port } = await startVoice();
    // The same policy admits the page for pairing...
    expect(await policy.admitsForPairing(ADDED)).toBe(true);
    // ...and not for the voice socket.
    expect(await upgrade(port, ADDED)).toBe('Unexpected server response: 403');
    expect(voiceService.createSession).not.toHaveBeenCalled();
    expect(await upgrade(port, CONFIGURED)).toBe('open');
    expect(voiceService.createSession).toHaveBeenCalledTimes(1);
  });

  it('refuses an unlisted origin for both the socket and pairing', async () => {
    const { voiceService, policy, port } = await startVoice();
    expect(await policy.admitsForPairing(STRANGER)).toBe(false);
    expect(await upgrade(port, STRANGER)).toBe(
      'Unexpected server response: 403',
    );
    expect(voiceService.createSession).not.toHaveBeenCalled();
  });
});
