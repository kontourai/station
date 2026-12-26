import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY } from '../../orchestration/conversation-acknowledgement-store.js';
import { ConversationWorkStateStore } from '../../orchestration/conversation-work-state-store.js';
import { FileAttentionSnoozeStore } from '../attention-snooze-store.js';
import {
  entrySnoozeKey,
  PersonalSnoozes,
  type SnoozeSubject,
} from '../personal-snoozes.js';

const tempDir = trackTempDirs();
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const as = (userId: string) =>
  sessionReadAuthorityFromRequest(userId, undefined, undefined);
const computer = as('human:local:operator');
const phone = as('human:device:phone');
const guest = as('human:guest');
const chat: SnoozeSubject = {
  id: 'needs_input:t1',
  key: 'chat',
  since: at(-10),
};

/** `former`: what `attention-snoozes.json` held before the update. */
function home(former?: Record<string, Record<string, object>>) {
  const directory = tempDir('personal-snoozes-');
  const formerFile = join(directory, 'attention-snoozes.json');
  if (former)
    writeFileSync(formerFile, JSON.stringify({ version: 1, snoozes: former }));
  const store = new ConversationWorkStateStore(directory);
  return {
    store,
    formerSnoozes: () =>
      existsSync(formerFile)
        ? JSON.parse(readFileSync(formerFile, 'utf8')).snoozes
        : {},
    snoozes: new PersonalSnoozes(
      store,
      new FileAttentionSnoozeStore(directory),
      (id) => id === 'phone',
    ),
  };
}

test("a snooze is the person's, on each of their devices and nobody else's", () => {
  const { snoozes } = home();
  snoozes.change(phone, 'chat', NOW + 60_000, NOW);
  expect(snoozes.read(computer, [chat], NOW).get(chat.id)).toBe(at(1));
  expect(snoozes.read(guest, [chat], NOW).size).toBe(0);
  snoozes.change(computer, 'chat', null, NOW);
  expect(snoozes.read(phone, [chat], NOW).size).toBe(0);
});

test('a caller that is no person can put nothing off', () => {
  const { snoozes, store } = home();
  expect(
    snoozes.change(as('service:automation'), 'chat', NOW + 60_000, NOW),
  ).toBe(false);
  expect(store.readSnoozes('service:automation')).toEqual({});
});

test('ends when its time comes, or at once when something new asks', () => {
  const { snoozes, store } = home();
  snoozes.change(computer, 'chat', NOW + 60_000, NOW);
  expect(snoozes.read(computer, [chat], NOW + 60_000).size).toBe(0);
  // Two entries of the chat, one of them new: the chat is awake, not half of it.
  const both = [chat, { ...chat, id: 'gate', since: at(0.5) }];
  expect(snoozes.read(computer, both, NOW + 40_000).size).toBe(0);
  // Home and the chat list read this record.
  const [kept] = Object.values(
    store.readSnoozes(PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY),
  );
  expect(kept.until).toBeNull();
  expect(kept.revision).toBe(2);
});

test('holds for alerts until something newer needs the person', () => {
  const { snoozes, store } = home();
  snoozes.change(computer, 'chat', NOW + 60_000, NOW);
  // A finished answer needs nobody.
  expect(snoozes.holds(phone, 'chat', undefined, NOW + 1000)).toBe(true);
  expect(snoozes.holds(phone, 'chat', at(-1), NOW + 1000)).toBe(true);
  expect(snoozes.holds(phone, 'chat', at(0.5), NOW + 40_000)).toBe(false);
  expect(snoozes.holds(phone, 'chat', undefined, NOW + 60_000)).toBe(false);
  expect(snoozes.holds(guest, 'chat', undefined, NOW + 1000)).toBe(false);
  expect(snoozes.holds(phone, 'other', undefined, NOW + 1000)).toBe(false);

  const told: string[] = [];
  store.onSnoozesChanged(() => told.push('changed'));
  store.reopen(['other']);
  expect(told).toEqual([]);
  store.reopen(['chat']);
  expect(told).toEqual(['changed']);
  expect(snoozes.holds(phone, 'chat', undefined, NOW + 1000)).toBe(false);
});

test('former snoozes of every sign-in are taken over, and the later time wins', () => {
  const { snoozes, formerSnoozes } = home({
    'human:local:operator': { [chat.id]: { version: at(-5), until: at(30) } },
    'human:device:phone': { [chat.id]: { version: at(-5), until: at(90) } },
    'human:guest': { [chat.id]: { version: at(-5), until: at(200) } },
  });
  expect(snoozes.read(computer, [chat], NOW).get(chat.id)).toBe(at(90));
  expect(Object.keys(formerSnoozes())).toEqual(['human:guest']);
  expect(snoozes.read(guest, [chat], NOW).get(chat.id)).toBe(at(200));
  expect(formerSnoozes()).toEqual({});
});

test('a former snooze never shortens the kept one, nor puts back what was woken', () => {
  const former = {
    'human:device:phone': { [chat.id]: { version: at(-5), until: at(30) } },
  };
  const longer = home(former);
  longer.snoozes.change(computer, 'chat', NOW + 60 * 60_000, NOW);
  expect(longer.snoozes.read(phone, [chat], NOW).get(chat.id)).toBe(at(60));

  const woken = home(former);
  woken.snoozes.change(computer, 'chat', null, NOW);
  expect(woken.snoozes.read(phone, [chat], NOW).size).toBe(0);
});

test('a former snooze of something that has asked again since is dropped', () => {
  const { snoozes, formerSnoozes } = home({
    'human:device:phone': { [chat.id]: { version: at(-20), until: at(30) } },
  });
  expect(snoozes.read(phone, [chat], NOW).size).toBe(0);
  expect(formerSnoozes()).toEqual({});
});

test('a deleted chat leaves nothing in the former snoozes, whoever made them', () => {
  const snooze = { version: at(-5), until: at(30) };
  const { store, formerSnoozes } = home({
    'human:device:phone': {
      'needs_input:codex:t1': snooze,
      'session-failed:child': snooze,
      'session-failed:codex:t10': snooze,
    },
    'human:guest': { 'review_pending:codex:t1': snooze, 'approval:n1': snooze },
  });
  store.forget(['chat', 'codex:t1', 'child']);
  expect(formerSnoozes()).toEqual({
    'human:device:phone': { 'session-failed:codex:t10': snooze },
    'human:guest': { 'approval:n1': snooze },
  });
});

test('an ended snooze of an entry without a chat leaves no record behind', () => {
  const { snoozes, store } = home();
  snoozes.change(computer, entrySnoozeKey('pairing:1'), NOW + 60_000, NOW);
  snoozes.change(computer, entrySnoozeKey('pairing:2'), NOW + 60_000, NOW);
  snoozes.change(computer, entrySnoozeKey('pairing:2'), null, NOW);
  snoozes.change(computer, 'chat', NOW + 600_000, NOW + 60_000);
  expect(
    Object.keys(store.readSnoozes(PERSONAL_OWNER_ACKNOWLEDGEMENT_KEY)),
  ).toEqual(['chat']);
});
