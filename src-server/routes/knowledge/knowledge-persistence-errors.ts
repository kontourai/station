import {
  FileStorageConflictError,
  ProjectNotFoundError,
} from '../../domain/project-file-transactions.js';
import {
  KnowledgeStoreConflictError,
  KnowledgeStoreCorruptionError,
  KnowledgeStoreUnavailableError,
} from '../../knowledge-store/errors.js';

type KnowledgePersistenceErrorProjection = {
  status: 404 | 409 | 503;
  error: string;
};

/** Stable public projection for the shared file-authority failure contract. */
export function projectKnowledgePersistenceError(
  error: unknown,
): KnowledgePersistenceErrorProjection | null {
  // Deleted, perhaps while this was on its way.
  if (error instanceof ProjectNotFoundError)
    return { status: 404, error: 'Project not found' };
  if (
    error instanceof KnowledgeStoreConflictError ||
    error instanceof FileStorageConflictError
  ) {
    return {
      status: 409,
      error: 'Knowledge store changed; retry the operation.',
    };
  }
  if (
    error instanceof KnowledgeStoreCorruptionError ||
    error instanceof KnowledgeStoreUnavailableError
  ) {
    return {
      status: 503,
      error:
        'Knowledge store is unavailable until its persisted state is repaired.',
    };
  }
  return null;
}
