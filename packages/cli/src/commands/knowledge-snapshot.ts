import { mkdir, mkdtemp, rmdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { KNOWLEDGE_SNAPSHOTS } from '@kontourai/station-contracts/knowledge-store';
import {
  optionalValueFlag,
  type ParsedCoreArgs,
  requestJson,
  requirePositional,
} from './core-api.js';
import { readSnapshot } from './knowledge-source-readers.js';

export async function runKnowledgeSnapshot(
  apiBase: string,
  parsed: ParsedCoreArgs,
) {
  const provider = requirePositional(parsed, 1, 'source');
  const source = KNOWLEDGE_SNAPSHOTS.find((item) => item.id === provider);
  if (!source)
    throw new Error(
      'Choose a source from ' +
        KNOWLEDGE_SNAPSHOTS.map((item) => item.id).join(', ') +
        '.',
    );
  const ref = requirePositional(parsed, 2, 'reference');
  const output = optionalValueFlag(parsed, 'out');
  if (
    parsed.positionals.length !== 3 ||
    (output && parsed.repeatedFlags.out?.length !== 1)
  )
    throw new Error(
      'Provide one reference and at most one --out=<new-directory>.',
    );
  const previews = await requestJson<{ id: string; enabled: boolean }[]>(
    apiBase,
    '/api/feature-previews',
  );
  if (
    !Array.isArray(previews) ||
    !previews.some(
      (item) => item.id === 'scoped-recall' && item.enabled === true,
    )
  )
    throw new Error('Enable Scoped recall in Feature previews first.');
  // The current working directory may itself be a shared source. The folder
  // adapter refuses user-home roots, so a new sibling of existing folders is private.
  const folder = output
    ? resolve(output)
    : await mkdtemp(join(homedir(), `Station-${source.id}-`));
  if (output) await mkdir(folder, { mode: 0o700 });
  try {
    const body = await readSnapshot(source.id, ref);
    const origin =
      source.id === 'json' ? source.label : `${source.label} · ${ref}`;
    const contents = `${origin} · Copied ${new Date().toISOString()}\n\n${body}\n`;
    if (Buffer.byteLength(contents) > 65536)
      throw new Error('Choose a smaller item. The copy must fit in 64 KiB.');
    await writeFile(join(folder, `${source.id}.txt`), contents, {
      mode: 0o600,
      flag: 'wx',
    });
  } catch (error) {
    // Only remove a directory we created and only while it is still empty.
    await rmdir(folder).catch(() => {});
    throw error;
  }
  console.log(
    'Saved a local copy. Remote edits and permission changes will not sync.',
  );
  console.log(
    'Review the file, then connect this folder in Your knowledge on the same machine:',
    JSON.stringify(folder),
  );
}
