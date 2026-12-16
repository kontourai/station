import { resolve } from 'node:path';
import { build } from 'esbuild';

const result = await build({
  entryPoints: ['scripts/desktop-host/entry.ts'],
  outfile: process.argv[2],
  platform: 'node',
  bundle: true,
  format: 'cjs',
  target: 'node24',
  minify: true,
  metafile: true,
});
for (const input of Object.keys(result.metafile.inputs)) {
  if (input.startsWith('src-server/'))
    throw new Error('Desktop installer must not bundle server modules.');
  console.log(`cargo:rerun-if-changed=${resolve(input)}`);
}
