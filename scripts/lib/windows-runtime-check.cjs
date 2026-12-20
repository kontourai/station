// Runs with the new private Node. Use only built-ins, never the installed modules.
const { createHash } = require('node:crypto');
const { lstatSync, readdirSync } = require('node:fs');
const { open } = require('node:fs/promises');
const { join } = require('node:path');

function listFiles(root, dir, paths) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) listFiles(root, path, paths);
    else if (entry.isFile()) paths.push(path);
    else throw new Error('Unexpected link or special file in runtime');
  }
}

async function hashFile(path, buffer) {
  const fd = await open(path, 'r');
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1)
      throw new Error('Expected a regular runtime file');
    const hash = createHash('sha256');
    let size = 0;
    while (size < stat.size) {
      const { bytesRead } = await fd.read(
        buffer,
        0,
        Math.min(buffer.length, stat.size - size),
      );
      if (!bytesRead) throw new Error('Truncated runtime file');
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
    return { size, hash: hash.digest() };
  } finally {
    await fd.close();
  }
}

// Overlap small-file reads with a fixed memory limit even for large SDK binaries.
// Hash in path order so read completion order cannot change the build digest.
async function runtimeDigest(root) {
  if (!lstatSync(root).isDirectory())
    throw new Error('Expected a runtime directory');
  const paths = [];
  listFiles(root, '', paths);
  paths.sort();
  const records = [];
  let next = 0;
  async function worker() {
    const buffer = Buffer.allocUnsafe(256 * 1024);
    while (next < paths.length) {
      const index = next++;
      records[index] = await hashFile(join(root, paths[index]), buffer);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  let bytes = 0;
  const digest = createHash('sha256');
  for (const [index, path] of paths.entries()) {
    const { size, hash } = records[index];
    bytes += size;
    digest.update(path).update('\0').update(hash);
  }
  return { sha256: digest.digest('hex'), bytes, files: paths.length };
}
module.exports = { runtimeDigest };
if (require.main === module) {
  const [root, expected] = process.argv.slice(2);
  runtimeDigest(root)
    .then(({ sha256 }) => {
      if (sha256 !== expected) process.exitCode = 1;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
