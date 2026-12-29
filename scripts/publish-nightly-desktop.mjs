import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { publishNightlyDesktop } from './lib/publish-nightly-desktop.mjs';

const [root, output, observation] = process.argv.slice(2);
const json = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'));
const published = publishNightlyDesktop({
  root,
  output,
  plan: json('cohort-plan.json'),
  authorize(sourceSha) {
    execFileSyncBounded(
      process.execPath,
      ['scripts/nightly-publication-gate.mjs'],
      {
        env: { ...process.env, SOURCE_SHA: sourceSha },
        stdio: 'inherit',
        timeout: 300_000,
      },
    );
  },
  receipts: [
    json('macos-stage-receipt.json'),
    json('windows-stage-receipt.json'),
    json('linux-stage-receipt.json'),
  ],
});
writeFileSync(observation, `${JSON.stringify(published, null, 2)}\n`);
