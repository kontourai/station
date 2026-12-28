import {
  ACCOUNT_PREFERENCE_KEYS,
  type AccountPreferencesPatch,
  INTERACTIVE_APPROVAL_ENGINES,
  type InteractiveApprovalEngine,
} from '@kontourai/station-contracts/account-preferences';
import { useEngineConnectionsQuery } from '@kontourai/station-sdk';
import { applyReturnFocus } from '@kontourai/station-shared/return-focus';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { ManagedApprovalCeilingNote } from '../../components/managed/ManagedApprovalCeilingNote';
import { ConfirmModal } from '../../components/modals/ConfirmModal';
import { ErrorState } from '../../components/state';
import {
  AttachedNotice,
  type AttachedNoticeMessage,
} from '../../components/state/AttachedNotice';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { DEFAULT_CHAT_SEND_MODE } from '../../lib/account-preference-values';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import { deviceSettingsStore } from '../../lib/device-settings-store';
import {
  APPROVAL_MODE_OPTIONS,
  approvalModeLabel,
} from '../../utils/approvalMode';
import { approvalModeDescription } from '../../utils/approvalModeDescription';
import { connectionEngineId } from '../../utils/execution';
import { AboutYouSettings } from './AboutYouSettings';
import { SettingsPageRow as PageRow } from './SettingsPageRow';
import { SettingsSection } from './SettingsSection';
import { settingsRow } from './settings-catalog';

type ApprovalRow = 'all' | InteractiveApprovalEngine;

const WAITING = 'Waiting for connection. Changes aren’t saved yet.';
/** For a save made elsewhere, such as Appearance, that failed before this opened. */
const OTHER_FAILURE = 'Your last preference change isn’t saved.';
const SLOW = {
  looking: 'Still saving…',
  'station-away': 'Station isn’t answering. This is saved once it does.',
};

interface RowSave {
  /** Saves on their way; they go one after another. */
  pending: number;
  failed?: { attempt: number; overtaken: boolean; again: () => void };
}

/** What this device still holds and the account has no choice for. */
function previousChoices(
  saved: AccountPreferencesPatch,
): AccountPreferencesPatch {
  const local = deviceSettingsStore.getEnvelope().values;
  const patch: AccountPreferencesPatch = {};
  for (const key of ACCOUNT_PREFERENCE_KEYS)
    if (Object.hasOwn(local, key) && !Object.hasOwn(saved, key))
      Object.assign(patch, { [key]: local[key] });
  for (const key of ['smoothReveal', 'bufferedDelivery'] as const)
    if (local.featureSettings?.[key] !== undefined && saved[key] === undefined)
      patch[key] = local.featureSettings[key];
  return patch;
}

