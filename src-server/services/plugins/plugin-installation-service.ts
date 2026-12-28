import type { PluginActivationPlan } from './plugin-activation-plan.js';

/** Installation intent boundary. Backend adapters carry their own locations;
 * these values never require a filesystem path, process ID, or server account. */
interface PluginArtifactReference {
  readonly digest: string;
}
export type PluginArtifactEntry =
  | { readonly path: string; readonly kind: 'directory' }
  | {
      readonly path: string;
      readonly kind: 'file';
      readonly bytes: Uint8Array;
      readonly executable?: boolean;
    }
  | {
      readonly path: string;
      readonly kind: 'symlink';
      readonly target: string;
    };
/** Content capability issued by the acquisition owner; alternate hosts can
 * consume bytes without knowing any local staging path. */
export interface PreparedPluginArtifact extends PluginArtifactReference {
  readEntries(): AsyncIterable<PluginArtifactEntry>;
}
export interface PluginInstallationHost {
  service(
    artifact?: PreparedPluginArtifact,
  ): Promise<
    Pick<
      PluginInstallationService,
      'inspect' | 'install' | 'withdraw' | 'reconcile' | 'compensate'
    >
  >;
  reconcile(): Promise<{ status: 'applied' | 'pending'; pending: string[] }>;
}
export type { PluginInstallationRevision } from '@kontourai/station-contracts/plugin';

import type { PluginInstallationRevision } from '@kontourai/station-contracts/plugin';

interface PluginMaterialization {
  readonly reference: string;
  readonly dataScope: string;
  readonly origin?: string;
  readonly activationPlan?: PluginActivationPlan;
  readonly activationDescriptor?: string;
  readonly artifact: PluginArtifactReference;
}
export interface PluginInstallationStateBackend {
  /** Optional capability: retained host-activation evidence for safe recovery. */
  activationPlan?(
    revision: PluginInstallationRevision,
  ): Promise<PluginActivationPlan | null>;
  recorded(revision: PluginInstallationRevision): Promise<boolean>;
  current(installation: string): Promise<PluginInstallationRevision | null>;
  create(
    installation: string,
    materialization: PluginMaterialization,
  ): Promise<PluginInstallationRevision>;
  fence(expected: PluginInstallationRevision): Promise<{
    replace(next: PluginMaterialization): Promise<PluginInstallationRevision>;
    withdraw(): Promise<void>;
    cancel(): Promise<void>;
  }>;
}
export interface PluginMaterializationBackend {
  describe(
    installation: string,
    reference: string,
  ): Promise<PluginMaterialization>;
  current(installation: string): Promise<PluginMaterialization | null>;
  prepare(
    installation: string,
    artifact: PluginArtifactReference,
    dataScope: string,
  ): Promise<PluginMaterialization>;
  select(
    installation: string,
    next: PluginMaterialization | null,
    expected: PluginMaterialization | null,
  ): Promise<void>;
}
export interface PluginDataScopeBackend {
  prepare(
    installation: string,
    previous: string | null,
    choice: 'preserve' | 'retain-and-reset',
  ): Promise<string>;
}
/** Which of the checks refused. For the log; it names no app and no path. */
export type PluginInstallationConflictReason =
  | 'record-changed'
  | 'record-incomplete'
  | 'record-missing'
  | 'record-unavailable'
  | 'record-stale'
  | 'record-blocked'
  | 'files-changed'
  | 'files-incomplete';
export class PluginInstallationConflict extends Error {
  constructor(readonly reason: PluginInstallationConflictReason) {
    super(
      'Plugin installation changed or its authority is unavailable; inspect and retry.',
    );
    this.name = 'PluginInstallationConflict';
  }
}
export class PluginInstallationPending extends Error {
  readonly code = 'plugin-projection-pending';
  constructor(readonly selected: PluginInstallationRevision | null) {
    super(
      'Plugin selection is recorded but its catalog projection is pending. Reload plugins to reconcile it; stored code and data are retained.',
    );
    this.name = 'PluginInstallationPending';
  }
}
function same(
  a: PluginInstallationRevision | null,
  b: PluginInstallationRevision | null,
): boolean {
  return a === null || b === null
    ? a === b
    : a.scope === b.scope &&
        a.installation === b.installation &&
        a.generation === b.generation &&
        a.materialization === b.materialization &&
        a.dataScope === b.dataScope &&
        a.origin === b.origin &&
        a.artifact.digest === b.artifact.digest;
}

/**
 * Whether the pointer names the selected place. Its content may differ: a
 * plugin whose files were damaged or deleted must still be removable and
 * replaceable, and it does not run, because running compares the content.
 */
function matchesSelection(
  pointer: PluginMaterialization | null,
  selected: PluginInstallationRevision | null,
): boolean {
  return pointer === null || selected === null
    ? pointer === selected
    : pointer.reference === selected.materialization &&
        pointer.dataScope === selected.dataScope;
}

