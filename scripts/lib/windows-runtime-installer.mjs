import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runtimeDigest } from './windows-runtime-check.cjs';

// Only the per-user Nightly NSIS job uses this overlay. Keep the shallow WiX
// sources and their validated destinations, but emit them in a conditional
// NSIS block so an identical runtime incurs no deletes or file extraction.
export async function stageWindowsRuntimeInstaller(
  projectRoot,
  runtimeRoot,
  resourceRoot,
) {
  const configPath = join(resourceRoot, 'tauri-config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const payload = await runtimeDigest(join(runtimeRoot, 'node_modules'));
  const commands = [];
  for (const [source, target] of Object.entries(config.bundle.resources)) {
    if (target !== 'node_modules' && !target?.startsWith('node_modules/'))
      continue;
    const dir = resolve(projectRoot, 'src-desktop', source);
    if (
      !/^node_modules(?:\/[a-zA-Z0-9@_./-]+)?$/.test(target) ||
      target.split('/').includes('..') ||
      dir.includes('$')
    ) {
      throw new Error(`Invalid NSIS package path: ${target}`);
    }
    commands.push(
      `  SetOutPath "$INSTDIR\\${target.replaceAll('/', '\\')}"`,
      `  File /r "${dir}\\*"`,
    );
    delete config.bundle.resources[source];
  }
  if (!payload.files || !commands.length)
    throw new Error('Missing Windows runtime payload');
  const header = join(resourceRoot, 'installer-path-budget.nsh');
  appendFileSync(
    header,
    [
      `!define STATION_RUNTIME_KIB ${Math.ceil(payload.bytes / 1024)}`,
      `!define STATION_RUNTIME_SHA256 "${payload.sha256}"`,
      `!define STATION_RUNTIME_CHECK "${join(import.meta.dirname, 'windows-runtime-check.cjs')}"`,
      '!macro StationInstallRuntime',
      ...commands,
      '  SetOutPath "$INSTDIR"',
      '!macroend',
      '',
    ].join('\n'),
  );
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(
    `Windows runtime: ${payload.files} files, ${payload.bytes} bytes, SHA-256 ${payload.sha256}`,
  );
}
