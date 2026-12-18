import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  PluginInstallationRevision,
  PluginUpdatePolicy,
} from '@kontourai/station-contracts/plugin';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import { z } from 'zod';
import { readRegistryInstallAliases } from '../../providers/registries/registry-install-aliases.js';
import { readRegistryCatalogSelection } from '../../providers/registries/registry-source-manager.js';
import { managedRegistryLimits } from '../../security/managed-capability-limits.js';
import type { PackageMcpAdmissionJournal } from './package-mcp-admission.js';
import { pluginAcquisitionOrigin } from './plugin-acquisition-origin.js';
import { computePluginContentDigestAsync } from './plugin-content-integrity.js';
import { resolvePluginMaterialization } from './plugin-incarnation.js';
import { resolvePluginRegistryInstall } from './plugin-install-transaction.js';
import { captureLocalPluginInstallation } from './plugin-installation-local.js';
import { readContainedPluginManifestSyncWithFormat } from './plugin-manifest-bounded-read.js';
import {
  describePluginGrantState,
  getPermissionTier,
  readPluginGrantRecord,
  readPluginGrantRevision,
  requiredPermissionsForManifest,
} from './plugin-permissions.js';
import { ReleaseRefusal } from './plugin-release-feed.js';

export function captureSelection(
  home: string,
  journal: PackageMcpAdmissionJournal,
  name: string,
) {
  const captured = captureLocalPluginInstallation(
    join(home, 'plugins'),
    journal,
    name,
  );
  const item = captured?.installation;
  if (
    !captured?.isCurrent() ||
    !item?.materialization ||
    !item.dataScope ||
    !item.origin
  )
    throw new ReleaseRefusal('Updates need a ready Agent Plugin installation.');
  const plan = journal.activationPlan(item);
  if (
    !plan ||
    plan.origin !== item.origin ||
    plan.artifactDigest !== item.contentDigest
  )
    throw new ReleaseRefusal(
      'Review the installed package before setting up updates.',
    );
  const revision: PluginInstallationRevision = {
    scope: item.journalId,
    installation: name,
    generation: item.incarnation,
    artifact: { digest: item.contentDigest },
    materialization: item.materialization,
    dataScope: item.dataScope,
    origin: item.origin,
  };
  const { manifest } = readContainedPluginManifestSyncWithFormat(
    captured.root.packageRoot,
  );
  return {
    revision,
    plan,
    manifest,
    root: captured.root.packageRoot,
    current: captured.isCurrent,
  };
}
export type Selection = ReturnType<typeof captureSelection>;

export async function verifyOrigin(
  home: string,
  selection: Selection,
  source: string,
) {
  const { revision, plan } = selection;
  if (
    managedRegistryLimits() ||
    plan.registryAcquisition ||
    plan.parent ||
    plan.ownedDependencies.length ||
    plan.skipped?.length ||
    selection.manifest.dependencies?.length
  )
    throw new ReleaseRefusal(
      'This installation requires a separate access or dependency review.',
    );
  const aliases = Object.entries(readRegistryInstallAliases(home)).filter(
    ([, alias]) => alias.pluginName === revision.installation,
  );
  const [registryId, alias] = aliases[0] ?? [];
  if (aliases.length > 1 || alias?.supplyChain)
    throw new ReleaseRefusal('Review the marketplace pin before updating.');
  if (registryId) {
    const resolved = await resolvePluginRegistryInstall(registryId);
    if (
      !resolved ||
      resolved.source !== source ||
      resolved.registryKey !== alias.registryKey
    )
      throw new ReleaseRefusal(
        'The marketplace source changed. Review the listing again.',
      );
  }
  const origin = pluginAcquisitionOrigin({
    projectHomeDir: home,
    source,
    registryKey: alias?.registryKey,
    registryId: registryId
      ? (readRegistryCatalogSelection(registryId)?.itemId ?? registryId)
      : undefined,
  });
  if (origin !== revision.origin)
    throw new ReleaseRefusal(
      'Use the original installation source, including its tag.',
    );
  return { registryId, registryKey: alias?.registryKey };
}

export async function verifyAccess(home: string, selection: Selection) {
  const { manifest, revision, plan } = selection;
  const permissions = requiredPermissionsForManifest(manifest).sort();
  const grantRevision = readPluginGrantRevision(home, manifest.name);
  const digest = await computePluginContentDigestAsync(
    join(home, 'plugins'),
    manifest.name,
  );
  const state = describePluginGrantState(
    readPluginGrantRecord(home, manifest.name),
    digest,
  );
  if (
    !selection.current() ||
    digest !== revision.artifact.digest ||
    manifest.name !== revision.installation ||
    plan.consent.kind !== 'operator-decision' ||
    !isDeepStrictEqual([...plan.consent.permissions].sort(), permissions) ||
    permissions.some(
      (p) => getPermissionTier(p) === 'trusted' || !state.granted.includes(p),
    ) ||
    !isDeepStrictEqual([...state.granted].sort(), permissions)
  )
    throw new ReleaseRefusal(
      'Installed code or permissions need review in Apps.',
    );
  return { permissions, grantRevision };
}

