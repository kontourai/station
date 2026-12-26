import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { EventStore } from '../event-store.js';

const temp = trackTempDirs();
const now = '2026-10-07T20:00:00.000Z';

function session(store: EventStore, id: string) {
  store.upsertSession({
    threadId: id,
    provider: 'claude',
    status: 'ready',
    createdAt: now,
    updatedAt: now,
  });
}

describe('durable native ownership', () => {
  test('a reserved return fences both aliases until retirement; restart preserves the current owner', () => {
    const path = join(temp('native-session-owner-'), 'events.sqlite');
    let store = new EventStore(path);
    try {
      session(store, 'root');
      store.claimNativeSessionIdentity(
        'native-private-identity',
        'root',
        false,
        'engine-id',
      );
      store.reserveNextConversationSession({
        conversationId: 'root',
        predecessorSessionId: 'root',
        proposedSessionId: 'other-engine',
        createdAt: now,
      });
      session(store, 'other-engine');
      store.reserveConversationHandoff({
        conversationId: 'root',
        predecessorSessionId: 'other-engine',
        sessionId: 'return',
        idempotencyKey: 'return-1',
        targetAgentId: 'claude',
        targetEnvironmentId: 'station',
        messageDigest: 'same-message',
        nativeReturnSourceSessionId: 'root',
        nativeReturnSourceEventId: 'root-completed',
        createdAt: now,
      });
      expect(() => store.assertNativeSessionMutable('root')).toThrow(
        'owned by another',
      );
      expect(store.nativeSessionReservedFor('root', 'return')).toBe(true);
      expect(store.nativeSessionReservedFor('root', 'unrelated')).toBe(false);
      // What resumes the conversation goes along with the reservation. Until
      // the transfer is confirmed, neither side counts as lost.
      session(store, 'return');
      expect(store.readSessionByThread('return')?.resumeCursor).toBe(
        'engine-id',
      );
      expect(store.nativeConversationLost('return')).toBe(false);
      expect(store.nativeConversationLost('root')).toBe(false);
      expect(() =>
        store.claimNativeSessionIdentity('native-private-identity', 'return'),
      ).toThrow();
      expect(() => store.completeNativeReturnRetirement('return')).toThrow(
        'not confirmed',
      );
      store.recordNativeSessionRetired('root');
      store.completeNativeReturnRetirement('return');
      store.claimNativeSessionIdentity('native-private-identity', 'return');
      store.close();
      store = new EventStore(path);
      expect(() => store.assertNativeSessionMutable('root')).toThrow(
        'owned by another',
      );
      expect(() =>
        store.claimNativeSessionIdentity(
          'native-private-identity',
          'unrelated',
        ),
      ).toThrow('owned by another');
      expect(store.nativeSessionOwnedBy('return')).toBe(true);
      expect(store.nativeSessionReservedFor('root', 'return')).toBe(true);
      expect(store.nativeSessionReservedFor('root', 'unrelated')).toBe(false);
    } finally {
      store.close();
    }
  });

  test('what resumes the engine conversation is stored with the tie, and no later report erases it', () => {
    const path = join(temp('native-session-cursor-'), 'events.sqlite');
    let store = new EventStore(path);
    try {
      session(store, 'root');
      store.claimNativeSessionIdentity('native', 'root', false, 'engine-id');
      // As the events of a running first turn do: they don't know it yet.
      session(store, 'root');
      // A hard stop right here.
      store.close();
      store = new EventStore(path);
      expect(store.readSessionByThread('root')?.resumeCursor).toBe('engine-id');
      expect(store.nativeConversationLost('root')).toBe(false);

      // The engine names a new one later: the older one never comes back.
      store.upsertSession({
        ...store.readSessionByThread('root')!,
        resumeCursor: 'engine-id-2',
      });
      session(store, 'root');
      expect(store.readSessionByThread('root')?.resumeCursor).toBe(
        'engine-id-2',
      );

      // A Session that let go of its engine conversation keeps no cursor.
      store.recordNativeSessionRetired('root');
      session(store, 'root');
      expect(store.readSessionByThread('root')?.resumeCursor).toBeUndefined();
      expect(store.nativeConversationLost('root')).toBe(false);
    } finally {
      store.close();
    }
  });

  test('a tie without what resumes it is lost; a Session that never had one is not', () => {
    const store = new EventStore(
      join(temp('native-session-lost-'), 'events.sqlite'),
    );
    try {
      session(store, 'free');
      expect(store.nativeConversationLost('free')).toBe(false);
      session(store, 'root');
      store.claimNativeSessionIdentity('native', 'root');
      expect(store.nativeConversationLost('root')).toBe(true);
    } finally {
      store.close();
    }
  });

  test('an ordinary same-engine successor cannot claim a still-live source identity', () => {
    const store = new EventStore(
      join(temp('native-session-successor-'), 'events.sqlite'),
    );
    try {
      session(store, 'root');
      store.claimNativeSessionIdentity('native-private-identity', 'root');
      store.reserveNextConversationSession({
        conversationId: 'root',
        predecessorSessionId: 'root',
        proposedSessionId: 'successor',
        createdAt: now,
      });
      expect(() =>
        store.claimNativeSessionIdentity(
          'native-private-identity',
          'successor',
        ),
      ).toThrow('owned by another');
      store.recordNativeSessionRetired('root');
      store.claimNativeSessionIdentity('native-private-identity', 'successor');
      expect(() => store.assertNativeSessionMutable('root')).toThrow(
        'owned by another',
      );
      expect(() => store.assertNativeSessionMutable('successor')).not.toThrow();
      expect(() =>
        store.claimNativeSessionIdentity(
          'another-native-identity',
          'successor',
        ),
      ).toThrow('silently change');
    } finally {
      store.close();
    }
  });
});
