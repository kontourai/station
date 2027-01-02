import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { PluginManifest } from '@kontourai/station-contracts/plugin';
import type { SkillExperienceIdentityV1 } from '@kontourai/station-contracts/skill-experience';
import {
  buildPlugin as buildPluginBundle,
  type NpmRunner,
} from '@kontourai/station-shared/build';
import type { PackageMcpAdmissionJournal } from '../../services/plugins/package-mcp-admission.js';
import { withPluginPermissionInvocation } from '../../services/plugins/plugin-permissions.js';
import { capturePluginRuntimeArtifactAsync } from '../../services/plugins/plugin-runtime-artifact.js';
import { childProcessEnvironment } from '../../utils/child-process-environment.js';
import type { Logger } from '../../utils/logger.js';
import { runInProcessGroup } from '../../utils/process-group-exec.js';
import { errorMessage } from '../schemas/schemas.js';

function containedRegularFile(root: string, candidate: string): string | null {
  if (!existsSync(root)) return null;
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
  if (!existsSync(candidate)) return null;
  const candidateStat = lstatSync(candidate);
  if (candidateStat.isSymbolicLink() || !candidateStat.isFile()) return null;
  // Native resolution follows `..` after a symlink the way the read does
  // (#1502); the JS realpath can return an inside decoy for such a chain.
  const rootPath = realpathSync.native(root);
  const candidatePath = realpathSync.native(candidate);
  if (
    candidatePath !== rootPath &&
    !candidatePath.startsWith(`${rootPath}${sep}`)
  ) {
    return null;
  }
  const lexicalRoot = resolve(root);
  const lexicalCandidate = resolve(candidate);
  if (
    lexicalCandidate !== lexicalRoot &&
    !lexicalCandidate.startsWith(`${lexicalRoot}${sep}`)
  ) {
    return null;
  }
  return candidatePath;
}

export function assertPluginBundleAssetsContained(pluginDir: string): void {
  for (const file of ['bundle.js', 'bundle.css']) {
    const assetPath = join(pluginDir, 'dist', file);
    if (existsSync(assetPath) && !containedRegularFile(pluginDir, assetPath)) {
      throw new Error(`Plugin bundle asset escapes plugin root: ${file}`);
    }
  }
}

/** Capture before reading and check again before delivering executable bytes. */
export async function readPluginBundle(
  pluginsDir: string,
  name: string,
  file: 'bundle.js' | 'bundle.css',
  journal?: PackageMcpAdmissionJournal,
  expectedExperience?: SkillExperienceIdentityV1,
): Promise<string | null> {
  try {
    const artifact = await capturePluginRuntimeArtifactAsync(
      pluginsDir,
      name,
      journal,
    );
    if (!artifact) return null;
    if (expectedExperience) {
      const current = journal?.currentInstallation(name);
      if (
        expectedExperience.pluginId !== name ||
        expectedExperience.pluginVersion !== artifact.manifest.version ||
        expectedExperience.incarnation !== artifact.generation ||
        expectedExperience.contentDigest !== artifact.digest ||
        current?.state !== 'observed' ||
        current.installation.materialization !==
          expectedExperience.materialization
      )
        return null;
    }
    const path = containedRegularFile(
      artifact.packageRoot,
      join(artifact.packageRoot, 'dist', file),
    );
    if (!path) return null;
    const deliver = async () => {
      const content = await readFile(path, 'utf8');
      return (await artifact.isCurrentAsync()) ? content : null;
    };
    return expectedExperience
      ? await withPluginPermissionInvocation(
          dirname(pluginsDir),
          name,
          'agents.invoke',
          deliver,
          artifact,
        )
      : await deliver();
  } catch {
    return null;
  }
}

/**
 * npm in a process group of its own, so Station keeps answering while it works
 * and takes it along, with whatever it started, when it stops.
 */
const npmBesideStation: NpmRunner = (args, { cwd, timeoutMs }) => {
  // Windows starts npm through a script, which only its shell can run.
  const [file, argv] =
    process.platform === 'win32'
      ? [
          process.env.ComSpec ?? 'cmd.exe',
          ['/d', '/s', '/c', ['npm', ...args].join(' ')],
        ]
      : ['npm', args];
  return runInProcessGroup(file, argv, {
    cwd,
    env: childProcessEnvironment(),
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
};

/** Run plugin build if build script or entrypoint exists. */
export async function buildPlugin(
  pluginDir: string,
  name: string,
  logger: Logger,
  manifest?: PluginManifest,
): Promise<void> {
  try {
    const result = await buildPluginBundle(
      pluginDir,
      'production',
      manifest,
      npmBesideStation,
    );
    for (const warning of result.warnings ?? []) {
      logger.warn(`Plugin ${name}: ${warning}`);
    }
    if (result.built) {
      logger.info(`Plugin ${name}: build complete`);
    }
  } catch (error: unknown) {
    logger.error(`Plugin ${name}: build failed`, {
      error: errorMessage(error),
    });
    throw new Error(`Build failed: ${errorMessage(error)}`);
  }
}
