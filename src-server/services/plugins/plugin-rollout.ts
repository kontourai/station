import { realpath, rm } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type PluginRelease,
  type PluginUpdatePolicy,
  type PluginUpdateRecord,
} from '@kontourai/station-contracts/plugin';
import { lt, valid } from 'semver';
import { z } from 'zod';
import { settleRetiredPreviewChoice } from '../feature-previews/retired-preview-choices.js';
import type { PackageMcpAdmissionJournal } from './package-mcp-admission.js';
import type { PluginInstallTransactionDeps } from './plugin-install-transaction.js';
import { readContainedPluginManifestSyncWithFormat } from './plugin-manifest-bounded-read.js';
import { readPluginGrantRevision } from './plugin-permissions.js';
import {
  ReleaseRefusal,
  readReleaseList,
  releaseKey,
  releaseLocation,
  selectRelease,
} from './plugin-release-feed.js';
import {
  captureSelection,
  checkWindow,
  priorPackage,
  type RolloutRuntime,
  type Selection,
  snapshot,
  verifyAccess,
  verifyOrigin,
  verifyPackage,
} from './plugin-rollout-checks.js';
import {
  type Enrollment,
  policySchema,
  UpdatePreferences,
} from './plugin-rollout-policy.js';
import { fetchPluginSource } from './plugin-source.js';
import { observeLocalPluginSourceDigest } from './plugin-source-digest.js';

