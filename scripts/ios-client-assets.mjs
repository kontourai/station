import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { invokedDirectly } from './lib/module-entry.mjs';

const prefix = 'station-ios-client-';

// Tauri compresses the contents, but embeds each root-relative asset key
// verbatim in the executable. Bind one key to the whole freshly built tree
// and the provenance bytes that the workflow also compares in the .app.
function inventory(root) {
  const dir = join(root, 'dist-ui');
  if (!lstatSync(dir).isDirectory())
    throw new Error('Invalid client directory');
  const digest = createHash('sha256').update(
    readFileSync(join(root, 'src-desktop/station-client-build.json')),
  );
  const markers = [];
  const chunks = new Set();
  let index = false;
  function visit(path) {
    for (const name of readdirSync(join(dir, path)).sort()) {
      const relative = path + name;
      const file = join(dir, relative);
      const stat = lstatSync(file);
      if (stat.isDirectory()) {
        visit(`${relative}/`);
        continue;
      }
      if (!stat.isFile()) throw new Error('Unexpected client asset type');
      if (relative.startsWith(prefix)) {
        markers.push(relative);
        continue;
      }
      const bytes = readFileSync(file);
      digest.update(JSON.stringify([relative, bytes.length])).update(bytes);
      if (relative === 'index.html' && bytes.length) index = true;
      if (/^assets\/.*\.(js|css)$/.test(relative))
        chunks.add(`/${Buffer.from(relative).toString('latin1')}`);
    }
  }
  visit('');
  if (!index || !chunks.size) throw new Error('Missing native client output');
  return { dir, markers, chunks, key: `${prefix}${digest.digest('hex')}.txt` };
}

export function markIosClient(root) {
  const { dir, markers, key } = inventory(root);
  if (markers.length) throw new Error('Unexpected prior iOS client marker');
  writeFileSync(join(dir, key), key, { flag: 'wx' });
}

export function verifyIosClient(root, executable) {
  const { dir, markers, key, chunks } = inventory(root);
  if (
    markers.length !== 1 ||
    markers[0] !== key ||
    readFileSync(join(dir, key), 'utf8') !== key
  )
    throw new Error('iOS client changed after its build');
  const image = readFileSync(executable).toString('latin1');
  const keys = new Set(image.match(/\/station-ios-client-[0-9a-f]{64}\.txt/g));
  if (keys.size !== 1 || !keys.has(`/${key}`) || !image.includes('/index.html'))
    throw new Error('Packaged iOS client does not match this build');
  // A merged or stale asset table must not satisfy the check just because
  // it also includes the current marker.
  for (const [asset] of image.matchAll(
    /\/assets\/[\w.$-]+-[\w$-]{8}\.(?:js(?!on)|css)/g,
  )) {
    if (!chunks.has(asset))
      throw new Error(`Unexpected packaged iOS chunk ${asset}`);
  }
  for (const chunk of chunks) {
    if (!image.includes(chunk))
      throw new Error(`Missing packaged iOS chunk ${chunk}`);
  }
  console.log('Verified packaged iOS client', key, chunks.size, 'chunks');
}

if (invokedDirectly(import.meta.url)) {
  if (process.argv[2] === '--verify')
    verifyIosClient(process.cwd(), process.argv[3]);
  else if (process.env.STATION_IOS_VERIFY_CLIENT === '1')
    markIosClient(process.cwd());
}
