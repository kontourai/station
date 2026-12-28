import { mkdtempSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import type {
  PackageMcpAdmissionJournal,
  PackageMcpInstallation,
} from './package-mcp-admission.js';
import {
  type PluginActivationPermit,
  pluginActivationDescriptorDigest,
} from './plugin-activation-plan.js';
import {
  localPluginArtifactSource,
  materializePluginArtifact,
} from './plugin-artifact-local.js';
import {
  computePluginContentDigest,
  withPluginContentLock,
} from './plugin-content-integrity.js';
import {
  type InstalledPluginRoot,
  PluginDataMissingError,
  PluginFilesMissingError,
  pluginPlaceState,
  prepareLocalPluginDataScope,
  preparePluginIncarnation,
  publishPluginIncarnation,
  resolveInstalledPluginRoot,
  resolvePluginMaterialization,
} from './plugin-incarnation.js';
import {
  type PluginDataScopeBackend,
  PluginInstallationConflict,
  type PluginInstallationHost,
  type PluginInstallationRevision,
  PluginInstallationService,
  type PluginInstallationStateBackend,
  type PluginMaterializationBackend,
} from './plugin-installation-service.js';
import { readPluginManifestFileSyncWithFormat } from './plugin-manifest-loader.js';

export function localPluginInstallationState(
  journal: PackageMcpAdmissionJournal,
): PluginInstallationStateBackend {
  const project = (
    value: PackageMcpInstallation,
  ): PluginInstallationRevision => {
    if (!value.materialization || !value.dataScope)
      throw new PluginInstallationConflict('record-incomplete');
    return {
      scope: value.journalId,
      installation: value.pluginId,
      generation: value.incarnation,
      artifact: { digest: value.contentDigest },
      materialization: value.materialization,
      dataScope: value.dataScope,
      ...(value.origin ? { origin: value.origin } : {}),
    };
  };
  const reference = (
    value: PluginInstallationRevision,
  ): PackageMcpInstallation => ({
    journalId: value.scope,
    pluginId: value.installation,
    incarnation: value.generation,
    contentDigest: value.artifact.digest,
    materialization: value.materialization,
    dataScope: value.dataScope,
    ...(value.origin ? { origin: value.origin } : {}),
  });
  return {
    async activationPlan(revision) {
      return journal.activationPlan(reference(revision));
    },
    async recorded(revision) {
      return journal.installationRecorded(reference(revision));
    },
    async current(id) {
      const result = journal.currentInstallation(id);
      if (result.state === 'unavailable')
        throw new PluginInstallationConflict('record-unavailable');
      return result.state === 'observed' ? project(result.installation) : null;
    },
    async create(id, value) {
      const result = journal.recordInstallation({
        pluginId: id,
        contentDigest: value.artifact.digest,
        materialization: value.reference,
        dataScope: value.dataScope,
        ...(value.origin ? { origin: value.origin } : {}),
        ...(value.activationPlan
          ? { activationPlan: value.activationPlan }
          : {}),
        previous: null,
      });
      if (result.state !== 'recorded')
        throw new PluginInstallationConflict(`record-${result.state}`);
      return project(result.installation);
    },
    async fence(expected) {
      const result = journal.requestRetirement(reference(expected));
      if (result.state !== 'fenced')
        throw new PluginInstallationConflict(`record-${result.state}`);
      return {
        async replace(next) {
          const replaced = result.retirement.replace({
            contentDigest: next.artifact.digest,
            materialization: next.reference,
            dataScope: next.dataScope,
            ...(next.origin ? { origin: next.origin } : {}),
            ...(next.activationPlan
              ? { activationPlan: next.activationPlan }
              : {}),
          });
          if (replaced.state !== 'recorded')
            throw new PluginInstallationConflict(`record-${replaced.state}`);
          return project(replaced.installation);
        },
        async withdraw() {
          if (result.retirement.withdraw().state !== 'applied')
            throw new PluginInstallationConflict('record-changed');
        },
        async cancel() {
          if (result.retirement.cancel().state !== 'applied')
            throw new PluginInstallationConflict('record-changed');
        },
      };
    },
  };
}

/** Filesystem paths are confined to this execution/materialization adapter. */
export function localPluginMaterializations(
  pluginsDir: string,
  stagedSource?: string,
): PluginMaterializationBackend {
  const roots = new Map<string, InstalledPluginRoot>();
  /**
   * The activation a package declares. A selected package whose manifest this
   * Station refuses, or whose files are gone, declares none: it cannot run, and
   * it must still be possible to remove or replace it.
   */
  const declaredActivation = (packageRoot: string) => {
    let parsed: ReturnType<typeof readPluginManifestFileSyncWithFormat>;
    try {
      parsed = readPluginManifestFileSyncWithFormat(
        join(packageRoot, 'plugin.json'),
      );
    } catch {
      return undefined;
    }
    return parsed.format === 'agent-plugin-1.0' &&
      parsed.stationExtension?.status === 'validated'
      ? pluginActivationDescriptorDigest(parsed.manifest)
      : undefined;
  };
  const capture = (root: InstalledPluginRoot) => {
    if (!root.generation)
      throw new PluginInstallationConflict('files-incomplete');
    const digest = computePluginContentDigest(
      dirname(root.packageRoot),
      basename(root.packageRoot),
    );
    if (!digest) throw new PluginInstallationConflict('files-incomplete');
    roots.set(root.generation, root);
    const activationDescriptor = declaredActivation(root.packageRoot);
    return {
      reference: root.generation,
      dataScope: root.dataScope!,
      artifact: { digest },
      ...(activationDescriptor ? { activationDescriptor } : {}),
    };
  };
  return {
    async describe(id, reference) {
      return capture(resolvePluginMaterialization(pluginsDir, id, reference));
    },
    async current(id) {
      const root = resolveInstalledPluginRoot(pluginsDir, id);
      return root ? capture(root) : null;
    },
    async prepare(id, artifact, data) {
      if (
        !stagedSource ||
        computePluginContentDigest(
          dirname(stagedSource),
          basename(stagedSource),
        ) !== artifact.digest
      )
        throw new PluginInstallationConflict('files-changed');
      const prepared = preparePluginIncarnation(
        pluginsDir,
        id,
        stagedSource,
        data,
      );
      // New code is only ever published with a manifest Station accepts.
      readPluginManifestFileSyncWithFormat(
        join(prepared.captured.packageRoot, 'plugin.json'),
      );
      const captured = capture(prepared.captured);
      if (captured.artifact.digest !== artifact.digest)
        throw new PluginInstallationConflict('files-changed');
      return captured;
    },
    async select(id, next, expected) {
      await withPluginContentLock(pluginsDir, id, async () => {
        const release = await acquireFileMutationLockAsync(
          join(pluginsDir, '.selection-publication.mutation'),
        );
        try {
          const current = resolveInstalledPluginRoot(pluginsDir, id);
          if (
            (current?.generation ?? null) !== (expected?.reference ?? null) ||
            (current?.dataScope ?? null) !== (expected?.dataScope ?? null)
          )
            throw new PluginInstallationConflict('files-changed');
          const root = next
            ? (roots.get(next.reference) ??
              resolvePluginMaterialization(pluginsDir, id, next.reference))
            : null;
          if (next && root) {
            const actual = capture(root);
            if (
              actual.artifact.digest !== next.artifact.digest ||
              actual.dataScope !== next.dataScope
            )
              throw new PluginInstallationConflict('files-changed');
          }
          publishPluginIncarnation(pluginsDir, id, root);
        } finally {
          await release();
        }
      });
    },
  };
}
export function createLocalPluginInstallationService(
  pluginsDir: string,
  journal: PackageMcpAdmissionJournal,
  stagedSource?: string,
) {
  return new PluginInstallationService(
    localPluginInstallationState(journal),
    localPluginMaterializations(pluginsDir, stagedSource),
    localPluginDataScopes(pluginsDir),
  );
}

export function localPluginDataScopes(
  pluginsDir: string,
): PluginDataScopeBackend {
  return {
    async prepare(installation, previous, choice) {
      return prepareLocalPluginDataScope(
        pluginsDir,
        installation,
        previous,
        choice,
      );
    },
  };
}

/** Rebuild compatibility projections from the journal, never infer selection from directory presence. */
export async function reconcileLocalPluginInstallations(
  pluginsDir: string,
  journal: PackageMcpAdmissionJournal,
) {
  const selected = journal.selectedInstallations();
  if (selected.state !== 'observed')
    return { status: 'pending' as const, pending: ['installation-authority'] };
  const pending: string[] = [];
  for (const installation of selected.installations) {
    if (!installation.materialization) continue;
    try {
      await createLocalPluginInstallationService(pluginsDir, journal).reconcile(
        installation.pluginId,
      );
    } catch {
      pending.push(installation.pluginId);
    }
  }
  return {
    status: pending.length ? ('pending' as const) : ('applied' as const),
    pending,
  };
}

export function createLocalPluginInstallationHost(
  pluginsDir: string,
  journal: PackageMcpAdmissionJournal,
): PluginInstallationHost {
  return {
    async service(artifact) {
      const source = artifact ? localPluginArtifactSource(artifact) : undefined;
      const ordinary = createLocalPluginInstallationService(
        pluginsDir,
        journal,
        source,
      );
      if (!artifact || source) return ordinary;
      return {
        inspect: (id) => ordinary.inspect(id),
        compensate: (input) => ordinary.compensate(input),
        withdraw: (revision) => ordinary.withdraw(revision),
        reconcile: (id) => ordinary.reconcile(id),
        async install(input) {
          const temporary = mkdtempSync(join(pluginsDir, '.artifact-'));
          try {
            await materializePluginArtifact(artifact, temporary);
            return await createLocalPluginInstallationService(
              pluginsDir,
              journal,
              temporary,
            ).install(input);
          } finally {
            rmSync(temporary, { recursive: true, force: true });
          }
        },
      };
    },
    reconcile: () => reconcileLocalPluginInstallations(pluginsDir, journal),
  };
}

/** Local execution capture. The journal owns selection; directory aliases are
 * projections only. Callers retain this currentness capability across awaits. */
export function captureLocalPluginInstallation(
  pluginsDir: string,
  journal: PackageMcpAdmissionJournal,
  pluginId: string,
): {
  root: InstalledPluginRoot;
  installation: PackageMcpInstallation | null;
  isCurrent(): boolean;
} | null {
  const observed = journal.currentInstallation(pluginId);
  if (observed.state === 'unavailable')
    throw new PluginInstallationConflict('record-unavailable');
  if (observed.state === 'observed') {
    const installation = observed.installation;
    if (!installation.materialization || !installation.dataScope)
      throw new PluginInstallationConflict('record-incomplete');
    let root: InstalledPluginRoot;
    try {
      root = resolvePluginMaterialization(
        pluginsDir,
        pluginId,
        installation.materialization,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT')
        throw pluginPlaceState(pluginsDir, pluginId, {
          generation: installation.materialization,
          dataScope: installation.dataScope,
        }) === 'data-missing'
          ? new PluginDataMissingError()
          : new PluginFilesMissingError();
      throw error;
    }
    if (root.dataScope !== installation.dataScope)
      throw new PluginInstallationConflict('files-changed');
    return Object.freeze({
      root,
      installation,
      isCurrent() {
        try {
          return (
            journal.admissionOpen(installation) &&
            resolvePluginMaterialization(
              pluginsDir,
              pluginId,
              installation.materialization!,
            ).dataScope === installation.dataScope
          );
        } catch {
          return false;
        }
      },
    });
  }
  const root = resolveInstalledPluginRoot(pluginsDir, pluginId);
  if (!root) return null;
  if (root.kind !== 'legacy')
    throw new PluginInstallationConflict('record-missing');
  return Object.freeze({
    root,
    installation: null,
    isCurrent() {
      try {
        return (
          journal.currentInstallation(pluginId).state === 'not-observed' &&
          resolveInstalledPluginRoot(pluginsDir, pluginId)?.kind === 'legacy'
        );
      } catch {
        return false;
      }
    },
  });
}

/** Installer-only materialization access; a pending package is never exposed
 * by a public allowPending flag on the normal execution capture. */
export function captureLocalPluginActivation(
  pluginsDir: string,
  journal: PackageMcpAdmissionJournal,
  permit: PluginActivationPermit,
) {
  const installation = journal.activationInstallation(permit);
  const root = resolvePluginMaterialization(
    pluginsDir,
    installation.pluginId,
    installation.materialization!,
  );
  if (root.dataScope !== installation.dataScope)
    throw new PluginInstallationConflict('files-changed');
  return {
    root,
    installation,
    isCurrent() {
      try {
        if (!journal.activationPermitCurrent(permit)) return false;
        const selected = journal.currentInstallation(installation.pluginId);
        const current =
          selected.state === 'observed' &&
          journal.admissionOpen(selected.installation)
            ? selected.installation
            : journal.activationInstallation(permit);
        return (
          current.incarnation === installation.incarnation &&
          current.contentDigest === installation.contentDigest &&
          current.materialization === installation.materialization &&
          current.dataScope === installation.dataScope &&
          current.origin === installation.origin &&
          resolvePluginMaterialization(
            pluginsDir,
            installation.pluginId,
            installation.materialization!,
          ).dataScope === installation.dataScope &&
          computePluginContentDigest(
            dirname(root.packageRoot),
            basename(root.packageRoot),
          ) === installation.contentDigest
        );
      } catch {
        return false;
      }
    },
  };
}