const revision = z.string().min(1).max(50);
export const updateCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read') }).strict(),
  z
    .object({
      action: z.literal('save'),
      revision,
      policy: policySchema,
      defaultMode: z.enum(['automatic', 'notify']),
    })
    .strict(),
  z.object({ action: z.literal('forget'), revision }).strict(),
  z.object({ action: z.literal('check'), revision }).strict(),
  z
    .object({ action: z.literal('apply'), revision, digest: z.string() })
    .strict(),
  z.object({ action: z.literal('rollback'), revision }).strict(),
]);
type Command = z.infer<typeof updateCommand>;
interface PackageChange {
  selection: Selection;
  directory: string;
  digest: string;
  retained: boolean;
  source: string;
  registry: Awaited<ReturnType<typeof verifyOrigin>>;
  access: Awaited<ReturnType<typeof verifyAccess>>;
  recheck(): Promise<void>;
}
interface Host
  extends RolloutRuntime,
    Pick<
      PluginInstallTransactionDeps,
      'pluginsDir' | 'projectHomeDir' | 'logger'
    > {
  journal: PackageMcpAdmissionJournal;
  disabled(name: string): boolean;
  install(
    change: PackageChange,
  ): Promise<{ generation: string; pending: boolean }>;
  notify(update: PluginUpdateRecord): void;
}
const now = () => new Date().toISOString();
const stale = 'Installation or settings changed. Refresh and try again.';
const noSource = 'Check the publisher’s release list and try again.';
export class PluginRollouts {
  private preferences: UpdatePreferences;
  private running = false;
  /** Whether the retired preview's saved choice is settled (see below). */
  private retiredPreview: Promise<boolean>;
  constructor(private host: Host) {
    this.preferences = new UpdatePreferences(host.projectHomeDir);
    this.retiredPreview = this.settleRetiredPreview();
  }
  /**
   * Plugin updates graduated on 2026-12-21. Its preview being off kept every
   * followed app from being checked and updated, so a home whose saved
   * choice was off pins each followed app once, before any check or change:
   * graduating never starts scheduled installs the owner had held back. A
   * failure is logged and retried before the next check.
   */
  private async settleRetiredPreview(): Promise<boolean> {
    try {
      await settleRetiredPreviewChoice(
        this.host.projectHomeDir,
        'plugin-updates',
        'graduated',
        async (saved) => {
          if (saved !== false) return;
          const { revision, entries } = this.preferences.read();
          if (
            Object.values(entries).every((row) => row.policy.mode === 'pinned')
          )
            return;
          await this.preferences.change(revision, (state) => {
            for (const row of Object.values(state.entries))
              row.policy = { ...row.policy, mode: 'pinned' };
          });
        },
      );
      return true;
    } catch (error) {
      this.host.logger.warn(
        'Plugin updates wait: the retired preview choice could not be settled.',
        { error },
      );
      return false;
    }
  }
  private async retiredPreviewSettled(): Promise<boolean> {
    if (await this.retiredPreview) return true;
    this.retiredPreview = this.settleRetiredPreview();
    return this.retiredPreview;
  }
  private capture(name: string) {
    return captureSelection(this.host.projectHomeDir, this.host.journal, name);
  }
  manages(name: string) {
    const row = this.preferences.entry(name);
    return !!row && this.capture(name).revision.generation === row.generation;
  }
  private guard(name: string, revision: string) {
    if (this.preferences.read().revision !== revision)
      throw new ReleaseRefusal(stale);
    if (this.host.disabled(name))
      throw new ReleaseRefusal(
        'Updates are paused in safe mode or while this app is disabled.',
      );
  }
  async run(name: string, command: Command, scheduled = false) {
    const view = () => {
      const selection = this.capture(name);
      return this.preferences.view(
        name,
        selection.revision.generation,
        selection.manifest.version,
      );
    };
    if (command.action === 'read') return view();
    if (!(await this.retiredPreviewSettled()))
      throw new ReleaseRefusal(
        'Update settings are unavailable. Try again shortly.',
      );
    if (this.running)
      throw new ReleaseRefusal(
        'Another update is in progress. Try again shortly.',
      );
    this.running = true;
    try {
      const selection = this.capture(name);
      const { revision } = this.preferences.read();
      if (
        command.revision !==
        this.preferences.token(name, selection.revision.generation, revision)
      )
        throw new ReleaseRefusal(stale);
      if (command.action === 'forget') {
        await this.preferences.change(revision, (state) => {
          delete state.entries[name];
        });
      } else if (command.action === 'save') {
        await this.save(selection, { ...command, revision });
      } else {
        this.guard(name, revision);
        const row = this.preferences.entry(name);
        if (!row || row.generation !== selection.revision.generation)
          throw new ReleaseRefusal('Save update settings first.');
        if (row.policy.mode === 'pinned' && command.action !== 'rollback')
          throw new ReleaseRefusal('Unpin before checking for updates.');
        try {
          await this.process(
            selection,
            row,
            { ...command, revision },
            scheduled,
          );
        } catch (error) {
          const message =
            error instanceof ReleaseRefusal
              ? error.guidance
              : 'Update failed. Review the installed version, access and release source.';
          this.host.logger.warn('Plugin update failed', { name, error });
          if (this.preferences.read().revision === revision)
            await this.preferences.change(revision, (state) => {
              Object.assign(state.entries[name], {
                checked: now(),
                retry: false,
                message,
                candidate: undefined,
              });
            });
          throw new ReleaseRefusal(message);
        }
      }
      return view();
    } finally {
      this.running = false;
    }
  }
  private async save(
    selection: Selection,
    command: Extract<Command, { action: 'save' }>,
  ) {
    const { revision, defaultMode } = command;
    const policy = { ...command.policy };
    const { name } = selection.manifest;
    const home = this.host.projectHomeDir;
    const previous = this.preferences.entry(name);
    const generation = selection.revision.generation;
    if (policy.mode === 'pinned') {
      // A pin can be set without a source and cannot change rollback authority.
      policy.source =
        previous?.generation === generation ? previous.policy.source : '';
      policy.publicKey =
        previous?.generation === generation ? previous.policy.publicKey : '';
    } else {
      releaseLocation(policy.source, name);
      if (policy.channel === 'development') {
        if (policy.mode !== 'notify')
          throw new ReleaseRefusal(
            'Development requires manual approval for each update.',
          );
      } else releaseKey(policy.publicKey);
      await verifyOrigin(home, selection, policy.source);
      await verifyAccess(home, selection);
    }
    if (!selection.current()) throw new ReleaseRefusal(stale);
    await this.preferences.change(revision, (state) => {
      state.defaultMode = defaultMode;
      state.entries[name] = {
        generation,
        policy,
        grantRevision: readPluginGrantRevision(home, name),
        previous:
          previous?.generation === generation ? previous.previous : undefined,
      };
    });
  }
  private async stage<T>(
    policy: PluginUpdatePolicy,
    tag: string | undefined,
    use: (directory: string, digest: string) => Promise<T>,
  ) {
    const source = isAbsolute(policy.source)
      ? policy.source
      : policy.source.split('#')[0] + (tag ? '#' + tag : '');
    const staged = await fetchPluginSource(
      source,
      this.host.pluginsDir,
      this.host.logger,
      { excludeGitMetadata: true },
    );
    if ('error' in staged)
      throw new ReleaseRefusal(
        'Cannot fetch this package. Check the source and release tag.',
      );
    try {
      const observed = await observeLocalPluginSourceDigest(staged.tempDir);
      if ('unavailable' in observed)
        throw new ReleaseRefusal('Unreadable or oversized package.');
      return await use(await realpath(staged.tempDir), observed.digest);
    } finally {
      await rm(staged.tempDir, { recursive: true, force: true });
    }
  }
  private async discover(
    selection: Selection,
    policy: PluginUpdatePolicy,
  ): Promise<PluginRelease | undefined> {
    const { name, version } = selection.manifest;
    if (policy.channel === 'development')
      return this.stage(policy, undefined, async (directory, digest) => {
        const next =
          readContainedPluginManifestSyncWithFormat(directory).manifest.version;
        if (!valid(next) || lt(next, version))
          throw new ReleaseRefusal(
            'Development version is invalid or older than the installation.',
          );
        if (digest === selection.plan.sourceDigest) return;
        await verifyPackage(selection, directory, next);
        return {
          version: next,
          digest,
          tag: 'development',
          notes:
            'Unsigned development build. Verify the source and digest before installing.',
        };
      });
    try {
      return selectRelease(
        await readReleaseList(policy.source, name),
        name,
        version,
        policy,
      );
    } catch (error) {
      if (error instanceof ReleaseRefusal) throw error;
      throw new ReleaseRefusal(noSource);
    }
  }
  private async process(
    selection: Selection,
    row: Enrollment,
    command: Extract<Command, { action: 'check' | 'apply' | 'rollback' }>,
    scheduled: boolean,
  ) {
    const { name, version } = selection.manifest;
    const { policy } = row;
    const { revision } = command;
    const home = this.host.projectHomeDir;
    const registry = await verifyOrigin(home, selection, policy.source);
    const access = await verifyAccess(home, selection);
    if (row.grantRevision !== access.grantRevision)
      throw new ReleaseRefusal(
        'Permissions changed. Review and save update settings again.',
      );
    const rollback = command.action === 'rollback';
    const candidate = rollback
      ? undefined
      : await this.discover(selection, policy);
    this.guard(name, revision);
    if (!selection.current()) throw new ReleaseRefusal(stale);
    if (
      command.action === 'apply' &&
      (!candidate ||
        command.digest !== candidate.digest ||
        !isDeepStrictEqual(row.candidate, candidate))
    )
      throw new ReleaseRefusal(
        'The release changed. Check again before applying.',
      );
    const followsAutomatic =
      policy.mode === 'automatic' ||
      (policy.mode === 'inherit' &&
        this.preferences.read().defaultMode === 'automatic');
    const automatic = scheduled && followsAutomatic;
    const applying =
      rollback || (!!candidate && (automatic || command.action === 'apply'));
    const hold = applying
      ? await checkWindow(this.host, selection, policy, automatic)
      : null;
    if (!applying || hold) {
      const message =
        hold ??
        (candidate
          ? 'Update available. Review the release before installing.'
          : 'Up to date.');
      await this.preferences.change(revision, (state) => {
        Object.assign(state.entries[name], {
          candidate,
          message,
          checked: now(),
          retry: !!candidate && followsAutomatic,
        });
      });
      if (candidate && row.candidate?.digest !== candidate.digest)
        this.host.notify({
          name,
          currentVersion: version,
          latestVersion: candidate.version,
          source: 'publisher',
        });
      return;
    }
    const before = await snapshot(this.host, selection, policy);
    const install = async (
      current: Selection,
      directory: string,
      digest: string,
      target: string,
      retained: boolean,
    ) => {
      await verifyPackage(current, directory, target);
      const currentAccess =
        current === selection ? access : await verifyAccess(home, current);
      const recheck = async () => {
        const hold = await checkWindow(this.host, current, policy, automatic);
        if (hold) throw new ReleaseRefusal(hold);
        this.guard(name, revision);
        if (
          !current.current() ||
          readPluginGrantRevision(home, name) !== currentAccess.grantRevision
        )
          throw new ReleaseRefusal(stale);
      };
      await recheck();
      const result = await this.host.install({
        selection: current,
        directory,
        digest,
        retained,
        source: policy.source,
        registry,
        access: currentAccess,
        recheck,
      });
      if (result.pending)
        throw new ReleaseRefusal(
          'Activation pending. Check Apps before continuing.',
        );
      const active = this.capture(name);
      if (
        result.generation !== active.revision.generation ||
        active.revision.dataScope !== selection.revision.dataScope ||
        active.manifest.version !== target
      )
        throw new ReleaseRefusal(stale);
      return active;
    };
    const restore = async (current: Selection) => {
      const previous = priorPackage(home, current);
      if (
        previous.version !== (rollback ? row.previous : version) ||
        (!rollback && previous.digest !== selection.revision.artifact.digest)
      )
        throw new ReleaseRefusal('The previous package is unavailable.');
      return install(
        current,
        previous.root,
        previous.digest,
        previous.version,
        true,
      );
    };
    let active = rollback
      ? await restore(selection)
      : await this.stage(
          policy,
          policy.channel === 'development' ? undefined : candidate!.tag,
          async (directory, digest) => {
            if (digest !== candidate!.digest)
              throw new ReleaseRefusal(
                'Package digest changed. Check the release again.',
              );
            return install(
              selection,
              directory,
              digest,
              candidate!.version,
              false,
            );
          },
        );
    const healthy = async () => {
      this.guard(name, revision);
      await verifyAccess(home, active);
      if (!isDeepStrictEqual(before, await snapshot(this.host, active, policy)))
        throw new ReleaseRefusal('The saved state changed.');
    };
    let restored = rollback;
    let message = rollback
      ? 'Previous version restored and pinned.'
      : 'Update verified.';
    try {
      await healthy();
    } catch {
      if (rollback)
        throw new ReleaseRefusal(
          'Restore could not be verified. Check the installation and saved data.',
        );
      try {
        active = await restore(active);
        await healthy();
        restored = true;
        message =
          'Verification failed. Restored and pinned the previous version.';
      } catch {
        throw new ReleaseRefusal(
          'Verification and recovery could not be confirmed. Review Apps before continuing.',
        );
      }
    }
    if (!active.current()) throw new ReleaseRefusal(stale);
    await this.preferences.change(revision, (state) => {
      state.entries[name] = {
        generation: active.revision.generation,
        grantRevision: readPluginGrantRevision(home, name),
        policy: restored ? { ...policy, mode: 'pinned' } : policy,
        checked: now(),
        rehearsed: policy.rehearse ? now() : undefined,
        previous: restored ? undefined : version,
        message,
      };
    });
  }
  async tick() {
    if (this.running || !(await this.retiredPreviewSettled())) return;
    for (const name of Object.keys(this.preferences.read().entries)) {
      const { revision, entries } = this.preferences.read();
      const row = entries[name];
      if (
        !row ||
        row.policy.mode === 'pinned' ||
        row.policy.channel === 'development' ||
        this.host.disabled(name)
      )
        continue;
      const interval = row.retry ? 5 * 60_000 : 6 * 3600_000;
      if (row.checked && Date.now() - Date.parse(row.checked) < interval)
        continue;
      try {
        if (this.manages(name))
          await this.run(
            name,
            {
              action: 'check',
              revision: this.preferences.token(name, row.generation, revision),
            },
            true,
          );
      } catch (error) {
        this.host.logger.debug('Scheduled plugin update skipped', {
          name,
          error,
        });
      }
    }
  }
}
