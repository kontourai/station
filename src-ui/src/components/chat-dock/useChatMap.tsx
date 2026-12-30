import { useId, useState } from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { SegmentedChoice } from '../SegmentedChoice';
import type { ChatMapSource } from './chatMapModel';
import './ChatViewChoice.css';

/** Drilling into a chat reveals the reader without changing the saved view. */
export function useChatMap(source?: ChatMapSource) {
  const name = useId();
  const { chatMap } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const [reading, setReading] = useState(false);
  const showing = Boolean(source && chatMap && !reading);
  return {
    showing,
    reveal: () => setReading(true),
    choice: source && (
      <div className="chat-view-choice">
        <SegmentedChoice
          name={name}
          label="Chats view"
          options={[
            { value: 'list', label: 'List' },
            { value: 'map', label: 'Map' },
          ]}
          value={showing ? 'map' : 'list'}
          onChange={(value) => {
            setReading(false);
            setDeviceSetting('chatMap', value === 'map');
          }}
        />
      </div>
    ),
  };
}
