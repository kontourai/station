import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { importsDirectory } from '../knowledge/knowledge-document-import-service.js';

/**
 * The Project is gone, and with it the originals kept to recover its imports.
 * What was imported stays in its library.
 */
export async function forgetProjectImports(
  home: string,
  projectId: string,
): Promise<void> {
  const directory = importsDirectory(home);
  if (!existsSync(directory)) return;
  for (const id of await readdir(directory)) {
    const receipt = join(directory, id, 'operation.json');
    if (!existsSync(receipt)) continue;
    const saved = JSON.parse(await readFile(receipt, 'utf8'));
    if (saved?.expectedRoot?.projectId === projectId)
      await rm(join(directory, id), { recursive: true, force: true });
  }
}
