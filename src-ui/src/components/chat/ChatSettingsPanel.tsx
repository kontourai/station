import {
  useDismissSessionSummaryMutation,
  useShowSessionSummaryMutation,
} from '@kontourai/station-sdk';
import { useId } from 'react';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../../contexts/DeviceSettingsContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import {
  CHAT_RETURN_HINT,
  CHAT_RETURN_OPTIONS,
} from '../../lib/composerReturnKey';
import {
  ANSWER_DELIVERY_OPTIONS,
  type AnswerDeliveryMode,
  answerDeliveryModeOf,
  settingsForAnswerDelivery,
} from '../../utils/answerDelivery';
import { settingsDeepLinkUrl } from '../../views/settings/settings-deep-link';
import { ActionRow } from '../ActionRow';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { Toggle } from '../Toggle';
import type { ReplayCaptureSource } from './ReplayCaptureControls';
import { SessionGoalControl } from './SessionGoalControl';

// Keep the recorder and replay controller out of the ordinary settings load.
const loadReplayControls = () =>
  import('./ReplayCaptureControls').then(({ ReplayCaptureControls }) => ({
    default: ReplayCaptureControls,
  }));

interface ChatSettingsPanelProps {
  sessionId?: string;
  isOpen: boolean;
  onClose: () => void;
  chatFontSize: number;
  setChatFontSize: (fn: (prev: number) => number) => void;
  defaultFontSize: number;
  showReasoning: boolean;
  setShowReasoning: (show: boolean) => void;
  showToolDetails: boolean;
  setShowToolDetails: (show: boolean) => void;
  autoHideEnabled: boolean;
  setAutoHideEnabled: (v: boolean) => void;
  /**
   * archive#3310: "Summarize chat" demoted out of the transcript
   * the un-generated state no longer costs a permanent band above every
   * chat, so this gear panel is its entry point (reachable from the desktop
   * header's gear and the mobile overflow's "Chat settings"). Absent when no
   * conversation is active. This is a per-session ACTION, not a device
   * setting — its section says so beside the device-scope caption above.
   */
  sessionSummary?: {
    isGenerating: boolean;
    onGenerate: () => void;
    agentSlug: string;
    conversationId: string;
  };
  /** Developer-tools entry: step the current conversation's events in-dock. */
  onReplayConversation?: () => void;
  replayCaptureSource?: ReplayCaptureSource;
}

