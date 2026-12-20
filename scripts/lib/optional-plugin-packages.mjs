import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const repository = 'kontourai/station-plugins';
const origin = 'https://github.com/' + repository;
const maxPackageBytes = 2 * 1024 * 1024;

async function download(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) {
    throw new Error(
      `Plugin release download failed (${response.status}): ${url}`,
    );
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > limit) throw new Error(`Oversized plugin release: ${url}`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function readPackage(bytes, pin) {
  const files = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  );
  const expected = [
    'LICENSE',
    'plugin.json',
    'layout.json',
    pin.entrypoint,
    pin.entrypoint.replace(/\.js$/, '.css'),
  ];
  if (
    !isDeepStrictEqual(Object.keys(files).sort(), expected.sort()) ||
    Object.values(files).some(
      (body) => typeof body !== 'string' || !body.trim(),
    )
  )
    throw new Error(`Unexpected plugin package files for ${pin.id}`);
  const manifest = JSON.parse(files['plugin.json']);
  const layout = JSON.parse(files['layout.json']);
  if (
    manifest.name !== pin.id ||
    manifest.version !== pin.version ||
    manifest.entrypoint !== pin.entrypoint ||
    manifest.layout?.source !== './layout.json' ||
    manifest.layout.slug !== pin.id ||
    layout.slug !== pin.id ||
    !isDeepStrictEqual(manifest.permissions, pin.permissions) ||
    !isDeepStrictEqual(manifest.capabilities, pin.capabilities)
  )
    throw new Error(
      `Plugin release differs from the reviewed manifest for ${pin.id}`,
    );
  return files;
}

// Build-time provenance never confers install trust. Only the output catalog
// changes, and the selected directory still goes through normal review.
export async function stageOptionalPluginPackages({ projectRoot, outputRoot }) {
  const pins = JSON.parse(
    readFileSync(
      join(projectRoot, 'examples/registry/optional-packages.json'),
      'utf8',
    ),
  );
  const registry = join(outputRoot, 'examples/registry');
  const catalogPath = join(registry, 'kontour.json');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  // The trust module uses workspace .js specifiers that resolve to TypeScript.
  const { tsImport } = await import('tsx/esm/api');
  const { createPluginSigstoreVerifier, MAX_PLUGIN_SIGSTORE_BUNDLE_BYTES } =
    await import(
      '../../src-server/services/plugins/plugin-sigstore-verifier.ts'
    );
  const { matchesSignerPin } = await tsImport(
    '../../src-server/services/plugins/plugin-install-trust.ts',
    import.meta.url,
  );
  const verifier = createPluginSigstoreVerifier();
  const destination = join(registry, 'packages');
  mkdirSync(destination);
  for (const pin of pins) {
    const { id, version } = pin;
    const rows = catalog.plugins.filter((row) => row.id === id);
    if (
      typeof id !== 'string' ||
      typeof version !== 'string' ||
      typeof pin.entrypoint !== 'string' ||
      typeof pin.workflow !== 'string' ||
      !/^[a-z][a-z0-9-]*$/.test(id) ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      !/^[a-z0-9-]+\.js$/.test(pin.entrypoint) ||
      !/^[a-z0-9-]+\.yml$/.test(pin.workflow) ||
      rows.length !== 1 ||
      rows[0].version !== version ||
      rows[0].source !== `${origin}.git#${id}-v${version}`
    )
      throw new Error(
        `Optional package does not match the Kontour catalog: ${id}`,
      );
    const tag = `${id}-release-v${version}`;
    const base = `${origin}/releases/download/${tag}/${id}`;
    const bytes = await download(base + '.json', maxPackageBytes);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== pin.sha256)
      throw new Error(`Unexpected plugin digest for ${id}`);
    const bundleBytes = await download(
      base + '.sigstore.json',
      MAX_PLUGIN_SIGSTORE_BUNDLE_BYTES,
    );
    const result = verifier.verify({
      bundleBytes,
      artifactDigest: 'sha256:' + digest,
    });
    if (result.state !== 'verified')
      throw new Error(`Refused provenance for ${id}: ${result.reason}`);
    if (
      !matchesSignerPin(result.identity, {
        issuer: 'https://token.actions.githubusercontent.com',
        repository,
        repositoryId: '1496784990',
        ownerId: '278266410',
        workflowPath: '.github/workflows/' + pin.workflow,
        refPattern: 'refs/tags/' + tag,
        trigger: 'push',
        runnerEnvironment: 'github-hosted',
      })
    )
      throw new Error(`Unexpected plugin signer for ${id}`);
    const files = readPackage(bytes, pin);
    const directory = join(destination, id);
    mkdirSync(directory);
    for (const [file, body] of Object.entries(files))
      writeFileSync(join(directory, file), body, { flag: 'wx' });
    rows[0].source = './packages/' + id;
  }
  writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
}
