import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, test, vi } from 'vitest';
import { trackTempDirs } from '../../../../src-server/__test-utils__/temp-dirs.js';
import { buildPlugin, hostWorkspaceRootFor } from '../build.js';

describe('plugin dependency installation', () => {
  const temporaryDirectories: string[] = [];
  const originalOffline = process.env.npm_config_offline;

  afterEach(() => {
    if (originalOffline === undefined) {
      delete process.env.npm_config_offline;
    } else {
      process.env.npm_config_offline = originalOffline;
    }
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function workspaceFixture(registered: boolean) {
    const root = mkdtempSync(
      join(tmpdir(), 'station-plugin-install-boundary-'),
    );
    temporaryDirectories.push(root);
    const plugin = join(root, registered ? 'packages' : 'plugins', 'fixture');
    mkdirSync(join(plugin, 'src'), { recursive: true });
    const host = {
      name: 'fixture-host',
      version: '1.0.0',
      private: true,
      packageManager: 'pnpm@11.25.0',
      workspaces: ['packages/*'],
      dependencies: {
        'station-test-never-published-host-dependency': '999.0.0',
      },
    };
    writeFileSync(join(root, 'package.json'), JSON.stringify(host));
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    writeFileSync(
      join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - packages/*\n',
    );
    writeFileSync(
      join(root, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3, packages: { '': host } }),
    );
    const dependency = join(root, 'node_modules', 'host-sentinel');
    mkdirSync(dependency, { recursive: true });
    writeFileSync(
      join(root, 'node_modules', '.modules.yaml'),
      'managed: true\n',
    );
    writeFileSync(
      join(dependency, 'package.json'),
      JSON.stringify({ name: 'host-sentinel', version: '1.0.0' }),
    );
    writeFileSync(
      join(dependency, 'index.js'),
      'export const preserved = true;\n',
    );
    writeFileSync(
      join(plugin, 'package.json'),
      JSON.stringify({
        name: 'fixture-plugin',
        version: '1.0.0',
        ...(registered
          ? { devDependencies: { 'host-sentinel': '1.0.0' } }
          : {}),
      }),
    );
    writeFileSync(
      join(plugin, 'plugin.json'),
      JSON.stringify({
        name: 'fixture-plugin',
        version: '1.0.0',
        entrypoint: 'src/index.ts',
      }),
    );
    writeFileSync(
      join(plugin, 'src/index.ts'),
      'export const fixture = true;\n',
    );
    const paths = [
      'package.json',
      'package-lock.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'node_modules/.modules.yaml',
      'node_modules/host-sentinel/package.json',
      'node_modules/host-sentinel/index.js',
    ];
    const before = paths.map((path) => readFileSync(join(root, path), 'utf8'));
    process.env.npm_config_offline = 'true';
    return {
      root,
      plugin,
      unchanged: () =>
        expect(
          paths.map((path) => readFileSync(join(root, path), 'utf8')),
        ).toEqual(before),
    };
  }

  test('isolates an unregistered nested plugin install from host locks and dependencies', async () => {
    const value = workspaceFixture(false);
    await expect(buildPlugin(value.plugin)).resolves.toMatchObject({
      built: true,
    });
    expect(existsSync(join(value.plugin, 'dist', 'bundle.js'))).toBe(true);
    value.unchanged();
  }, 45_000);

  test('builds a registered workspace without running an implicit installer or rewriting links', async () => {
    const value = workspaceFixture(true);
    await expect(buildPlugin(value.plugin)).resolves.toMatchObject({
      built: true,
    });
    expect(existsSync(join(value.plugin, 'node_modules'))).toBe(false);
    value.unchanged();
  }, 45_000);

  test('requires managed bootstrap when a registered plugin dependency is missing', async () => {
    const value = workspaceFixture(true);
    writeFileSync(
      join(value.plugin, 'package.json'),
      JSON.stringify({
        name: 'fixture-plugin',
        version: '1.0.0',
        dependencies: { missing: '1.0.0' },
      }),
    );
    await expect(buildPlugin(value.plugin)).rejects.toThrow(
      /dependencies are missing: missing.*npm run dependencies:ci/,
    );
    expect(existsSync(join(value.plugin, 'node_modules'))).toBe(false);
    value.unchanged();
  }, 45_000);

  // buildPlugin performs a real offline dependency install and bundle. Keep
  // its assertions intact while giving that process work a measured budget.
  test('builds offline when a plugin declares a host-provided unpublished peer', async () => {
    const pluginDirectory = mkdtempSync(
      join(tmpdir(), 'station-plugin-host-peer-'),
    );
    temporaryDirectories.push(pluginDirectory);
    mkdirSync(join(pluginDirectory, 'src'));
    writeFileSync(
      join(pluginDirectory, 'package.json'),
      JSON.stringify({
        name: 'station-host-peer-fixture',
        version: '1.0.0',
        peerDependencies: {
          '@kontourai/station-e2e-unpublished-host-peer': '*',
        },
      }),
    );
    writeFileSync(
      join(pluginDirectory, 'plugin.json'),
      JSON.stringify({
        name: 'station-host-peer-fixture',
        version: '1.0.0',
        entrypoint: 'src/index.ts',
      }),
    );
    writeFileSync(
      join(pluginDirectory, 'src', 'index.ts'),
      'export const fixture = true;\n',
    );
    process.env.npm_config_offline = 'true';

    await expect(buildPlugin(pluginDirectory)).resolves.toMatchObject({
      built: true,
    });
    expect(existsSync(join(pluginDirectory, 'dist', 'bundle.js'))).toBe(true);
    expect(
      existsSync(
        join(
          pluginDirectory,
          'node_modules',
          '@kontourai',
          'station-e2e-unpublished-host-peer',
        ),
      ),
    ).toBe(false);
  }, 45_000);

  test('keeps an author-installed SDK across builds', async () => {
    // The scaffold declares `@kontourai/station-sdk` as a peerDependency, and
    // `npm install --legacy-peer-deps` resolves as if peerDependencies did not
    // exist — so it prunes the real copy an external author installed for
    // IntelliSense and `tsc`. Inside the monorepo the workspace symlink hid
    // that; outside it there is nothing to hide it, and every build silently
    // uninstalled the SDK. The marker below distinguishes the author's own
    // installed copy from a symlink back into this repo.
    const pluginDirectory = mkdtempSync(
      join(tmpdir(), 'station-plugin-sdk-retained-'),
    );
    temporaryDirectories.push(pluginDirectory);
    mkdirSync(join(pluginDirectory, 'src'));
    writeFileSync(
      join(pluginDirectory, 'package.json'),
      JSON.stringify({
        name: 'station-sdk-retained-fixture',
        version: '1.0.0',
        peerDependencies: { '@kontourai/station-sdk': '^0.4.0' },
      }),
    );
    writeFileSync(
      join(pluginDirectory, 'plugin.json'),
      JSON.stringify({
        name: 'station-sdk-retained-fixture',
        version: '1.0.0',
        entrypoint: 'src/index.ts',
      }),
    );
    writeFileSync(
      join(pluginDirectory, 'src', 'index.ts'),
      'export const fixture = true;\n',
    );

    const installedSdk = join(
      pluginDirectory,
      'node_modules',
      '@kontourai',
      'station-sdk',
    );
    mkdirSync(installedSdk, { recursive: true });
    writeFileSync(
      join(installedSdk, 'package.json'),
      JSON.stringify({
        name: '@kontourai/station-sdk',
        version: '0.4.0',
        marker: 'installed-from-registry',
      }),
    );
    process.env.npm_config_offline = 'true';

    await expect(buildPlugin(pluginDirectory)).resolves.toMatchObject({
      built: true,
    });

    expect(existsSync(installedSdk)).toBe(true);
    expect(lstatSync(installedSdk).isSymbolicLink()).toBe(false);
    expect(
      JSON.parse(readFileSync(join(installedSdk, 'package.json'), 'utf8'))
        .marker,
    ).toBe('installed-from-registry');
    expect(
      existsSync(join(pluginDirectory, 'node_modules', '.station-preserved')),
    ).toBe(false);
  }, 45_000);
});

describe('host lockfile protection (#875 root cause)', () => {
  it('detects the host workspace root from a plugin inside the monorepo', () => {
    // npm resolves the "project" by walking up from cwd, so an install run from
    // a plugin nested in this repo reaches the workspace root and rewrites its
    // package-lock.json. Under --legacy-peer-deps that drops required peer
    // entries and breaks `npm ci` on every clean checkout — which is exactly
    // how the graphql entry kept disappearing after being restored by hand.
    const repoRoot = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../..',
    );
    const nested = join(repoRoot, 'examples', 'some-plugin');
    expect(hostWorkspaceRootFor(nested)).toBe(repoRoot);
  });

  it('returns null for a plugin outside any workspace', () => {
    const outside = mkdtempSync(join(tmpdir(), 'standalone-plugin-'));
    try {
      writeFileSync(
        join(outside, 'package.json'),
        JSON.stringify({ name: 'standalone-plugin', version: '1.0.0' }),
      );
      expect(hostWorkspaceRootFor(outside)).toBeNull();
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('does not treat the plugin’s own manifest as the host root', () => {
    // A plugin that itself declared `workspaces` must not match on itself,
    // or --no-save would be skipped for the case it exists to cover.
    const dir = mkdtempSync(join(tmpdir(), 'ws-plugin-'));
    try {
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'p', version: '1.0.0', workspaces: ['x'] }),
      );
      expect(hostWorkspaceRootFor(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('while npm works', () => {
  const makeTempDir = trackTempDirs();
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function pluginNeedingPackages(name = 'shift-notes') {
    const plugin = makeTempDir('station-plugin-npm-');
    mkdirSync(join(plugin, 'src'));
    writeFileSync(join(plugin, 'src/index.tsx'), 'export default {};');
    const manifest = { name, version: '1.0.0' };
    writeFileSync(join(plugin, 'package.json'), JSON.stringify(manifest));
    writeFileSync(
      join(plugin, 'plugin.json'),
      JSON.stringify({ ...manifest, entrypoint: './src/index.tsx' }),
    );
    return plugin;
  }

  function standInNpm() {
    const bin = makeTempDir('station-plugin-bin-');
    writeFileSync(
      join(bin, 'install.cjs'),
      `
        const fs = require('node:fs');
        fs.copyFileSync('package.json', 'started');
        const deadline = Date.now() + 4000;
        const check = setInterval(() => {
          if (fs.existsSync('answered')) clearInterval(check);
          else if (Date.now() > deadline) process.exit(1);
        }, 20);
      `,
    );
    if (process.platform === 'win32') {
      writeFileSync(
        join(bin, 'npm.cmd'),
        `@"${process.execPath}" "%~dp0install.cjs"\r\n`,
      );
    } else {
      writeFileSync(
        join(bin, 'npm'),
        `#!/bin/sh\nexec "${process.execPath}" "${bin}/install.cjs"\n`,
        { mode: 0o755 },
      );
    }
    vi.stubEnv('PATH', bin);
  }

  it('answers while two installs are waiting in separate plugin directories', async () => {
    const plugins = ['desk-notes', 'shift-notes'].map(pluginNeedingPackages);
    standInNpm();
    // Neither child can finish until the parent sees both have started.
    const poll = setInterval(() => {
      if (!plugins.every((plugin) => existsSync(join(plugin, 'started'))))
        return;
      clearInterval(poll);
      for (const plugin of plugins) writeFileSync(join(plugin, 'answered'), '');
    }, 20);
    try {
      await Promise.all(plugins.map((plugin) => buildPlugin(plugin)));
    } finally {
      clearInterval(poll);
    }
    expect(
      plugins.map(
        (plugin) =>
          JSON.parse(readFileSync(join(plugin, 'started'), 'utf8')).name,
      ),
    ).toEqual(['desk-notes', 'shift-notes']);
    for (const plugin of plugins)
      expect(existsSync(join(plugin, 'dist/bundle.js'))).toBe(true);
  }, 20000);

  it('finishes restoring packages before a second build in the same folder starts', async () => {
    const plugin = pluginNeedingPackages();
    const sdk = join(plugin, 'node_modules/@kontourai/station-sdk');
    mkdirSync(sdk, { recursive: true });
    writeFileSync(join(sdk, 'marker'), 'preserved');
    let running = false;
    const install = vi.fn(async () => {
      expect(running).toBe(false);
      running = true;
      await new Promise((resolve) => setTimeout(resolve, 25));
      running = false;
    });
    const build = () => buildPlugin(plugin, 'production', undefined, install);
    await Promise.all([build(), build()]);
    expect(install).toHaveBeenCalledTimes(2);
    expect(readFileSync(join(sdk, 'marker'), 'utf8')).toBe('preserved');
  });

  it.each([
    [
      'ENOTFOUND',
      "npm couldn't reach the package registry. Check your connection, then try again.",
    ],
    ['E404', "npm couldn't find a package this plugin needs."],
  ])(
    'explains %s without printing the command or log',
    async (code, message) => {
      const plugin = pluginNeedingPackages();
      const fail = async () => {
        throw Object.assign(new Error('npm install'), {
          stderr: `npm error code ${code}\nnpm error /tmp/log`,
        });
      };
      await expect(
        buildPlugin(plugin, 'production', undefined, fail),
      ).rejects.toThrow(new Error(message));
    },
  );

  it('names npm and where to get it when it is missing', async () => {
    const plugin = pluginNeedingPackages();
    vi.stubEnv('PATH', makeTempDir('station-without-npm-'));
    await expect(buildPlugin(plugin)).rejects.toThrow(/needs npm.*nodejs\.org/);
  });

  it('says how long it waited when npm was stopped', async () => {
    const plugin = pluginNeedingPackages();
    const stopped = () =>
      Promise.reject(Object.assign(new Error('killed'), { killed: true }));
    await expect(
      buildPlugin(plugin, 'production', undefined, stopped),
    ).rejects.toThrow(/^npm didn't finish .* in 5 minutes\./);
  });

  it('a development build asks npm again only when package.json changed', async () => {
    const plugin = pluginNeedingPackages();
    const runNpm = vi.fn(async () => {
      mkdirSync(join(plugin, 'node_modules'), { recursive: true });
      writeFileSync(join(plugin, 'node_modules/.package-lock.json'), '{}');
    });
    const build = () => buildPlugin(plugin, 'dev', undefined, runNpm);
    await build();
    await build();
    expect(runNpm).toHaveBeenCalledTimes(1);
    const later = new Date(Date.now() + 5000);
    utimesSync(join(plugin, 'package.json'), later, later);
    await build();
    expect(runNpm).toHaveBeenCalledTimes(2);
  });
});
