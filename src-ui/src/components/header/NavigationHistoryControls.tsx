import { useSyncExternalStore } from 'react';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  stationHistoryStepSize,
  stepStationHistory,
  subscribeStationHistory,
} from '../../contexts/station-history';
import { useShortcutDisplayLookup } from '../../hooks/useKeyboardShortcut';
import {
  STATION_HISTORY_BACK_SHORTCUT,
  STATION_HISTORY_FORWARD_SHORTCUT,
  useStationHistoryShortcuts,
} from '../../hooks/useStationHistoryShortcuts';
import { glyph } from '../icons/Glyph';
import './NavigationHistoryControls.css';

const BackGlyph = glyph('M13 8H3m4-4L3 8l4 4');
const ForwardGlyph = glyph('M3 8h10m-4-4 4 4-4 4');
const readBack = () => stationHistoryStepSize(-1);
const readForward = () => stationHistoryStepSize(1);
const noStep = () => 0;

export default function NavigationHistoryControls() {
  useStationHistoryShortcuts();
  const back = useSyncExternalStore(subscribeStationHistory, readBack, noStep);
  const forward = useSyncExternalStore(
    subscribeStationHistory,
    readForward,
    noStep,
  );
  const getShortcut = useShortcutDisplayLookup();
  const step = (direction: -1 | 1) => {
    if (!navigationStore.traversalAwaitsGuard) stepStationHistory(direction);
  };

  return (
    <fieldset
      aria-label="Station navigation history"
      className="station-history"
    >
      <button
        type="button"
        className="app-toolbar__icon-btn"
        aria-label="Go back in Station"
        title={withShortcutHint(
          'Go back in Station',
          STATION_HISTORY_BACK_SHORTCUT,
          getShortcut,
        )}
        disabled={back === 0}
        onClick={() => step(-1)}
      >
        <BackGlyph />
      </button>
      <button
        type="button"
        className="app-toolbar__icon-btn"
        aria-label="Go forward in Station"
        title={withShortcutHint(
          'Go forward in Station',
          STATION_HISTORY_FORWARD_SHORTCUT,
          getShortcut,
        )}
        disabled={forward === 0}
        onClick={() => step(1)}
      >
        <ForwardGlyph />
      </button>
    </fieldset>
  );
}
