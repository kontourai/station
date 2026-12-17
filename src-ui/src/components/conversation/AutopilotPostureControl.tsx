import {
  AUTOPILOT_MAX_DURATION_SECONDS,
  AUTOPILOT_PREVIEW_ID,
} from '@kontourai/station-contracts/autopilot';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useGrantPreviewEnabled } from '../../hooks/useGrantAuthority';
import { Button } from '../Button';
import { CheckGlyph, TimeGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';

const loadChatAutopilot = () => import('./ChatAutopilot');

export function formatAutopilotExpiry(expiresAt: number | null): string {
  if (expiresAt === null) return 'Until restart';
  return `Ends ${new Date(expiresAt).toLocaleTimeString()}`;
}

/** The chat-tree durations the composer offers; the default is marked. */
export const CHAT_DURATION_OPTIONS = [
  { seconds: 3600, label: '1 hour' },
  { seconds: 14_400, label: '4 hours' },
  { seconds: 21_600, label: '6 hours' },
  { seconds: AUTOPILOT_MAX_DURATION_SECONDS, label: '24 hours' },
] as const;

export const AUTOPILOT_DESCRIPTION =
  'Full access for a while, then back to your mode.';
export const CHAT_AUTOPILOT_SCOPE =
  'This chat and the work it starts. Safety limits stay on.';

export function DraftAutopilotSection({
  selection,
  blocked,
}: {
  selection?: { seconds?: number; onPick: (seconds?: number) => void };
  blocked: boolean;
}) {
  const previewEnabled = useGrantPreviewEnabled(AUTOPILOT_PREVIEW_ID);
  if (!previewEnabled) return null;
  return (
    <div className="composer-mode-sheet__notes composer-mode-sheet__timer">
      <strong>
        <TimeGlyph /> Autopilot{!blocked && !selection?.seconds && ' · Off'}
      </strong>
      {!blocked && (
        <span>
          {AUTOPILOT_DESCRIPTION} {CHAT_AUTOPILOT_SCOPE}
        </span>
      )}
      {selection && !blocked ? (
        <fieldset
          className="composer-mode-sheet__duration"
          aria-label="Autopilot duration"
        >
          {CHAT_DURATION_OPTIONS.map(({ seconds, label }) => (
            <Button
              key={seconds}
              size="sm"
              active={selection.seconds === seconds}
              aria-label={label}
              aria-pressed={selection.seconds === seconds}
              onClick={() =>
                selection.onPick(
                  selection.seconds === seconds ? undefined : seconds,
                )
              }
            >
              {selection.seconds === seconds && <CheckGlyph />}
              {seconds / 3600}h
            </Button>
          ))}
        </fieldset>
      ) : (
        <span>
          {blocked
            ? 'Managed by your organization.'
            : 'Choose a duration after the chat starts.'}
        </span>
      )}
    </div>
  );
}

export function AutopilotPostureControl({
  apiBase,
  sessionId,
  conversationId,
}: {
  apiBase: string;
  sessionId?: string;
  conversationId?: string;
}) {
  const host = useHostRequestAuthorityScope();
  const previewEnabled = useGrantPreviewEnabled(AUTOPILOT_PREVIEW_ID);
  const authority = host?.apiBase === apiBase ? host : undefined;
  const targetId = sessionId ?? conversationId;
  if (!authority || !targetId || !previewEnabled) return null;
  return (
    <LazyBoundary
      key={JSON.stringify([
        authority.apiBase,
        authority.authorityKey,
        targetId,
        conversationId,
      ])}
      load={loadChatAutopilot}
      surface={{ id: 'chat-autopilot', label: 'Autopilot' }}
      componentProps={{
        authority,
        targetId,
        rootId: conversationId ?? targetId,
      }}
      pending={null}
      shareAcrossMounts
    />
  );
}
