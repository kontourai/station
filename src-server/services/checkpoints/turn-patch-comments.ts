import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type TurnPatchComment,
  type TurnPatchCommentAnchor,
  turnPatchCommentContext,
} from '@kontourai/station-contracts/diff-comment';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { parsePatchFiles } from '@pierre/diffs';
import { JsonFileStore } from '../infra/json-store.js';

export interface TurnPatchCommentOwner {
  tenantId: string | null;
  threadId: string;
}

export interface TurnPatchCommentScope extends TurnPatchCommentOwner {
  turnId: string;
}

export class TurnPatchComments {
  constructor(private readonly home: string) {}

  list(scope: TurnPatchCommentScope, revision: string): TurnPatchComment[] {
    return this.store(scope)
      .read()
      .filter(
        (comment) =>
          comment.turnId === scope.turnId && comment.revision === revision,
      );
  }

  async create(
    scope: TurnPatchCommentScope,
    patch: { patch: string; revision: string },
    input: TurnPatchCommentAnchor & { revision: string; body: string },
    authorId: string,
    isAuthorized: () => boolean,
  ): Promise<TurnPatchComment | null> {
    if (input.revision !== patch.revision || !hasLine(patch.patch, input))
      return null;

    const path = this.path(scope);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const release = await acquireFileMutationLockAsync(`${path}.lock`);
    try {
      if (!isAuthorized()) return null;
      const store = this.store(scope);
      const comments = store.read();
      if (comments.length >= 500)
        throw new Error('This session has reached its patch comment limit');
      const comment: TurnPatchComment = {
        ...input,
        turnId: scope.turnId,
        authorId,
        id: randomUUID(),
        createdAt: new Date().toISOString(),
      };
      store.write([...comments, comment]);
      return comment;
    } finally {
      await release();
    }
  }

  async markSent(
    scope: TurnPatchCommentOwner,
    authorId: string,
    message: string,
    clientTurnId: string,
    isAuthorized: () => boolean,
  ): Promise<void> {
    const path = this.path(scope);
    if (!existsSync(path)) return;
    const release = await acquireFileMutationLockAsync(`${path}.lock`);
    try {
      if (!isAuthorized()) return;
      const store = this.store(scope);
      const comments = store.read();
      let changed = false;
      const updated = comments.map((comment) => {
        if (
          comment.sentWith ||
          comment.authorId !== authorId ||
          !`\n\n${message}\n\n`.includes(
            `\n\n${turnPatchCommentContext(comment)}\n\n`,
          )
        )
          return comment;
        changed = true;
        return { ...comment, sentWith: clientTurnId };
      });
      if (changed) store.write(updated);
    } finally {
      await release();
    }
  }

  async deleteSession(scope: TurnPatchCommentOwner): Promise<void> {
    const path = this.path(scope);
    if (!existsSync(dirname(path))) return;
    // A writer can hold the lock before the primary file exists.
    const release = await acquireFileMutationLockAsync(`${path}.lock`);
    try {
      rmSync(`${path}.previous`, { force: true });
      rmSync(path, { force: true });
    } finally {
      await release();
    }
  }

  private store(scope: TurnPatchCommentOwner) {
    return new JsonFileStore<TurnPatchComment[]>(this.path(scope), [], {
      onCorruption: 'throw',
      durableAtomicWrite: true,
    });
  }

  private path({ tenantId, threadId }: TurnPatchCommentOwner): string {
    const key = createHash('sha256')
      .update(JSON.stringify([tenantId, threadId]))
      .digest('hex');
    return join(this.home, 'turn-patch-comments', `${key}.json`);
  }
}

function hasLine(patch: string, anchor: TurnPatchCommentAnchor): boolean {
  const file = parsePatchFiles(patch)
    .flatMap((parsed) => parsed.files)
    .find((file) => file.name === anchor.filePath);
  if (!file) return false;
  return file.hunks.some((hunk) => {
    const additions = anchor.side === 'additions';
    const start = additions ? hunk.additionStart : hunk.deletionStart;
    const count = additions ? hunk.additionCount : hunk.deletionCount;
    return anchor.lineNumber >= start && anchor.lineNumber < start + count;
  });
}
