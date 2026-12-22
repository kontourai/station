import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  clearOrbitChatOffer,
  offerOrbitChat,
  orbitChatOfferCurrent,
  orbitChatRequests,
  readOrbitChatOffer,
  subscribeOrbitChatOffer,
} from '../../../lib/put-in-orbit';
import { actionsForSurface, buildChatActions } from '../chatHeaderActions';
import { canPutInOrbit, orbitChatCommands } from '../orbitChatCommands';

const eligible = {
  flags: new Set(['standing-agents']),
  hostConversation: true,
  canMutate: true,
  conversationId: 'chat-1',
};

describe('Put in Orbit from a chat', () => {
  afterEach(() => clearOrbitChatOffer());

  test('is offered only with the preview on, for a chat this person can change on this Station', () => {
    expect(canPutInOrbit(eligible)).toBe(true);
    expect(canPutInOrbit({ ...eligible, flags: new Set() })).toBe(false);
    expect(canPutInOrbit({ ...eligible, hostConversation: false })).toBe(false);
    expect(canPutInOrbit({ ...eligible, canMutate: false })).toBe(false);
    expect(canPutInOrbit({ ...eligible, replay: true })).toBe(false);
    expect(canPutInOrbit({ ...eligible, imported: true })).toBe(false);
    expect(
      canPutInOrbit({ ...eligible, conversationId: 'standing-agent:radar' }),
    ).toBe(false);
  });

  test('the chat menu shows one row on both surfaces, and none without the action', () => {
    const putInOrbit = vi.fn();
    const rows = buildChatActions({
      chatCommands: orbitChatCommands(putInOrbit),
      onChatSettings: vi.fn(),
    });
    for (const surface of ['desktop', 'phone'] as const)
      expect(
        actionsForSurface(rows, surface).filter(
          (row) => row.key === 'put-in-orbit',
        ),
      ).toEqual([
        expect.objectContaining({
          label: 'Put in Orbit…',
          group: 'chat',
          onSelect: putInOrbit,
        }),
      ]);
    expect(
      buildChatActions({
        chatCommands: orbitChatCommands(),
        onChatSettings: vi.fn(),
      }).some((row) => row.key === 'put-in-orbit'),
    ).toBe(false);
  });

  test('only the person’s own messages leave the chat', () => {
    expect(
      orbitChatRequests([
        { role: 'user', content: '  Compare prices.  ' },
        { role: 'assistant', content: 'Acme lists Team at $29.' },
        { role: 'system', content: 'Approved: open pricing page' },
        { role: 'user', content: 'Dismissed notice', ephemeral: true },
        { role: 'user', content: 'Old brief', rewound: true },
        { role: 'user', content: 'Check back', stationCheckBack: true },
        { role: 'user', content: 'Wake up', stationOrigin: 'automation' },
        {
          role: 'user',
          content: 'Private attachment',
          contentParts: [{ type: 'file', name: 'draft.txt' }],
        },
        { role: 'user', content: '[SYSTEM_EVENT] resume' },
        { role: 'user', content: '   ' },
        { role: 'user', content: 'Every Monday?' },
      ]),
    ).toEqual(['Compare prices.', 'Every Monday?']);
  });

  test('a long chat keeps its first message and its most recent ones', () => {
    const requests = orbitChatRequests(
      Array.from({ length: 40 }, (_, index) => ({
        role: 'user',
        content: `message ${index}`,
      })),
    );
    expect(requests).toHaveLength(12);
    expect(requests[0]).toBe('message 0');
    expect(requests.at(1)).toBe('message 29');
    expect(requests.at(-1)).toBe('message 39');
    expect(
      orbitChatRequests([{ role: 'user', content: 'x'.repeat(13_000) }])[0],
    ).toHaveLength(12_000);
  });

  test('an offer is announced, belongs to one sign-in and goes stale', () => {
    const heard = vi.fn();
    const stop = subscribeOrbitChatOffer(heard);
    offerOrbitChat({
      apiBase: 'https://a.test',
      authorityKey: 'operator',
      chatTitle: 'Pricing',
      agentSlug: 'research',
      requests: [],
    });
    expect(heard).toHaveBeenCalledTimes(1);
    const offer = readOrbitChatOffer()!;
    const scope = { apiBase: 'https://a.test', authorityKey: 'operator' };
    expect(orbitChatOfferCurrent(offer, scope)).toBe(true);
    expect(
      orbitChatOfferCurrent(offer, { ...scope, authorityKey: 'guest' }),
    ).toBe(false);
    expect(
      orbitChatOfferCurrent(offer, { ...scope, apiBase: 'https://b.test' }),
    ).toBe(false);
    expect(orbitChatOfferCurrent(offer, scope, offer.offeredAt + 60_001)).toBe(
      false,
    );
    clearOrbitChatOffer();
    expect(readOrbitChatOffer()).toBeUndefined();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    clearOrbitChatOffer();
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
