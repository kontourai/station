/**
 * archive#settings-revamp: custom composite editor for
 * `approvalGuardian` (docs/design/settings-architecture.md's "Config with
 * no UI" list — this field had no Settings UI before this editor).
 * Toggle + review/enforce select + model text + instructions textarea, on
 * the existing AgentDefaultsSection bespoke-editor pattern (plain
 * label/control markup, not the generic per-kind row renderer — composite
 * kinds never get a generic editor, see `registry-row.tsx`).
 *
 * Lazy-loaded via `React.lazy` (low-traffic — see `composite-editors.tsx`).
 */

import type { ApprovalGuardianConfig } from '@kontourai/station-contracts/config';
import { Select } from '@kontourai/ui/react';
import { InfoTip } from '../../components/InfoTip';
import { ProvenanceBadge } from '../../components/ProvenanceBadge';
import { Toggle } from '../../components/Toggle';
import { useUiMessages } from '../../i18n/UiMessages';
import type { RegistryRowComponentProps } from './registry-row-types';
import { SettingDescription } from './SettingDescription';
import { SettingsPageRow as PageRow } from './SettingsPageRow';

export function ApprovalGuardianEditor({
  definition,
  value,
  readOnly,
  provenance,
  onChange,
}: RegistryRowComponentProps) {
  const text = useUiMessages();
  const guardian = (value as ApprovalGuardianConfig | undefined) ?? {};
  const update = (patch: Partial<ApprovalGuardianConfig>) =>
    onChange({ ...guardian, ...patch });

  return (
    <>
      <PageRow
        label={
          <>
            {text(definition.label)}
            <InfoTip label={text(definition.label)}>
              Judges each call against what you typed, never tool output. Review
              asks you when it objects; Enforce blocks the call and asks you
              after three blocks in a row.
            </InfoTip>
          </>
        }
        description={<SettingDescription definition={definition} />}
        status={<ProvenanceBadge provenance={provenance} />}
        control={
          <Toggle
            checked={!!guardian.enabled}
            disabled={readOnly}
            onChange={(checked) => update({ enabled: checked })}
            label={text(definition.label)}
          />
        }
      />
      {guardian.enabled && (
        <>
          <PageRow
            label="Guardian mode"
            description="Calls the guardian clears run without asking. Review sends its denials to you; Enforce blocks them."
            control={
              <Select
                className="editor-select"
                aria-label="Guardian mode"
                disabled={readOnly}
                value={guardian.mode ?? 'review'}
                onChange={(event) =>
                  update({ mode: event.target.value as 'review' | 'enforce' })
                }
              >
                <option value="review">Review</option>
                <option value="enforce">Enforce</option>
              </Select>
            }
          />
          <PageRow
            label="Guardian model"
            description="Model that performs the screening. Leave empty to use the Structure model."
            control={
              <input
                type="text"
                className="editor-input"
                aria-label="Guardian model"
                disabled={readOnly}
                value={guardian.model ?? ''}
                placeholder="e.g. anthropic.claude-3-5-sonnet"
                onChange={(event) =>
                  update({ model: event.target.value || undefined })
                }
              />
            }
          />
          <PageRow
            label="Guardian instructions"
            description="House rules added to the guardian's built-in rules: what is never allowed, what needs your exact request, and ordinary work."
          >
            {/* The field holds a prompt (archive#1831): sized like one, with a
                placeholder that ADDS a concrete house rule rather than
                restating DEFAULT_GUARDIAN_PROMPT's own decision rules. */}
            <textarea
              aria-label="Guardian instructions"
              disabled={readOnly}
              className="editor-textarea settings__guardian-instructions"
              rows={6}
              placeholder={
                'e.g. Deny anything that writes outside the project workspace. Always defer git pushes and package publishes to a human.'
              }
              value={guardian.instructions ?? ''}
              onChange={(event) =>
                update({ instructions: event.target.value || undefined })
              }
            />
          </PageRow>
        </>
      )}
    </>
  );
}