export function AccountPreferencesSection() {
  useDecisionSurface('account-approval-defaults');
  const account = useAccountPreferences();
  const { aboveCeiling } = useManagedApprovalCeiling();
  const recoveryRegion = useRef<HTMLElement>(null);
  const retryTrigger = useRef<HTMLButtonElement | null>(null);
  // How the choices made here stand, by row: that row says so.
  const [rowSaves, setRowSaves] = useState<Record<string, RowSave>>({});
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const trigger = retryTrigger.current;
    retryTrigger.current = null;
    if (!account.retrying || !trigger) return;
    // The notice goes with its button; the row's own control stays.
    const row = trigger.closest('.page-row');
    const frame = requestAnimationFrame(() => {
      const region =
        row?.querySelector<HTMLElement>('select, .page-row__control button') ??
        recoveryRegion.current;
      if (
        !document.hasFocus() ||
        document.visibilityState !== 'visible' ||
        !region?.isConnected ||
        !trigger.isConnected
      )
        return;
      applyReturnFocus([region], trigger);
      if (document.activeElement === region)
        region.scrollIntoView({
          block: 'nearest',
          inline: 'nearest',
          behavior: 'instant',
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [account.retrying]);
  const [confirmEngine, setConfirmEngine] = useState<ApprovalRow | null>(null);
  const approvalRows = {
    all: settingsRow('personal-all-engines-approval'),
    codex: settingsRow('personal-codex-approval'),
    claude: settingsRow('personal-claude-approval'),
    muse: settingsRow('personal-muse-approval'),
    opencode: settingsRow('personal-opencode-approval'),
    acp: settingsRow('personal-acp-approval'),
    antigravity: settingsRow('personal-antigravity-approval'),
  };
  const defaults = account.data?.values.interactiveApprovalModes ?? {};
  const allEnginesDefault = account.data?.values.interactiveApprovalDefault;
  // What the rows explain: the modes as last confirmed, not one on its way.
  const [savedModes, setSavedModes] = useState({
    ...defaults,
    all: allEnginesDefault,
  });
  const { interactiveApprovalModes, interactiveApprovalDefault } =
    account.data?.values ?? {};
  useEffect(() => {
    if (!account.saving)
      setSavedModes({
        ...interactiveApprovalModes,
        all: interactiveApprovalDefault,
      });
  }, [account.saving, interactiveApprovalModes, interactiveApprovalDefault]);
  const { data: engineConnections = [] } = useEngineConnectionsQuery();
  const connectedEngines = new Set(engineConnections.map(connectionEngineId));
  const rows: ApprovalRow[] = [
    'all',
    ...INTERACTIVE_APPROVAL_ENGINES.filter(
      (engine) =>
        engine === 'codex' ||
        engine === 'claude' ||
        connectedEngines.has(engine) ||
        defaults[engine] !== undefined,
    ),
  ];
  const save = (
    row: string,
    patch: AccountPreferencesPatch,
    onlyMissing = false,
  ) => {
    const change = (next: (last: RowSave) => RowSave) =>
      setRowSaves((all) => ({
        ...all,
        [row]: next(all[row] ?? { pending: 0 }),
      }));
    change((last) => ({ ...last, pending: last.pending + 1 }));
    account.save(patch, onlyMissing, (saved, overtaken = false) => {
      if (!mounted.current) return undefined;
      change((last) => ({
        pending: last.pending - 1,
        failed: saved
          ? undefined
          : {
              attempt: (last.failed?.attempt ?? 0) + 1,
              overtaken,
              again: () => save(row, patch, onlyMissing),
            },
      }));
      return 'shown';
    });
  };
  const reload = () => {
    const active = document.activeElement;
    retryTrigger.current = active instanceof HTMLButtonElement ? active : null;
    account.retry();
  };
  const rowOutcomes = Object.values(rowSaves);
  const savingHere = rowOutcomes.some(({ pending }) => pending > 0);
  const failedHere = rowOutcomes.some(({ failed }) => failed);
  const waiting = account.saving && account.waitingForConnection;
  // What a save on its way says, once it takes longer than a moment.
  const underway = waiting
    ? WAITING
    : account.saving && account.slow
      ? SLOW[account.slow]
      : undefined;
  const rowNotice = (row: string): AttachedNoticeMessage | null => {
    const { pending = 0, failed } = rowSaves[row] ?? {};
    if (pending > 0) return underway ? { tone: 'info', text: underway } : null;
    if (!failed) return null;
    return failed.overtaken
      ? {
          tone: 'warning',
          text: 'Changed on another device, so your choice wasn’t saved.',
          attempt: failed.attempt,
        }
      : {
          tone: 'warning',
          text: 'This choice isn’t saved.',
          action: {
            label: 'Try again',
            onClick: () => {
              // The notice goes with its button; the row's control stays.
              document.activeElement
                ?.closest('.page-row')
                ?.querySelector<HTMLElement>(
                  'select, .page-row__control button',
                )
                ?.focus();
              failed.again();
            },
          },
          attempt: failed.attempt,
        };
  };
  const saveMode = (row: ApprovalRow, mode: string) => {
    if (
      mode !== 'connection-default' &&
      mode !== 'ask' &&
      mode !== 'auto' &&
      mode !== 'never'
    )
      return;
    if (aboveCeiling(mode)) return;
    const value = mode === 'connection-default' ? null : mode;
    save(
      row,
      row === 'all'
        ? { interactiveApprovalDefault: value }
        : { interactiveApprovalModes: { [row]: value } },
    );
  };
  // Saved on this device before its choices followed the account. Never taken
  // over unasked: approval modes are among them, and those are permissions.
  const previous =
    account.status === 'account' && account.data
      ? previousChoices(account.data.values)
      : {};
  // While it is on its way the row stays, to say how it ended.
  const offersImport =
    Object.keys(previous).length > 0 || !!rowSaves.import?.pending;
  return (
    <SettingsSection
      icon="◉"
      title="Your account preferences"
      id="section-account-preferences"
    >
      <PageRow
        {...settingsRow('account-status')}
        status={
          account.status === 'account'
            ? 'Signed in'
            : account.status === 'device'
              ? 'On this device'
              : account.status === 'loading'
                ? 'Loading'
                : 'Unavailable'
        }
      />
      <div className="settings__account-help">
        <details>
          <summary>About these preferences</summary>
          <p>
            Appearance, chat display, diff preferences, model favorites, and
            new-chat defaults follow your account on this Station. Other devices
            refresh when you return or reconnect.
          </p>
          <p>
            Microphone, speakers, push permission, haptics, keyboard, layout,
            and access grants stay on each device. Other Stations keep separate
            preferences.
          </p>
          <p>
            Approval order: Chat choice → Agent → Project → engine override →
            all-engines default → Station → engine.
          </p>
        </details>
      </div>
      {offersImport && (
        <PageRow
          {...settingsRow('account-preference-sync')}
          description="Fills account choices you haven’t saved yet."
          notice={rowNotice('import')}
          control={
            <Button
              disabled={account.saving}
              onClick={() => save('import', previous, true)}
            >
              Import previous preferences
            </Button>
          }
        />
      )}
      <PageRow
        {...settingsRow('chat-default-send-mode')}
        description="Choose how messages are sent during a running turn."
        notice={rowNotice('send-mode')}
        control={
          <select
            className="editor-select"
            aria-label="Default send mode"
            disabled={account.status !== 'account'}
            value={
              account.data?.values.chatDefaultSendMode ?? DEFAULT_CHAT_SEND_MODE
            }
            onChange={(event) =>
              save('send-mode', {
                chatDefaultSendMode:
                  event.target.value === 'steer'
                    ? 'steer'
                    : DEFAULT_CHAT_SEND_MODE,
              })
            }
          >
            <option value="queue">Queue</option>
            <option value="steer">Steer</option>
          </select>
        }
      />
      {rows.map((row) => {
        const selected = row === 'all' ? allEnginesDefault : defaults[row];
        const saved = savedModes[row];
        const fallback =
          row !== 'all' && allEnginesDefault
            ? `All engines (${approvalModeLabel(allEnginesDefault)})`
            : 'Station or engine default';
        return (
          <PageRow
            key={row}
            {...approvalRows[row]}
            // About the saved mode, so a refused choice moves nothing. What
            // holds without one is said once, on the first row.
            description={
              saved
                ? approvalModeDescription(
                    saved,
                    row === 'all' ? undefined : row,
                  )
                : row === 'all'
                  ? 'No approval mode set. Your agent, project or engine decides.'
                  : undefined
            }
            notice={rowNotice(row)}
            control={
              <select
                className="editor-select"
                aria-label={`${approvalRows[row].title} approval mode`}
                disabled={account.status !== 'account'}
                value={selected ?? 'connection-default'}
                onChange={(event) =>
                  event.target.value === 'never' && selected !== 'never'
                    ? setConfirmEngine(row)
                    : saveMode(row, event.target.value)
                }
              >
                {APPROVAL_MODE_OPTIONS.map((option) => {
                  // #4518: a personal default above this Station's managed
                  // ceiling is not offered; one already saved stays shown, and
                  // the server lowers it where it applies.
                  const managed =
                    aboveCeiling(option.value) && option.value !== selected;
                  return (
                    <option
                      key={option.value}
                      value={option.value}
                      disabled={managed}
                    >
                      {option.value === 'connection-default'
                        ? fallback
                        : managed
                          ? `${option.label} (Managed)`
                          : option.label}
                    </option>
                  );
                })}
              </select>
            }
          />
        );
      })}
      <ManagedApprovalCeilingNote className="editor-hint" />
      <AboutYouSettings />
      <ConfirmModal
        isOpen={confirmEngine !== null}
        title="Save full access default?"
        message={`${confirmEngine ? approvalRows[confirmEngine].title : 'New chats'} will request Full access. The agent can act without approval prompts, subject to this device’s access and Station policy.`}
        confirmLabel="Save full access default"
        cancelLabel="Cancel"
        variant="danger"
        onCancel={() => setConfirmEngine(null)}
        onConfirm={() => {
          if (confirmEngine) saveMode(confirmEngine, 'never');
          setConfirmEngine(null);
        }}
      />
      <section
        ref={recoveryRegion}
        aria-label="Account preference recovery"
        tabIndex={-1}
      >
        <span className="sr-only" role="status">
          {account.saving && !underway ? 'Saving account preferences…' : ''}
        </span>
        {account.status === 'error' ? (
          <ErrorState
            variant="compact"
            title="Couldn’t load your account preferences."
            action={
              <Button
                onClick={reload}
                pending={account.retrying}
                pendingLabel="Loading preferences…"
              >
                Retry loading preferences
              </Button>
            }
          />
        ) : (
          <AttachedNotice
            notice={
              underway && !savingHere
                ? { tone: 'info', text: underway }
                : account.error && !failedHere
                  ? {
                      tone: 'warning',
                      text: account.conflict
                        ? 'Changed on another device, so your last change wasn’t saved.'
                        : OTHER_FAILURE,
                    }
                  : null
            }
          >
            <p role="status">
              {account.status === 'account'
                ? 'Your devices share these preferences on this Station.'
                : account.status === 'loading'
                  ? 'Loading preferences…'
                  : 'Saved on this device. Sign in to sync.'}
            </p>
          </AttachedNotice>
        )}
      </section>
    </SettingsSection>
  );
}
