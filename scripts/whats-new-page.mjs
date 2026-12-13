#!/usr/bin/env node
/**
 * Byte-check docs/user/whats-new.md against the deploy ledger.
 *
 * The page is a pure projection of docs/reference/deploy-ledger.json.
 * "--check" fails when the file is missing or differs from a fresh render.
 * "--write" regenerates it. Nightly commit-back writes the page from
 * scripts/deploy-ledger.mjs; this command is the docs-truth hold.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEPLOY_LEDGER_JSON_PATH,
  renderWhatsNewMarkdown,
  WHATS_NEW_MD_PATH,
} from './deploy-ledger.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const GITHUB_REPO = 'kontourai/station';

export function renderWhatsNewPage(root, githubRepo = GITHUB_REPO) {
  const ledgerPath = resolve(root, DEPLOY_LEDGER_JSON_PATH);
  const entries = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  if (!Array.isArray(entries)) {
    throw new Error('deploy ledger JSON must be an array');
  }
  return renderWhatsNewMarkdown({ entries, githubRepo });
}

export function main(argv) {
  const flags = argv.filter((arg) => arg.startsWith('--'));
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  const unknown = flags.filter(
    (flag) => flag !== '--check' && flag !== '--write',
  );
  if (unknown.length > 0 || positional.length > 1) {
    console.error(
      'Usage: whats-new-page.mjs ["--check" | --write] [repository-root]',
    );
    return 1;
  }
  if (flags.includes('--check') && flags.includes('--write')) {
    console.error('Pass either "--check" or --write.');
    return 1;
  }
  const root = resolve(
    positional[0] ?? fileURLToPath(new URL('../', import.meta.url)),
  );
  const pagePath = resolve(root, WHATS_NEW_MD_PATH);
  let rendered;
  try {
    rendered = renderWhatsNewPage(root);
  } catch (error) {
    console.error(`What's new page check FAILED: ${error.message}`);
    return 1;
  }
  if (flags.includes('--write')) {
    mkdirSync(dirname(pagePath), { recursive: true });
    writeFileSync(pagePath, rendered);
    console.log(`Wrote ${WHATS_NEW_MD_PATH}`);
    return 0;
  }
  let current = null;
  try {
    current = readFileSync(pagePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(`What's new page check FAILED: ${error.message}`);
      return 1;
    }
  }
  if (current !== rendered) {
    console.error(
      "What's new page is stale. Regenerate with: node scripts/whats-new-page.mjs --write",
    );
    return 1;
  }
  console.log("What's new page matches the deploy ledger.");
  return 0;
}

if (invokedDirectly(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