/** Publication is a saga across state and execution materialization. The
 * old selection remains retained; uncertain results never imply reclamation.
 * When the state still selects the old revision, a failed step releases its
 * fence even if a missing or replaced pointer cannot be put back: `reconcile`
 * rebuilds the pointer from state, and a plugin left fenced can be neither used,
 * removed nor installed again. A pointer that cannot be read safely, or that
 * selects something else, is conflicting evidence and keeps the fence. */
export class PluginInstallationService {
  constructor(
    private readonly state: PluginInstallationStateBackend,
    private readonly materializations: PluginMaterializationBackend,
    private readonly dataScopes: PluginDataScopeBackend,
  ) {}
  async inspect(installation: string) {
    return this.state.current(installation);
  }
  async reconcile(
    installation: string,
  ): Promise<PluginInstallationRevision | null> {
    const selected = await this.state.current(installation);
    const prior = await this.materializations.current(installation);
    const next = selected
      ? {
          reference: selected.materialization,
          artifact: selected.artifact,
          dataScope: selected.dataScope,
        }
      : null;
    if (
      (prior?.reference ?? null) !== (next?.reference ?? null) ||
      prior?.dataScope !== next?.dataScope
    ) {
      await this.materializations.select(installation, next, prior);
    }
    if (!same(await this.state.current(installation), selected))
      throw new PluginInstallationConflict('record-changed');
    return selected;
  }
  async install(input: {
    installation: string;
    expected: PluginInstallationRevision | null;
    artifact: PluginArtifactReference;
    data?: 'preserve' | 'retain-and-reset';
    origin: string;
    activationPlan?: PluginActivationPlan;
  }) {
    if (!/^[a-f0-9]{64}$/.test(input.origin))
      throw new Error(
        'Plugin acquisition origin is required; existing code and data are retained.',
      );
    if (input.expected && !input.expected.origin)
      throw new Error(
        'Plugin acquisition origin is unknown; reviewed migration is required. Existing code and data are retained.',
      );
    await this.reconcile(input.installation);
    if (!same(await this.state.current(input.installation), input.expected))
      throw new PluginInstallationConflict('record-changed');
    if (
      input.activationPlan &&
      !same(input.activationPlan.previous, input.expected)
    )
      throw new Error(
        'Plugin activation plan does not match the expected installation',
      );
    const prior = await this.materializations.current(input.installation);
    if (!matchesSelection(prior, input.expected))
      throw new PluginInstallationConflict('files-changed');
    if (
      input.expected &&
      (input.origin !== undefined || input.expected.origin !== undefined) &&
      input.expected.origin !== input.origin
    )
      throw new Error(
        'Plugin acquisition origin changed or is unknown; reviewed migration is required. Existing code and data are retained.',
      );
    const dataScope = await this.dataScopes.prepare(
      input.installation,
      input.expected?.dataScope ?? null,
      input.data ?? 'preserve',
    );
    const prepared = await this.materializations.prepare(
      input.installation,
      input.artifact,
      dataScope,
    );
    if (
      prepared.activationDescriptor &&
      (!input.activationPlan ||
        input.activationPlan.descriptorDigest !== prepared.activationDescriptor)
    )
      throw new Error(
        'Station namespace activation requires its validated installation plan',
      );
    const next = {
      ...prepared,
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.activationPlan ? { activationPlan: input.activationPlan } : {}),
    };
    const fence = input.expected
      ? await this.state.fence(input.expected)
      : null;
    let published = false;
    try {
      // Claim an absent installation through CAS before publishing a pointer;
      // a losing concurrent create must never remove the winner's selection.
      const created = fence
        ? null
        : await this.state.create(input.installation, next);
      await this.materializations.select(input.installation, next, prior);
      const selected = fence ? await fence.replace(next) : created!;
      published = true;
      return {
        selected,
        previous: input.expected,
        retainedPrevious: input.expected !== null,
        data: input.expected
          ? selected.dataScope === input.expected.dataScope
            ? ('preserved' as const)
            : ('reset-with-prior-retained' as const)
          : ('new' as const),
      };
    } catch (error) {
      // A transport/backend can lose the acknowledgement after commit. Never
      // restore the prior pointer over a possibly committed new selection.
      const observed = await this.state
        .current(input.installation)
        .catch(() => undefined);
      if (observed && observed.materialization === next.reference)
        throw new PluginInstallationPending(observed);
      if (observed === undefined) throw new PluginInstallationPending(null);
      if (!same(observed, input.expected)) throw error;
      const projection = await this.materializations.current(
        input.installation,
      );
      if (
        projection &&
        projection.reference !== next.reference &&
        projection.reference !== prior?.reference
      )
        throw new PluginInstallationPending(observed);
      try {
        if (projection?.reference === next.reference)
          await this.materializations.select(
            input.installation,
            prior,
            projection,
          );
        else if (!projection && prior)
          throw new PluginInstallationPending(observed);
      } finally {
        if (!published) await fence?.cancel();
      }
      throw error;
    }
  }
  /** Compensate an owned activation/removal transaction by restoring its prior
   * selection under NEW admission. The caller holds the same configuration
   * mutation. This is NOT user-facing code rollback: compensation of a failed
   * explicit reset also restores that transaction's prior data-scope selection.
   * Neither operation reverses writes made by plugin code. */
  async compensate(input: {
    expected: PluginInstallationRevision | null;
    retained: PluginInstallationRevision;
    activationPlan?: PluginActivationPlan;
  }): Promise<PluginInstallationRevision> {
    const { expected, retained } = input;
    if (!retained.origin || (expected && expected.origin !== retained.origin))
      throw new Error(
        'Retained acquisition origin is unknown or changed; reviewed migration is required',
      );
    if (
      (expected &&
        (expected.scope !== retained.scope ||
          expected.installation !== retained.installation)) ||
      !(await this.state.recorded(retained))
    )
      throw new PluginInstallationConflict('record-changed');
    await this.reconcile(retained.installation);
    if (!same(await this.state.current(retained.installation), expected))
      throw new PluginInstallationConflict('record-changed');
    const prior = await this.materializations.current(retained.installation);
    const materialization = await this.materializations.describe(
      retained.installation,
      retained.materialization,
    );
    if (
      materialization.artifact.digest !== retained.artifact.digest ||
      materialization.dataScope !== retained.dataScope
    )
      throw new PluginInstallationConflict('files-changed');
    const retainedPlan =
      input.activationPlan ?? (await this.state.activationPlan?.(retained));
    const activationPlan = retainedPlan
      ? { ...retainedPlan, previous: expected }
      : undefined;
    if (
      materialization.activationDescriptor &&
      (!activationPlan ||
        activationPlan.descriptorDigest !==
          materialization.activationDescriptor)
    )
      throw new Error(
        'Retained host contributions require a pending activation plan; code and data remain retained',
      );
    const next: PluginMaterialization = {
      reference: retained.materialization,
      artifact: retained.artifact,
      dataScope: retained.dataScope,
      ...(retained.origin ? { origin: retained.origin } : {}),
      ...(activationPlan ? { activationPlan } : {}),
    };
    const fence = expected ? await this.state.fence(expected) : null;
    try {
      const created = fence
        ? null
        : await this.state.create(retained.installation, next);
      // A failed removal usually leaves the retained code selected. Writing the
      // same pointer again would fail for the reason the removal did.
      if (
        prior?.reference !== next.reference ||
        prior.dataScope !== next.dataScope
      )
        await this.materializations.select(retained.installation, next, prior);
      return fence ? await fence.replace(next) : created!;
    } catch (error) {
      const observed = await this.state
        .current(retained.installation)
        .catch(() => undefined);
      if (observed === undefined || !same(observed, expected))
        throw new PluginInstallationPending(observed ?? null);
      const projection = await this.materializations.current(
        retained.installation,
      );
      try {
        if (
          projection?.reference === next.reference &&
          projection.dataScope === next.dataScope &&
          projection.reference !== prior?.reference
        )
          await this.materializations.select(
            retained.installation,
            prior,
            projection,
          );
      } finally {
        await fence?.cancel();
      }
      throw error;
    }
  }
  async withdraw(expected: PluginInstallationRevision) {
    await this.reconcile(expected.installation);
    if (!same(await this.state.current(expected.installation), expected))
      throw new PluginInstallationConflict('record-changed');
    const prior = await this.materializations.current(expected.installation);
    if (prior?.reference !== expected.materialization)
      throw new PluginInstallationConflict('files-changed');
    const fence = await this.state.fence(expected);
    try {
      await this.materializations.select(expected.installation, null, prior);
      await fence.withdraw();
      return {
        withdrawn: true as const,
        retained: expected,
        reclamation: 'not-proven' as const,
      };
    } catch (error) {
      const observed = await this.state
        .current(expected.installation)
        .catch(() => undefined);
      if (observed !== undefined && same(observed, expected)) {
        // Clearing the pointer can fail either side of publication. Only
        // restore an absent pointer, and never reopen a different selection.
        const pointer = await this.materializations.current(
          expected.installation,
        );
        if (!matchesSelection(pointer ?? prior, expected))
          throw new PluginInstallationConflict('files-changed');
        try {
          if (!pointer)
            await this.materializations.select(
              expected.installation,
              prior,
              null,
            );
        } finally {
          await fence.cancel();
        }
      }
      throw error;
    }
  }
}
