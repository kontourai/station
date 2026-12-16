import { readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CreateInput } from '@kontourai/corpus-store';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  ChatMemoryCaptureDenied,
  ChatMemoryPolicy,
} from '../chat-memory-policy.js';

const makeTempDir = trackTempDirs();
const note: CreateInput = {
  type: 'raw',
  title: 'Example',
  body: 'A note',
  category: 'memory',
  provenance: {
    agent: 'review',
    session_id: 'other',
    source_refs: ['other', 'first'].map((session_id) => ({
      kind: 'session-transcript',
      harness: 'codex',
      session_id,
      transcript_ref: 'transcript',
    })),
  },
};

test('a successor inherits the owner’s choice across restart and pending capture checks all sources again', () => {
  const home = makeTempDir('station-chat-mode-');
  const policy = () =>
    new ChatMemoryPolicy(home, (id) =>
      ['first', 'second'].includes(id) ? 'chat' : id,
    );
  const current = policy();
  const capture = current.captureGuard('owner', note);
  capture();
  current.set('owner', 'first', 'read-only');
  expect(() => capture()).toThrow(ChatMemoryCaptureDenied);
  const restarted = policy();
  expect(restarted.read('owner', 'second')).toEqual({ mode: 'read-only' });
  expect(restarted.allowsRead('owner', 'second')).toBe(true);
  restarted.set('owner', 'chat', 'temporary');
  expect(current.allowsRead('owner', 'first')).toBe(false);
  expect(current.allowsRead('other', 'first')).toBe(true);
  expect(current.allowsRead('owner', 'other')).toBe(true);
  expect(capture).toThrow(ChatMemoryCaptureDenied);
  restarted.set('owner', 'second', 'normal');
  capture();
});

test('unreadable chat settings refuse both private reads and capture', () => {
  const home = makeTempDir('station-chat-mode-');
  const policy = new ChatMemoryPolicy(home, (id) => id);
  policy.set('owner', 'first', 'temporary');
  const dir = join(home, 'knowledge', 'chat-memory');
  const files = readdirSync(dir);
  expect(files).toHaveLength(1);
  writeFileSync(join(dir, files[0]!), JSON.stringify({ mode: 'unknown' }));
  expect(policy.allowsRead('owner', 'first')).toBe(false);
  expect(policy.captureGuard('owner', note)).toThrow();
});

test('a repeated first send can keep its restriction but a competing start cannot replace it', () => {
  const policy = new ChatMemoryPolicy(
    makeTempDir('station-chat-mode-'),
    (id) => id,
  );
  policy.initialize('owner', 'first', 'temporary');
  policy.initialize('owner', 'first', 'temporary');
  expect(() => policy.initialize('owner', 'first', 'read-only')).toThrow(
    /different/,
  );
  expect(policy.allowsRead('owner', 'first')).toBe(false);
});

test('a missing primary cannot restore permissions from an older setting', () => {
  const home = makeTempDir('station-chat-mode-');
  const policy = new ChatMemoryPolicy(home, (id) => id);
  policy.set('owner', 'first', 'normal');
  policy.set('owner', 'first', 'temporary');
  const dir = join(home, 'knowledge', 'chat-memory');
  const primary = readdirSync(dir).find((file) => file.endsWith('.json'))!;
  unlinkSync(join(dir, primary));
  expect(policy.allowsRead('owner', 'first')).toBe(false);
  expect(policy.captureGuard('owner', note)).toThrow(/Missing/);
  expect(() => policy.initialize('owner', 'first', 'read-only')).toThrow(
    /Missing/,
  );
});

test('a Task room binding overrides Normal mode on read and on a held mixed-source capture', () => {
  let bound = false;
  const policy = new ChatMemoryPolicy(
    makeTempDir('station-chat-mode-'),
    (id) => id,
    (id) => !bound || id !== 'first',
  );
  const capture = policy.captureGuard('owner', note);
  capture();
  expect(policy.allowsRead('owner', 'first')).toBe(true);
  bound = true;
  expect(policy.allowsRead('owner', 'first')).toBe(false);
  expect(policy.allowsRead('owner', 'other')).toBe(true);
  expect(capture).toThrow(ChatMemoryCaptureDenied);
});