export function ChatSettingsPanel({
  sessionId,
  isOpen,
  onClose,
  chatFontSize,
  setChatFontSize,
  defaultFontSize,
  showReasoning,
  setShowReasoning,
  showToolDetails,
  setShowToolDetails,
  autoHideEnabled,
  setAutoHideEnabled,
  sessionSummary,
  onReplayConversation,
  replayCaptureSource,
}: ChatSettingsPanelProps) {
  const returnBehaviorId = useId();
  const reasoningId = useId();
  const toolsId = useId();
  const autoHideId = useId();
  const autoFloatId = useId();
  const autoFloatHintId = useId();
  const answerDeliveryId = useId();
  const { featureSettings, developerToolsEnabled, chatReturnBehavior } =
    useDeviceSettings();
  const { navigate } = useNavigationActions();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const dismissSummary = useDismissSessionSummaryMutation();
  const showSummary = useShowSessionSummaryMutation();
  if (!isOpen) return null;

  return (
    <Dialog
      title="Chat settings"
      onClose={onClose}
      overlayClassName="modal-overlay chat-settings-overlay"
      panelClassName="chat-settings-panel"
      subtitle="Synced to your account when signed in. Some options apply to this device only."
      footer={<Button onClick={onClose}>Done</Button>}
    >
      {sessionId && <SessionGoalControl sessionId={sessionId} />}

      <div className="chat-settings__section">
        <label className="chat-settings__label" htmlFor={returnBehaviorId}>
          Return in chat
        </label>
        <select
          id={returnBehaviorId}
          className="editor-select"
          value={chatReturnBehavior}
          onChange={(event) =>
            setDeviceSetting(
              'chatReturnBehavior',
              event.target.value as 'auto' | 'send' | 'newline',
            )
          }
        >
          {CHAT_RETURN_OPTIONS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <p className="chat-settings__hint">{CHAT_RETURN_HINT}</p>
      </div>

      <fieldset className="chat-settings__section">
        <legend className="chat-settings__label">Font size</legend>
        <div className="chat-settings__control">
          <button
            type="button"
            className="chat-settings__btn"
            aria-label="Decrease font size"
            onClick={() => setChatFontSize((prev) => Math.max(10, prev - 1))}
            disabled={chatFontSize <= 10}
          >
            A−
          </button>
          <button
            type="button"
            className={`chat-settings__btn${chatFontSize === defaultFontSize ? ' chat-settings__btn--muted' : ''}`}
            aria-label="Reset font size"
            onClick={() => setChatFontSize(() => defaultFontSize)}
          >
            A
          </button>
          <button
            type="button"
            className="chat-settings__btn"
            aria-label="Increase font size"
            onClick={() => setChatFontSize((prev) => Math.min(24, prev + 1))}
            disabled={chatFontSize >= 24}
          >
            A+
          </button>
          <span className="chat-settings__value">
            {chatFontSize}px (
            {Math.round((chatFontSize / defaultFontSize) * 100)}%)
          </span>
        </div>
      </fieldset>

      {/* #585: the same three named options and device-local mapping as the
          Settings Chat row, so the two surfaces cannot drift. */}
      <div className="chat-settings__section">
        <label className="chat-settings__label" htmlFor={answerDeliveryId}>
          Answer delivery
        </label>
        <select
          id={answerDeliveryId}
          className="editor-select"
          value={answerDeliveryModeOf(
            featureSettings.smoothReveal,
            featureSettings.bufferedDelivery,
          )}
          aria-describedby="chat-settings-answer-delivery-hint"
          onChange={(event) => {
            const mode = event.target.value as AnswerDeliveryMode;
            setDeviceSetting('featureSettings', {
              ...featureSettings,
              ...settingsForAnswerDelivery(mode),
            });
          }}
        >
          {ANSWER_DELIVERY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <p
          id="chat-settings-answer-delivery-hint"
          className="chat-settings__hint"
        >
          How replies appear while streaming.
        </p>
      </div>

      <div className="chat-settings__section">
        <label className="chat-settings__checkbox" htmlFor={reasoningId}>
          <Toggle
            id={reasoningId}
            checked={showReasoning}
            onChange={setShowReasoning}
            size="sm"
          />
          <span>Show reasoning</span>
        </label>
      </div>

      <div className="chat-settings__section">
        <label className="chat-settings__checkbox" htmlFor={toolsId}>
          <Toggle
            id={toolsId}
            checked={showToolDetails}
            onChange={setShowToolDetails}
            size="sm"
          />
          <span>Show tool details</span>
        </label>
      </div>

      <div className="chat-settings__section">
        <label className="chat-settings__checkbox" htmlFor={autoHideId}>
          <Toggle
            id={autoHideId}
            checked={autoHideEnabled}
            onChange={setAutoHideEnabled}
            size="sm"
            describedBy="chat-settings-autohide-hint"
          />
          <span>Auto-hide dock</span>
        </label>
        <p id="chat-settings-autohide-hint" className="chat-settings__hint">
          Collapse dock after 5 seconds of inactivity
        </p>
      </div>

      <div className="chat-settings__section">
        <label className="chat-settings__checkbox" htmlFor={autoFloatId}>
          <Toggle
            id={autoFloatId}
            checked={featureSettings.autoFloatAgentBrowserSessions !== false}
            onChange={(checked) =>
              setDeviceSetting('featureSettings', {
                ...featureSettings,
                autoFloatAgentBrowserSessions: checked,
              })
            }
            size="sm"
            describedBy={autoFloatHintId}
          />
          <span>Automatically show agent browser sessions</span>
        </label>
        <p id={autoFloatHintId} className="chat-settings__hint">
          When an agent drives a browser in this chat's Project and no pane
          shows it, float it over the chat. A session you close stays closed in
          that chat.
        </p>
      </div>

      {sessionSummary && (
        <fieldset className="chat-settings__section">
          <legend className="chat-settings__label">This chat</legend>
          {/* #3045: one labelled action. The two ways of putting a summary
              away fold into the menu, as on the summary card itself. */}
          <ActionRow
            className="chat-settings__control"
            overflowLabel="More summary actions"
            primary={
              <button
                type="button"
                className="chat-settings__btn"
                disabled={sessionSummary.isGenerating}
                onClick={() => {
                  sessionSummary.onGenerate();
                  onClose();
                }}
              >
                {sessionSummary.isGenerating
                  ? 'Generating summary…'
                  : 'Summarize chat'}
              </button>
            }
            overflow={[
              {
                key: 'dismiss',
                label: 'Dismiss summary',
                onSelect: () => {
                  dismissSummary.mutate({
                    agentSlug: sessionSummary.agentSlug,
                    conversationId: sessionSummary.conversationId,
                  });
                  onClose();
                },
              },
              {
                key: 'show',
                label: 'Show dismissed summary',
                onSelect: () => {
                  showSummary.mutate({
                    agentSlug: sessionSummary.agentSlug,
                    conversationId: sessionSummary.conversationId,
                  });
                  onClose();
                },
              },
            ]}
          />
          <p className="chat-settings__hint">Adds a summary above the chat.</p>
        </fieldset>
      )}

      {developerToolsEnabled &&
      (onReplayConversation || replayCaptureSource) ? (
        <fieldset className="chat-settings__section">
          <legend className="chat-settings__label">Event replay</legend>
          <LazyBoundary
            load={loadReplayControls}
            surface={{ id: 'replay-controls', label: 'replay controls' }}
            componentProps={{ source: replayCaptureSource, onOpen: onClose }}
            pending={<SkeletonBlock label="Loading replay controls" />}
            shareAcrossMounts
          />
          {onReplayConversation && (
            <>
              <button
                type="button"
                className="chat-settings__btn"
                onClick={() => {
                  onReplayConversation();
                  onClose();
                }}
              >
                Step through this chat
              </button>
              <p className="chat-settings__hint">
                Opens a copy of this chat and plays its recorded events one at a
                time. The live chat isn't changed.
              </p>
            </>
          )}
        </fieldset>
      ) : null}

      {/* #2144 decision 3: this panel STAYS a shortcut — the handful of
          choices someone changes mid-conversation, where they are having it.
          Chat's full set lives in Settings' own Chat section, and both
          surfaces write the same device-settings keys through the same store,
          so this is a link to the rest rather than a second copy of the
          state. It lands on the first row this panel does not offer, so
          "more" is literally where it takes you. */}
      <div className="chat-settings__section">
        <button
          type="button"
          className="chat-settings__link"
          onClick={() => {
            onClose();
            navigate(
              settingsDeepLinkUrl({ view: 'chat', highlight: 'diff-style' }),
            );
          }}
        >
          More chat settings
        </button>
      </div>
    </Dialog>
  );
}
