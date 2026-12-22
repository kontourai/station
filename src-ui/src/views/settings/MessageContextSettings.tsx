import { useMessageContextContext } from '../../contexts/MessageContextContext';
import { SettingsToggle } from './feature-toggle';
import { settingsRow } from './settings-catalog';

/** What Station adds to a message from this device, until a reload. */
export function MessageContextSettings() {
  const { providers, toggleProvider } = useMessageContextContext();
  const row = settingsRow('message-context');
  return (
    <div className="context-provider-section" {...row} tabIndex={-1}>
      {providers.length > 0 && (
        <>
          <div className="context-provider-section__label">{row.title}</div>
          {providers.map((provider) => (
            <SettingsToggle
              key={provider.id}
              className="settings__feature-toggle"
              checked={provider.enabled}
              onChange={() => toggleProvider(provider.id)}
              label={provider.name}
            >
              <div>
                <div className="settings__toggle-name">{provider.name}</div>
                {provider.description && (
                  <div className="settings__toggle-detail">
                    {provider.description}
                  </div>
                )}
              </div>
            </SettingsToggle>
          ))}
          <span className="form-help settings__form-help-block">
            Message context choices apply until you reload Station.
          </span>
        </>
      )}
    </div>
  );
}
