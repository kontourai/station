import type { STTProvider, TTSProvider } from '@kontourai/station-sdk';
import {
  SPEECH_OFF,
  savedProviderId,
} from '../../providers/voice/speechChoice';
import { ChoiceMenu } from '../ChoiceMenu';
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
  const rows = services.map((service) => ({
    service,
    ...speechRecipient(service, station),
  }));
  return (
    <>
      <label className="voice-provider-section__label" htmlFor={id}>
        {label}
      </label>
      <ChoiceMenu
        fieldId={id}
        label={label}
        testId={testId}
        describedBy={describedBy}
        value={value}
        placeholder={
          choice
            ? `${savedServiceName(savedProviderId(choice))}, unavailable`
            : 'Choose a service'
        }
        options={[
          { id: SPEECH_OFF as string, label: 'Off' },
          ...(Object.keys(SPEECH_PLACES) as SpeechPlace[]).flatMap((place) =>
            rows
              .filter((row) => row.place === place)
              .map(({ service, name }) => ({
                id: service.id,
                label: name,
                group: SPEECH_PLACES[place],
                unavailable: service.isSupported ? undefined : 'Not available',
              })),
          ),
        ]}
        onChange={onSelect}
      />
    </>
  );
}
