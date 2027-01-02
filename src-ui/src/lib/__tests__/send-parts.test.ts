/** @vitest-environment jsdom */
import { expect, test } from 'vitest';
import { loadSendPart } from '../send-parts';

/**
 * Every part a message needs, through the real loading function. Tests of
 * sending replace that function to make a part fail, so they would not notice
 * if it changed its shape without its callers: then no message could be sent.
 */
const PARTS: Record<keyof typeof loadSendPart, () => Promise<object>> = {
  quotes: () => import('../../utils/quote-composition'),
  mentions: () => import('../../components/chat/composer-mention-wire'),
  citations: () => import('../../utils/citations'),
  queue: () => import('../outboundQueue'),
  delivery: () => import('../deliveryLookup'),
  dispatch: () => import('../composerForegroundDispatch'),
  autopilot: () => import('../startAutopilot'),
};

test.each(Object.keys(PARTS) as Array<keyof typeof PARTS>)(
  'the part for %s arrives, and is the same one each time',
  async (name) => {
    const part = await loadSendPart[name]();
    expect(part).toBe(await PARTS[name]());
    // The browser's queue above all: two would not know of each other's messages.
    expect(await loadSendPart[name]()).toBe(part);
  },
  20_000,
);
