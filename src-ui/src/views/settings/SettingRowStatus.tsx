/**
 * Epic #2144 slice 3 — everything a settings row says ABOUT its value, in one
 * place: which scope owns it, the existing provenance chip, a way to see the
 * layers it resolved through, and a way to give a project override back
 * (docs/design/settings-architecture.md §5).
 *
 * Composed in that order into `PageRow`'s `status` slot, so the four generic
 * registry rows in `registry-row.tsx` gain all of it by passing one element
 * instead of four.
 *
 * `ProvenanceBadge` is rendered UNCHANGED and keeps its own rules — notably
 * that `source: 'file'` draws nothing (archive#1557). The scope badge beside
 * it answers a different question: provenance says what KIND of origin a
 * value has, and scope says which document may change it. A row whose value
 * is an ordinary stored Station value has no provenance chip and still has a
 * scope.
 */

import './SettingRowStatus.css';
import type {
  SettingDefinition,
  SettingProvenanceEntry,
} from '@kontourai/station-contracts/settings-registry';
import { type ReactNode, useRef, useState } from 'react';
import { Dialog } from '../../components/Dialog';
import { InfoGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ProvenanceBadge } from '../../components/ProvenanceBadge';
import { StatusChip } from '../../components/StatusChip';
import { SkeletonBlock } from '../../components/state';
import type { PendingOverrideChange } from './SettingInheritanceLayers';
import type { SettingsCatalogEntry } from './settings-catalog';

/**
 * Module-level so its identity is stable across renders — `LazyBoundary`
 * memoizes on the `load` function, and an inline arrow would re-create the
 * lazy component (and re-run the import) on every keystroke in the page.
 *
 * A real `import()`, not a re-export: this body is the reason the dialog is
 * code-split at all, and a static import would put the layer list in the
 * entry bundle for every row that never opens it.
 */
const loadInheritanceLayers = () =>
  import('./SettingInheritanceLayers').then((module) => ({
    default: module.SettingInheritanceLayers,
  }));

type CatalogScope = NonNullable<SettingsCatalogEntry['scope']>;

/**
 * #4517: whether the machine's managed policy fixes this value. The server
 * decides (`source: 'managed'`, `locked: true`) and refuses a write to it;
 * the row only reflects that, by disabling its control.
 */
export function isManagedLock(
  provenance: SettingProvenanceEntry | undefined,
): boolean {
  return provenance?.source === 'managed' && provenance.locked === true;
}

/**
 * #4517: a bespoke editor's control area, disabled while the managed policy
 * locks its setting. A disabled fieldset disables every native control
 * inside it, whatever the editor's internal layout.
 */
export function ManagedFieldset({
  provenance,
  children,
}: {
  provenance: SettingProvenanceEntry | undefined;
  children: ReactNode;
}) {
  return (
    <fieldset
      className="setting-managed-fieldset"
      disabled={isManagedLock(provenance)}
    >
      {children}
    </fieldset>
  );
}

/**
 * The managed-policy chip: "Managed by <organization>" for a locked value,
 * "<organization> default" for a managed default nothing closer overrode,
 * and a help link when the policy names one and the value is locked.
 */
export function ManagedSettingBadge({
  provenance,
}: {
  provenance: SettingProvenanceEntry | undefined;
}) {
  if (provenance?.source !== 'managed' || !provenance.organization) return null;
  const locked = provenance.locked === true;
  return (
    <>
      <StatusChip
        tone={locked ? 'active' : 'neutral'}
        className="setting-row-status__managed"
      >
        {locked
          ? `Managed by ${provenance.organization}`
          : `${provenance.organization} default`}
      </StatusChip>
      {locked && provenance.supportUrl && (
        <a
          className="button button--link setting-row-status__support"
          href={provenance.supportUrl}
          target="_blank"
          rel="noreferrer"
        >
          Get help
        </a>
      )}
    </>
  );
}

/**
 * The scope badge's text, or `undefined` for a row that has no single owner
 * to name.
 *
 * A project override wins over the catalog's answer because it is a fact
 * about THIS value (the server computed it) while the catalog scope is a fact
 * about the SETTING. `mixed`, `temporary` and `informational` deliberately
 * produce nothing: a row that is partly device and partly Station, one whose
 * value does not outlive the session, and one that is a report rather than a
 * setting would each be lied about by any of the three labels.
 */
