import type { ExternalSessionHistoryProvider } from '@kontourai/station-contracts/orchestration';
import {
  useExternalSessionHistorySettingsQuery,
  useUpdateExternalSessionHistorySettings,
} from '@kontourai/station-sdk/external-session-history-settings-query';
import { Button } from '../../components/Button';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { describeStationFailure } from '../../utils/stationFailure';
import { CopyValue, SettingDetails } from './SettingDetails';
import { settingsRow } from './settings-catalog';

const PROVIDER_NAMES: Record<ExternalSessionHistoryProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  grok: 'Grok',
  acp: 'Custom engines',
};

// Listed from this table, not the contracts constant: importing a value from
// the orchestration contracts keeps it in the startup bundle Home loads.
const PROVIDERS = Object.keys(
  PROVIDER_NAMES,
) as ExternalSessionHistoryProvider[];

/** What Station has to be started with before an engine's sessions are read. */
const STARTUP_OPT_IN: Partial<Record<ExternalSessionHistoryProvider, string>> =
  { acp: 'STATION_EXTERNAL_ACP_SESSIONS=1' };

/**
 * Third-party history: one switch for the feature, then one per engine.
 * Station reads an engine's local history only while both are on. Shown to
 * the owner of a host that serves the setting (its catalog entry graduated).
 */
export function ExternalSessionHistorySettings() {
  const scope = useHostRequestAuthorityScope();
  const settings = useExternalSessionHistorySettingsQuery(scope);
  const update = useUpdateExternalSessionHistorySettings(scope);
  const data = settings.data;

  return (
    <section
      className="settings__subsection"
      {...settingsRow('external-session-history')}
      tabIndex={-1}
      aria-labelledby="external-session-history-title"
    >
      <h3 id="external-session-history-title" className="settings__field-label">
        Third-party history
      </h3>
      {settings.isLoading ? (
        <SkeletonBlock count={2} label="Reading third-party history settings" />
      ) : settings.error || !data ? (
        <ErrorState
          variant="compact"
          title="Couldn’t read third-party history settings"
          description={
            settings.error
              ? describeStationFailure(settings.error).body
              : undefined
          }
          action={<Button onClick={() => settings.refetch()}>Retry</Button>}
        />
      ) : (
        <>
          <div className="settings__toggle-row">
            <Toggle
              size="sm"
              checked={data.enabled}
              disabled={update.isPending}
              onChange={() => update.mutate({ enabled: !data.enabled })}
              describedBy="external-session-history-desc"
              label="Browse other tools’ history"
            />
            <div>
              <div className="settings__toggle-label">
                Browse other tools’ history
              </div>
              <div
                className="settings__toggle-desc"
                id="external-session-history-desc"
              >
                Find older conversations from other coding tools in History and
                import the ones you choose.
              </div>
            </div>
          </div>
          <p className="settings__field-hint">
            Station reads an engine’s local history only when you turn that
            engine on.
          </p>
          <ul
            className="content-stack settings__engine-list"
            aria-label="Engines"
          >
            {PROVIDERS.map((provider) => {
              const name = PROVIDER_NAMES[provider];
              const optIn = data.acpListing
                ? undefined
                : STARTUP_OPT_IN[provider];
              return (
                <li key={provider}>
                  <div className="settings__toggle-row">
                    <Toggle
                      size="sm"
                      checked={!optIn && data.providers[provider]}
                      disabled={
                        update.isPending || !data.enabled || Boolean(optIn)
                      }
                      onChange={() =>
                        update.mutate({
                          providers: { [provider]: !data.providers[provider] },
                        })
                      }
                      describedBy={
                        optIn
                          ? `external-session-history-${provider}-desc`
                          : undefined
                      }
                      label={name}
                    />
                    <div>
                      <div className="settings__toggle-label">{name}</div>
                      {optIn && (
                        <div className="settings__toggle-desc">
                          <span
                            id={`external-session-history-${provider}-desc`}
                          >
                            Off: Station was started without it.
                          </span>
                          <SettingDetails>
                            <p>
                              Start Station with this environment variable to
                              find their conversations:
                            </p>
                            <CopyValue label="variable" value={optIn} />
                          </SettingDetails>
                        </div>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {update.error && (
            <ErrorState
              variant="compact"
              title="Couldn’t save the change"
              description={describeStationFailure(update.error).body}
            />
          )}
        </>
      )}
    </section>
  );
}
