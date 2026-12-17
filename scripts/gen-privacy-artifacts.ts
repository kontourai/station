/**
 * Regenerates the privacy artifacts rendered from Station's declared privacy
 * inventory (`src-server/services/privacy-inventory.ts`): the privacy policy
 * working copy (`docs/privacy-policy.md`), the Play Data Safety draft and the
 * iOS privacy manifest (#5821).
 *
 * The inventory is the only source; these files are never edited by hand.
 * `src-server/services/__tests__/privacy-inventory.test.ts` fails when a
 * committed artifact differs from its render, and `--check` here reports the
 * same drift without writing.
 *
 *   npm run gen:privacy-artifacts            # write every artifact
 *   npm run gen:privacy-artifacts -- --check # exit 1 when any differs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRIVACY_RENDERED_ARTIFACTS } from '../src-server/services/privacy-inventory.js';
import { invokedDirectly } from './lib/module-entry.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function readCommitted(root: string, path: string): string | undefined {
  try {
    return readFileSync(join(root, path), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Repository-relative paths whose committed bytes differ from the render. */
export function stalePrivacyArtifacts(root: string = ROOT): string[] {
  return Object.entries(PRIVACY_RENDERED_ARTIFACTS)
    .filter(([path, rendered]) => readCommitted(root, path) !== rendered)
    .map(([path]) => path);
}

/** Writes each stale artifact; returns the paths it wrote. */
export function writePrivacyArtifacts(root: string = ROOT): string[] {
  const stale = stalePrivacyArtifacts(root);
  const rendered: Record<string, string> = PRIVACY_RENDERED_ARTIFACTS;
  for (const path of stale) writeFileSync(join(root, path), rendered[path]);
  return stale;
}

function main(argv: readonly string[]): number {
  const unknown = argv.filter((arg) => arg !== '--check');
  if (unknown.length > 0) {
    console.error(
      `Unknown argument: ${unknown[0]}. Usage: gen-privacy-artifacts.ts [--check]`,
    );
    return 2;
  }
  if (argv.includes('--check')) {
    const stale = stalePrivacyArtifacts();
    if (stale.length === 0) {
      console.log('OK: privacy artifacts match the inventory.');
      return 0;
    }
    console.error(
      `FAIL: ${stale.join(', ')} differ from the privacy inventory. Run npm run gen:privacy-artifacts.`,
    );
    return 1;
  }
  const written = writePrivacyArtifacts();
  console.log(
    written.length === 0
      ? 'Privacy artifacts already match the inventory.'
      : `Wrote ${written.join(', ')}.`,
  );
  return 0;
}

if (invokedDirectly(import.meta.url))
  process.exitCode = main(process.argv.slice(2));