function scopeBadgeLabel(
  catalogScope: CatalogScope | undefined,
  provenance: SettingProvenanceEntry | undefined,
  containerScope?: 'station' | 'device',
): string | undefined {
  if (catalogScope === 'account') return 'Your account';
  if (provenance?.source === 'file' && provenance.scope === 'project')
    return 'Project';
  // #2144 slice 7: a label that only restates the enclosing group's caption
  // is withheld. Every Station row inside "Saved to this Station" used to
  // carry a STATION chip — a label printed regardless of state, the epic's
  // own named defect in visual form; none of the three products compared
  // marks the common case per row. So the chip is a DIFFERENCE from the
  // caption, and a caller that names no container gets the old behaviour.
  const own =
    catalogScope === 'station' || catalogScope === 'defaults'
      ? 'station'
      : catalogScope === 'device'
        ? 'device'
        : undefined;
  if (own === undefined || own === containerScope) return undefined;
  return own === 'station' ? 'Station' : 'This device';
}

export interface SettingRowStatusProps {
  definition: SettingDefinition;
  provenance?: SettingProvenanceEntry;
  /** The owning catalog entry's scope; absent for a row with no catalog entry. */
  catalogScope?: CatalogScope;
  /** The rule the enclosing scope group's caption states; see `scopeBadgeLabel`. */
  containerScope?: 'station' | 'device';
  /** The selected project's display name, for the layer list. */
  projectName?: string;
  /** The project's override value for this key, when it has one. */
  projectValue?: unknown;
  /** This Station's stored value for this key. */
  stationValue?: unknown;
  /**
   * An unsaved project-override change for this key. Passed to the layer list
   * so it stops claiming a resolution the draft has already moved past.
   */
  pending?: PendingOverrideChange;
  /**
   * Drops the project's override for this key. Supplied only by a caller
   * that owns a project override draft; its absence is why a Station-only
   * page shows no reset affordance rather than one that does nothing.
   */
  onResetToInherited?: () => void;
  /** False for a row whose own text already says all there is to know. */
  showSource?: boolean;
}

export function SettingRowStatus({
  definition,
  provenance,
  catalogScope,
  containerScope,
  projectName,
  projectValue,
  stationValue,
  pending,
  onResetToInherited,
  showSource = true,
}: SettingRowStatusProps) {
  const scopeLabel = scopeBadgeLabel(catalogScope, provenance, containerScope);
  const [showInheritance, setShowInheritance] = useState(false);
  const inheritanceTrigger = useRef<HTMLButtonElement>(null);
  const overriddenByProject =
    provenance?.source === 'file' && provenance.scope === 'project';
  // `required` has no inherited value to fall back TO — dropping the override
  // would leave the chain with nothing, so the affordance is withheld rather
  // than offered and then refused.
  const canReset =
    overriddenByProject && !definition.required && onResetToInherited;

  return (
    <span className="setting-row-status">
      {/* No reserved footprint for the chip. Reserving one was tried and cost
          every row a description line (the slot squeezed the text column on
          rows that will never grow a chip); a chip shifting ONE row's control
          by its own width, on the rare row that has an override, is the
          cheaper of the two. */}
      {scopeLabel && (
        <StatusChip tone="neutral" className="setting-row-status__scope">
          {scopeLabel}
        </StatusChip>
      )}
      <ManagedSettingBadge provenance={provenance} />
      <ProvenanceBadge provenance={provenance} />
      {showSource && (
        <button
          type="button"
          className="setting-row-status__inheritance-trigger"
          ref={inheritanceTrigger}
          aria-label={`Where ${definition.label} comes from`}
          onClick={() => setShowInheritance(true)}
        >
          <InfoGlyph />
        </button>
      )}
      {showInheritance && (
        <Dialog
          title={`Where ${definition.label} comes from`}
          closeLabel="Close setting sources"
          onClose={() => setShowInheritance(false)}
          size="sm"
          historyMode="none"
          returnFocusTarget={inheritanceTrigger.current}
        >
          <LazyBoundary
            load={loadInheritanceLayers}
            componentProps={{
              definition,
              provenance,
              projectName,
              projectValue,
              stationValue,
              pending,
            }}
            // The shared loading vocabulary, not a new sentence: SHELL-13's
            // ratchet counts a bespoke "Loading…" string as a regression, and
            // `SkeletonBlock`'s `label` is where the wait gets named.
            pending={
              <SkeletonBlock
                count={2}
                label="Loading where this value comes from"
              />
            }
            unavailable={(action) => (
              <p className="setting-row-status__pending">
                Couldn't load this explanation.{' '}
                <button
                  type="button"
                  className="button button--link"
                  onClick={action.onClick}
                >
                  {action.label}
                </button>
              </p>
            )}
          />
        </Dialog>
      )}
      {canReset && (
        <button
          type="button"
          className="button button--link setting-row-status__reset"
          onClick={onResetToInherited}
        >
          Reset to inherited
        </button>
      )}
    </span>
  );
}
