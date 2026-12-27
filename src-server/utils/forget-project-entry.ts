import { existsSync, readFileSync } from 'node:fs';
import { writeJsonDurably } from '@kontourai/station-shared/durable-json-file';

/**
 * Removes one Project from a file of the shape `{ projects: { [id]: … } }`.
 * It edits the file's own content, because a store's memory holds only what it
 * accepted, and nothing at all when it couldn't read the file. Throws then.
 */
export function forgetProjectEntry(path: string, projectId: string): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  if (!text.includes(JSON.stringify(projectId))) return;
  const stored = JSON.parse(text) as { projects?: Record<string, unknown> };
  if (!stored?.projects || typeof stored.projects !== 'object')
    throw new Error(`${path} can’t be read`);
  delete stored.projects[projectId];
  writeJsonDurably(path, stored);
}
