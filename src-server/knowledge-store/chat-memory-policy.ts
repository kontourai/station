import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CreateInput } from '@kontourai/corpus-store';
import {
  CHAT_MEMORY_MODES,
  type ChatMemoryMode,
  type InitialChatMemoryMode,
} from '@kontourai/station-contracts/knowledge-memory';
import { z } from 'zod/v3';
import { ownerIdsFor } from '../services/identity/operator-owner.js';
import { JsonFileStore } from '../services/infra/json-store.js';
import { assertExistingPathInside } from '../utils/path-containment.js';
import {
  decodeMemoryEnvelope,
  MEMORY_CLAIM_CATEGORY,
} from './memory-envelope.js';

export const chatMemorySettings = z
  .object({ mode: z.enum(CHAT_MEMORY_MODES) })
  .strict();

/** A durable chat can outlive its engine session. Every session resolves back to the same preference. */
const STRICTNESS: Record<ChatMemoryMode, number> = {
  normal: 0,
  'read-only': 1,
  temporary: 2,
};

export class ChatMemoryPolicy {
  constructor(
    private readonly home: string,
    private readonly conversationOf: (sessionId: string) => string,
    private readonly privateAudience: (sessionId: string) => boolean = () =>
      true,
  ) {}

  private path(owner: string, id: string) {
    const digest = createHash('sha256')
      .update(JSON.stringify([owner, this.conversationOf(id)]))
      .digest('hex');
    const path = join(this.home, 'knowledge', 'chat-memory', digest + '.json');
    assertExistingPathInside(this.home, path, 'Chat memory settings');
    return path;
  }

  private file(path: string) {
    return new JsonFileStore<{ mode: ChatMemoryMode }>(
      path,
      { mode: 'normal' },
      {
        durableAtomicWrite: true,
        onCorruption: 'throw',
        maxReadBytes: 1024,
      },
    );
  }

  private readOne(owner: string, id: string) {
    const path = this.path(owner, id);
    // A previous setting can grant more access. Never recover a missing
    // primary by authorizing the older choice.
    if (!existsSync(path) && existsSync(path + '.previous'))
      throw new Error('Missing chat memory setting.');
    return this.file(path).read((text) =>
      chatMemorySettings.parse(JSON.parse(text)),
    );
  }

  /**
   * RD-2: a chat one of the operator's devices set is stored under that
   * device's id. For the operator every such setting counts, and the
   * strictest wins, so an old temporary chat stays temporary.
   */
  read(owner: string, id: string) {
    let strictest = this.readOne(owner, id);
    for (const other of ownerIdsFor(owner)) {
      if (other === owner || !existsSync(this.path(other, id))) continue;
      const setting = this.readOne(other, id);
      if (STRICTNESS[setting.mode] > STRICTNESS[strictest.mode])
        strictest = setting;
    }
    return strictest;
  }

  set(owner: string, id: string, mode: ChatMemoryMode) {
    this.file(this.path(owner, id)).write({ mode });
    // The operator's older settings for this chat follow the new choice.
    for (const other of ownerIdsFor(owner))
      if (other !== owner && existsSync(this.path(other, id)))
        this.file(this.path(other, id)).write({ mode });
  }

  /** A first send can be retried before a Session is recorded. A second
   * send must not overwrite the first choice during that interval. */
  initialize(owner: string, id: string, mode: InitialChatMemoryMode) {
    const current = this.read(owner, id).mode;
    if (current === mode) return;
    if (current !== 'normal')
      throw new Error('A different chat memory setting is already in use.');
    this.set(owner, id, mode);
  }

  allowsRead(owner: string, id: string) {
    try {
      return (
        this.privateAudience(id) && this.read(owner, id).mode !== 'temporary'
      );
    } catch {
      return false;
    }
  }

  /** Check every attributed session, including mixed-source proposals. A manual note may have none. */
  captureGuard(owner: string, candidate: CreateInput) {
    const { session_id, source_refs } = candidate.provenance;
    const sessions = new Set(source_refs?.map((source) => source.session_id));
    if (session_id) sessions.add(session_id);
    if (candidate.category === MEMORY_CLAIM_CATEGORY) {
      const envelope = decodeMemoryEnvelope(candidate.body);
      if (envelope?.sittingId) sessions.add(envelope.sittingId);
      if (envelope) sessions.add(envelope.claim.source.ref);
    }
    return () => {
      for (const id of sessions) {
        if (
          !this.privateAudience(id) ||
          this.read(owner, id).mode !== 'normal'
        ) {
          throw new ChatMemoryCaptureDenied();
        }
      }
    };
  }
}

export class ChatMemoryCaptureDenied extends Error {}
