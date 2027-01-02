import { join, relative } from 'node:path';
import type { WorkingMemoryScope } from '../../domain/conversation-memory-storage.js';

/**
 * Characters Windows refuses in a file name. Native engine conversation ids
 * carry a colon (`codex:<id>`), which NTFS reads as an alternate data stream,
 * so writing those conversations failed with ENOENT and every fork of an
 * engine chat failed on Windows. They are percent-encoded there, `%` first so
 * the encoding stays reversible. Other platforms keep the plain id: they
 * could always write it, and existing files must keep their names.
 */
const WINDOWS_RESERVED_FILE_NAME_CHARS = /[%<>:"|?*]/g;

/**
 * In the agents folder: memory of chats nobody can be named for, one folder per
 * Agent it was found under. No Agent id starts with a dot, so no Agent reads
 * it. Deleting a chat (`FileMemoryAdapter.deleteConversation`) covers it.
 */
export const SET_ASIDE_AGENT_CHATS_DIR = '.set-aside';

/** Whether an id names one file by itself: no folder, no way up, no control characters. */
export function isOnePlainPart(id: string): boolean {
  return (
    id !== '' &&
    id !== '.' &&
    id !== '..' &&
    !id.includes('/') &&
    !id.includes('\\') &&
    ![...id].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 || code === 127;
    })
  );
}

/** A conversation id that is not one plain part (`isOnePlainPart`). */
export class ConversationPathEscapeError extends Error {
  constructor() {
    super('A conversation id is one plain part of a file name');
    this.name = 'ConversationPathEscapeError';
  }
}

export class MemoryAdapterPaths {
  constructor(
    private readonly projectHomeDir: string,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  /** For every file named by a chat, so none of them can be in another place. */
  private fileName(id: string): string {
    if (!isOnePlainPart(id)) throw new ConversationPathEscapeError();
    return this.platform === 'win32'
      ? id.replace(
          WINDOWS_RESERVED_FILE_NAME_CHARS,
          (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
        )
      : id;
  }

  /** A path as it is told to a person: without where their home folder is. */
  fromHome(path: string): string {
    return relative(this.projectHomeDir, path);
  }

  getAgentsDir(): string {
    return join(this.projectHomeDir, 'agents');
  }

  getAgentMemoryDir(resourceId: string): string {
    return join(this.getAgentsDir(), resourceId, 'memory');
  }

  getConversationsDir(resourceId: string): string {
    return join(this.getAgentMemoryDir(resourceId), 'conversations');
  }

  getConversationPath(resourceId: string, conversationId: string): string {
    return join(
      this.getConversationsDir(resourceId),
      `${this.fileName(conversationId)}.json`,
    );
  }

  getSessionsDir(resourceId: string): string {
    return join(this.getAgentMemoryDir(resourceId), 'sessions');
  }

  getMessagesPath(resourceId: string, conversationId: string): string {
    return join(
      this.getSessionsDir(resourceId),
      `${this.fileName(conversationId)}.ndjson`,
    );
  }

  getWorkingMemoryDir(resourceId: string, scope: WorkingMemoryScope): string {
    return join(this.getAgentMemoryDir(resourceId), 'working', scope);
  }

  getConversationWorkingMemoryPath(
    resourceId: string,
    conversationId: string,
  ): string {
    return join(
      this.getWorkingMemoryDir(resourceId, 'conversation'),
      `${this.fileName(conversationId)}.json`,
    );
  }

  getUserWorkingMemoryPath(resourceId: string, userId: string): string {
    return join(
      this.getWorkingMemoryDir(resourceId, 'user'),
      `${this.sanitizeId(userId)}.json`,
    );
  }

  getWorkflowStatesDir(): string {
    return join(this.projectHomeDir, 'workflows', 'states');
  }

  getWorkflowStatePath(executionId: string): string {
    return join(this.getWorkflowStatesDir(), `${executionId}.json`);
  }

  sanitizeId(id: string): string {
    return id.replace(/[^a-zA-Z0-9-_]/g, '_');
  }
}
