import type { InstallationRecord } from '@kontourai/station-contracts/acp';
import { describe, expect, test } from 'vitest';
import {
  type InstallationEvent,
  move,
  nextNumber,
} from '../installation-record.js';

const NOW = 'start.7';
const tool = { id: 'goose', name: 'Goose' };
const at = (state: InstallationRecord['state'], more = {}) =>
  ({ state, number: NOW, ...more }) as InstallationRecord;
/** Every state there is, with what makes a difference in it. */
const STATES: Record<string, InstallationRecord> = {
  none: at('none'),
  preparing: at('preparing', { tool }),
  running: at('running', { tool, terminalId: 't' }),
  'ending, no process yet': at('ending', { tool }),
  ending: at('ending', { tool, terminalId: 't' }),
  "ending, can't tell": at('ending', { tool, terminalId: 't', unclear: true }),
  ended: at('ended', { tool, terminalId: 't', result: { exitCode: 0 } }),
  'a download, preparing': at('preparing', { tool, download: true }),
  'a download, running': at('running', { tool, download: true }),
  'a download, ending': at('ending', { tool, download: true }),
  'one that can’t be stopped': at('running', {
    tool,
    download: true,
    cannotStop: true,
  }),
};
const result = { exitCode: 3 };
const EVENTS: Record<string, InstallationEvent> = {
  start: { kind: 'start', number: NOW, tool, startedFrom: 'phone' },
  stop: { kind: 'stop', number: NOW },
  begun: { kind: 'begun', number: NOW, terminalId: 't' },
  'not begun': { kind: 'not-begun', number: NOW, reason: 'No App Installer' },
  gone: { kind: 'gone', number: NOW, result },
  "can't tell": { kind: 'unclear', number: NOW },
  clear: { kind: 'clear', number: NOW },
};
/** The table, as it was agreed: from, event, to. Nothing else exists. */
const ARROWS: [string, string, string, string][] = [
  ['none', 'start', 'preparing', 'start.8'],
  ['ended', 'start', 'preparing', 'start.8'],
  // Nothing is stopped, but whatever was sent before it matches no more.
  ['none', 'stop', 'none', 'start.8'],
  ['ended', 'stop', 'ended', 'start.8'],
  ['preparing', 'begun', 'running', NOW],
  ['preparing', 'not begun', 'ended', NOW],
  ['preparing', 'stop', 'ending', NOW],
  ['running', 'stop', 'ending', NOW],
  ['running', 'gone', 'ended', NOW],
  ['running', "can't tell", 'ending', NOW],
  ['ending, no process yet', 'begun', 'ending', NOW],
  ['ending, no process yet', 'not begun', 'ended', NOW],
  ['ending', 'gone', 'ended', NOW],
  ['ending', "can't tell", 'ending', NOW],
  ["ending, can't tell", 'gone', 'ended', NOW],
  ["ending, can't tell", 'clear', 'ended', NOW],
  // Station's own download has no process; some can't be stopped.
  ['a download, preparing', 'begun', 'running', NOW],
  ['a download, preparing', 'not begun', 'ended', NOW],
  ['a download, preparing', 'stop', 'ending', NOW],
  ['a download, running', 'stop', 'ending', NOW],
  ['a download, running', 'gone', 'ended', NOW],
  ['a download, ending', 'begun', 'ending', NOW],
  ['a download, ending', 'not begun', 'ended', NOW],
  ['a download, ending', 'gone', 'ended', NOW],
  ['one that can’t be stopped', 'gone', 'ended', NOW],
];

describe('the record of installations', () => {
  test.each(
    Object.keys(STATES).flatMap((from) =>
      Object.keys(EVENTS).map((event) => [from, event] as const),
    ),
  )('%s + %s: only what the table says', (from, event) => {
    const record = STATES[from] as InstallationRecord;
    const before = structuredClone(record);
    const next = move(record, EVENTS[event] as InstallationEvent);
    const arrow = ARROWS.find(([a, b]) => a === from && b === event);
    expect(next && [next.state, next.number]).toEqual(
      arrow ? [arrow[2], arrow[3]] : null,
    );
    // The record itself is never touched, only replaced.
    expect(record).toEqual(before);
    // One that says "can't tell" is always in `ending`, and says it no longer
    // once it has ended.
    if (next?.unclear) expect(next.state).toBe('ending');
  });

  test.each(Object.keys(EVENTS))('%s with another number: nothing', (event) => {
    for (const number of ['start.6', 'start.8', 'other.7', '7', ''])
      for (const record of Object.values(STATES))
        expect(
          move(record, { ...(EVENTS[event] as InstallationEvent), number }),
        ).toBeNull();
  });

  test('of two starts with the same number one wins, and a repeated one never does', () => {
    const start = EVENTS.start as InstallationEvent;
    const first = move(at('none'), start) as InstallationRecord;
    expect(first).toEqual({
      state: 'preparing',
      number: 'start.8',
      tool,
      startedFrom: 'phone',
    });
    expect(move(first, start)).toBeNull();
    const over = move(first, {
      kind: 'not-begun',
      number: 'start.8',
      reason: 'x',
    }) as InstallationRecord;
    expect(move(over, start)).toBeNull();
  });

  test('a download says that it can’t be stopped, until it is over', () => {
    const start = {
      ...(EVENTS.start as InstallationEvent),
      cannotStop: true,
    } as InstallationEvent;
    const number = 'start.8';
    const begun = move(move(at('none'), start) as InstallationRecord, {
      kind: 'begun',
      number,
    }) as InstallationRecord;
    expect(begun).toEqual({
      state: 'running',
      number,
      tool,
      startedFrom: 'phone',
      cannotStop: true,
    });
    const over = move(begun, { kind: 'gone', number, result });
    expect(over).not.toHaveProperty('cannotStop');
  });

  test('a start that arrives after Stop starts nothing', () => {
    const after = move(at('none'), EVENTS.stop as InstallationEvent);
    expect(
      move(after as InstallationRecord, EVENTS.start as InstallationEvent),
    ).toBeNull();
  });

  test('says how it ended', () => {
    const end = (from: string, event: string) =>
      move(
        STATES[from] as InstallationRecord,
        EVENTS[event] as InstallationEvent,
      )?.result;
    expect(end('running', 'gone')).toEqual(result);
    expect(end('ending', 'gone')).toEqual({ exitCode: null, stopped: true });
    expect(end('preparing', 'not begun')).toEqual({
      exitCode: null,
      reason: 'No App Installer',
    });
    expect(end("ending, can't tell", 'clear')).toEqual({
      exitCode: null,
      cleared: true,
    });
  });

  test('numbers count on, whatever stands before the counter', () => {
    expect(nextNumber('a.b.9')).toBe('a.b.10');
  });
});
