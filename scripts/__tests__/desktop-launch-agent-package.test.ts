import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import clientOverlay from '../../src-desktop/tauri.client.conf.json' with {
  type: 'json',
};
import baseConfig from '../../src-desktop/tauri.conf.json' with {
  type: 'json',
};
import macos from '../../src-desktop/tauri.macos.conf.json' with {
  type: 'json',
};
import managedOverlay from '../../src-desktop/tauri.managed.conf.json' with {
  type: 'json',
};
import nightly from '../../src-desktop/tauri.nightly.conf.json' with {
  type: 'json',
};
import { mergeJsonPatch } from '../tauri-context.mjs';

// The background Station's LaunchAgent (desktop host lifecycle L5, #6021).
// SMAppService reads it only from the app's Contents/Library/LaunchAgents,
// so the managed macOS bundle must carry it before signing, and the other
// builds must not.

const desktop = join(import.meta.dirname, '../../src-desktop');
const LAUNCH_AGENTS = 'Library/LaunchAgents/';

interface MacFiles {
  bundle: { macOS?: { files?: Record<string, string> } };
  identifier: string;
  mainBinaryName?: string;
}

function launchAgents(config: MacFiles): Record<string, string> {
  return Object.fromEntries(
    Object.entries(config.bundle.macOS?.files ?? {}).filter(([destination]) =>
      destination.startsWith(LAUNCH_AGENTS),
    ),
  );
}

function plistString(plist: string, key: string): string | undefined {
  return new RegExp(`<key>${key}</key><string>([^<]*)</string>`).exec(
    plist,
  )?.[1];
}

function programArguments(plist: string): string[] {
  const array =
    /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(
      plist,
    )?.[1];
  return [...(array ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map(
    (match) => match[1] ?? '',
  );
}

// The executable in Contents/MacOS is cargo's binary unless the config
// renames it (Tauri's `mainBinaryName`).
const cargoBinary =
  /^\[package\]\s*\nname\s*=\s*"([^"]+)"/m.exec(
    readFileSync(join(desktop, 'Cargo.toml'), 'utf8'),
  )?.[1] ?? '';

test.each([
  ['stable', 'io.kontourai.station'],
  ['nightly', 'io.kontourai.station.nightly'],
] as const)(
  'the managed %s macOS bundle installs its own launcher agent',
  (channel, identifier) => {
    const base = mergeJsonPatch(baseConfig, macos);
    const release = (
      channel === 'nightly' ? mergeJsonPatch(base, nightly) : base
    ) as MacFiles;
    const managed = mergeJsonPatch(release, managedOverlay) as MacFiles;
    expect(managed.identifier).toBe(identifier);
    const label = `io.kontourai.station.desktop-${channel}-service`;
    const source = launchAgents(managed)[`${LAUNCH_AGENTS}${label}.plist`];
    expect(source, 'agent mapped into Contents/Library/LaunchAgents').toBe(
      `launch-agents/${label}.plist`,
    );
    const path = join(desktop, source as string);
    expect(existsSync(path)).toBe(true);
    const plist = readFileSync(path, 'utf8');
    expect(plistString(plist, 'Label')).toBe(label);
    const executable = managed.mainBinaryName ?? cargoBinary;
    expect(executable).toBe('station');
    expect(plistString(plist, 'BundleProgram')).toBe(
      `Contents/MacOS/${executable}`,
    );
    expect(programArguments(plist)).toEqual([
      executable,
      '--station-service-launcher',
      `--app-id=${identifier}`,
      `--channel=${channel}`,
    ]);
    // Nothing that decides what runs comes from the plist beyond the fixed
    // launcher arguments: no program path, environment or working directory.
    for (const key of ['Program', 'EnvironmentVariables', 'WorkingDirectory'])
      expect(plist).not.toContain(`<key>${key}</key>`);
  },
);

test.each([
  ['stable', baseConfig],
  ['nightly', mergeJsonPatch(baseConfig, nightly)],
] as const)(
  'the normal and remote-client %s builds carry no launcher agent',
  (_channel, channelConfig) => {
    const release = mergeJsonPatch(channelConfig, macos) as MacFiles;
    expect(launchAgents(release)).toEqual({});
    expect(
      launchAgents(mergeJsonPatch(release, clientOverlay) as MacFiles),
    ).toEqual({});
  },
);
