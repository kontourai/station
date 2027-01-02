import { useContext, useId } from 'react';
import { AttachmentGlyph, ClockGlyph } from '../../components/icons/Glyph';
import { PageRow } from '../../components/PageRow';
import { Toggle } from '../../components/Toggle';
import { useMessageContextContext } from '../../contexts/MessageContextContext';
import { SettingsRowMatches } from './SettingsSection';
import { settingsRow } from './settings-catalog';

/** What Station adds to a message from this device, until a reload. */
export function MessageContextSettings() {
  const { providers, toggleProvider } = useMessageContextContext();
  const matches = useContext(SettingsRowMatches);
  const prefix = useId();
  const row = settingsRow('message-context');
  if (matches && !matches.some(({ id }) => id === row.id)) return null;
  if (!providers.length) return <div {...row} hidden />;
  return (
    <>
      <h3 className="settings__group-title" {...row} tabIndex={-1}>
        {row.title}
      </h3>
      {providers.map((provider) => {
        const id = `${prefix}-switch-${provider.id}`;
        const detail = `${prefix}-description-${provider.id}`;
        return (
          <PageRow
            key={provider.id}
            label={<label htmlFor={id}>{provider.name}</label>}
            tag={
              provider.id === 'timezone' ? (
                <ClockGlyph />
              ) : provider.id === 'coding-files' ? (
                <AttachmentGlyph />
              ) : null
            }
            description={
              provider.description && (
                <label htmlFor={id} id={detail}>
                  {provider.description}
                </label>
              )
            }
            control={
              <Toggle
                id={id}
                label={provider.name}
                describedBy={provider.description ? detail : undefined}
                checked={provider.enabled}
                onChange={() => toggleProvider(provider.id)}
              />
            }
          />
        );
      })}
      <span className="settings__field-hint">
        Message context choices apply until you reload Station.
      </span>
    </>
  );
}
