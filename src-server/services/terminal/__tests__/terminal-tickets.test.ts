import { TERMINAL_TICKET_PATTERN } from '@kontourai/station-contracts/terminal-transport';
import { expect, test } from 'vitest';
import { runInPinnedHostScope } from '../../../security/pinned-host-scope.js';
import { TerminalTickets } from '../terminal-tickets.js';

test('a ticket is redeemed once, for the principal that minted it', () => {
  const tickets = new TerminalTickets<string>();
  const minted = tickets.mint('phone-request', 'device:phone')!;
  expect(minted.ticket).toMatch(TERMINAL_TICKET_PATTERN);
  expect(tickets.redeem(minted.ticket)).toEqual({
    principal: 'phone-request',
    identity: 'device:phone',
  });
  expect(tickets.redeem(minted.ticket)).toBeUndefined();
});

test('an expired ticket is refused and consumed', () => {
  let now = 0;
  const tickets = new TerminalTickets<string>({ now: () => now, ttlMs: 10 });
  const minted = tickets.mint('p', 'device:p')!;
  expect(minted.expiresAt).toBe(10);
  now = 10;
  expect(tickets.redeem(minted.ticket)).toBeUndefined();
  now = 0;
  expect(tickets.redeem(minted.ticket)).toBeUndefined();
});

test('outstanding tickets are bounded per identity and in total; expiry frees them', () => {
  let now = 0;
  const tickets = new TerminalTickets<string>({
    now: () => now,
    ttlMs: 10,
    maxPerIdentity: 2,
    maxOutstanding: 3,
  });
  expect(tickets.mint('a', 'device:a')).toBeDefined();
  expect(tickets.mint('a', 'device:a')).toBeDefined();
  expect(tickets.mint('a', 'device:a')).toBeUndefined();
  expect(tickets.mint('b', 'device:b')).toBeDefined();
  expect(tickets.mint('c', 'device:c')).toBeUndefined();
  now = 10;
  expect(tickets.mint('c', 'device:c')).toBeDefined();
});

test('malformed and unknown tickets redeem nothing', () => {
  const tickets = new TerminalTickets<string>();
  tickets.mint('p', 'device:p');
  expect(tickets.redeem('')).toBeUndefined();
  expect(tickets.redeem('x'.repeat(43))).toBeUndefined();
  expect(tickets.redeem('not a ticket, with spaces')).toBeUndefined();
});

test('a ticket is redeemed only on the opening of the listener that minted it (#6019)', () => {
  // The store's own rule. That production listeners and the ticket route
  // supply this scope is shown over HTTP and WebSocket in
  // pinned-host-enrollment.test.ts.
  const tickets = new TerminalTickets<string>();
  const PIN = 'A'.repeat(43);
  const on = <T>(listener: string, run: () => T) =>
    runInPinnedHostScope(PIN, run, listener);

  const pinned = on('first', () => tickets.mint('p', 'device:p')!);
  expect(tickets.redeem(pinned.ticket)).toBeUndefined();
  const restarted = on('first', () => tickets.mint('p', 'device:p')!);
  expect(on('second', () => tickets.redeem(restarted.ticket))).toBeUndefined();
  const same = on('first', () => tickets.mint('p', 'device:p')!);
  expect(on('first', () => tickets.redeem(same.ticket))).toEqual({
    principal: 'p',
    identity: 'device:p',
  });

  const plain = tickets.mint('q', 'device:q')!;
  expect(on('first', () => tickets.redeem(plain.ticket))).toBeUndefined();
  // Consumed by that refusal.
  expect(tickets.redeem(plain.ticket)).toBeUndefined();
});
