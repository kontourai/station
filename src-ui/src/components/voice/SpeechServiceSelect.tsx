import type { STTProvider, TTSProvider } from '@kontourai/station-sdk';
import { Select } from '@kontourai/ui/react';
import {
  SPEECH_OFF,
  savedProviderId,
} from '../../providers/voice/speechChoice';
import {
  SPEECH_PLACES,
  type SpeechPlace,
  savedServiceName,
  speechRecipient,
} from './speechRecipient';

/** Services grouped by where processing happens, with an explicit Off. */
export function SpeechServiceSelect({
  id,
  label,
  services,
  selected,
  choice,
  station,
  onSelect,
  describedBy,
  testId,
}: {
  id: string;
  label: string;
  services: readonly (STTProvider | TTSProvider)[];
  /** The service in effect, or none while the saved choice cannot be used. */
  selected: string | undefined;
  choice: string;
  station: string;
  onSelect: (id: string) => void;
  describedBy?: string;
  testId?: string;
}) {
  const off = choice === SPEECH_OFF;
  const value = off ? SPEECH_OFF : (selected ?? '');
  const groups = new Map<
    SpeechPlace,
    { id: string; text: string; off: boolean }[]
  >();
  for (const service of services) {
    const { place, name } = speechRecipient(service, station);
    const group = groups.get(place) ?? [];
    group.push({
      id: service.id,
      text: service.isSupported ? name : `${name} (not available)`,
      off: !service.isSupported,
    });
    groups.set(place, group);
  }
  return (
    <>
      <label className="voice-provider-section__label" htmlFor={id}>
        {label}
      </label>
      <Select
        id={id}
        data-testid={testId}
        aria-describedby={describedBy}
        value={value}
        onChange={(event) => onSelect(event.currentTarget.value)}
      >
        {value === '' && (
          <option value="" disabled>
            {choice
              ? `${savedServiceName(savedProviderId(choice))}, unavailable`
              : 'Choose a service'}
          </option>
        )}
        <option value={SPEECH_OFF}>Off</option>
        {(Object.keys(SPEECH_PLACES) as SpeechPlace[]).map((place) => {
          const options = groups.get(place);
          return (
            options && (
              <optgroup key={place} label={SPEECH_PLACES[place]}>
                {options.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    disabled={option.off}
                  >
                    {option.text}
                  </option>
                ))}
              </optgroup>
            )
          );
        })}
      </Select>
    </>
  );
}