async function declarations(root: string) {
  const read = async (file: string) =>
    JSON.parse(await readFile(join(root, file), 'utf8'));
  const { version, description, ...manifest } = await read('plugin.json');
  const optional = async (file: string) => {
    try {
      return await read(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  const pkg = await optional('package.json');
  const agentSettings = [];
  for (const agent of readContainedPluginManifestSyncWithFormat(root).manifest
    .agents ?? []) {
    if (
      !/^(?:\.\/)?agents\/[a-zA-Z0-9._-]+\/agent\.json$/.test(agent.source) ||
      agent.source.includes('..')
    )
      throw new ReleaseRefusal('Review this Agent layout before updating.');
    const { prompt, description, ...settings } = await read(agent.source);
    agentSettings.push(settings);
  }
  return {
    manifest,
    mcp: await optional('mcp.json'),
    agentSettings,
    dependencies: pkg?.dependencies,
    optionalDependencies: pkg?.optionalDependencies,
    scripts: pkg?.scripts,
  };
}
export async function verifyPackage(
  previous: Selection,
  root: string,
  version: string,
) {
  const next = readContainedPluginManifestSyncWithFormat(root);
  if (
    next.format !== 'agent-plugin-1.0' ||
    next.manifest.version !== version ||
    next.manifest.name !== previous.manifest.name ||
    !isDeepStrictEqual(
      await declarations(previous.root),
      await declarations(root),
    )
  )
    throw new ReleaseRefusal(
      'The package, access or dependencies changed. Preview the release before installing.',
    );
}

export function priorPackage(home: string, selection: Selection) {
  const previous = selection.plan.previous;
  if (
    !previous ||
    previous.origin !== selection.revision.origin ||
    previous.dataScope !== selection.revision.dataScope ||
    previous.installation !== selection.manifest.name
  )
    throw new ReleaseRefusal('No matching previous installation is available.');
  const root = resolvePluginMaterialization(
    join(home, 'plugins'),
    previous.installation,
    previous.materialization,
  );
  if (root.dataScope !== previous.dataScope)
    throw new ReleaseRefusal('The retained data has changed.');
  return {
    root: root.packageRoot,
    digest: previous.artifact.digest,
    version: readContainedPluginManifestSyncWithFormat(root.packageRoot)
      .manifest.version,
  };
}

export interface RolloutRuntime {
  busy(): boolean;
  jobs(): Promise<SchedulerJob[]>;
  probe(name: string): Promise<unknown>;
}
function automationJobs(selection: Selection, jobs: SchedulerJob[]) {
  const names = new Set(selection.plan.agents.map((agent) => agent.slug));
  return jobs.filter(
    (j) =>
      names.has(j.agent ?? '') ||
      (j.target?.kind === 'dedicated' && names.has(j.target.agent)),
  );
}
export async function checkWindow(
  runtime: RolloutRuntime,
  selection: Selection,
  policy: PluginUpdatePolicy,
  automatic: boolean,
) {
  const jobs = automationJobs(selection, await runtime.jobs());
  const now = new Date();
  if (
    automatic &&
    policy.window === 'overnight' &&
    (now.getHours() < 1 || now.getHours() >= 5)
  )
    return 'Waiting for 1–5 AM on the Station host.';
  if (runtime.busy()) return 'Waiting for active turns to finish.';
  if (
    policy.protect &&
    jobs.some((job) => {
      if (!job.enabled) return false;
      const due =
        job.schedule?.kind === 'at'
          ? job.schedule.timeMs
          : Date.parse(job.nextRun ?? '');
      return !Number.isFinite(due) || due <= now.getTime() + 30 * 60_000;
    })
  )
    return 'Waiting for a clear 30-minute window before the next automation.';
  return null;
}

export async function snapshot(
  runtime: RolloutRuntime,
  selection: Selection,
  policy: PluginUpdatePolicy,
) {
  const jobs = automationJobs(selection, await runtime.jobs())
    .map((j) => ({
      name: j.name,
      owner: j.unattendedPrincipal,
      enabled: j.enabled,
      schedule: j.schedule,
      agent: j.agent,
      prompt: j.prompt,
      target: j.target,
      cron: j.cron,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!policy.rehearse) return { jobs };
  const result = z
    .object({
      structuredContent: z.object({
        result: z.object({
          ok: z.literal(true),
          version: z.literal(selection.manifest.version),
          fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        }),
      }),
    })
    .safeParse(await runtime.probe(selection.manifest.name));
  if (!result.success)
    throw new ReleaseRefusal(
      'Offline rehearsal failed. Check support for station_update_check.',
    );
  return {
    jobs,
    fingerprint: result.data.structuredContent.result.fingerprint,
  };
}
