import type { ChatStreamStatus } from '../../hooks/orchestration/useChatStreamStatus';
import { LiveStatusGlyph } from './LiveStatusGlyph';

export function ChatStreamStatusFallback({
  status,
  onRepair,
}: {
  status: ChatStreamStatus;
  onRepair: () => void;
}) {
  return (
    <div className="chat-status-pill-host">
      <div className="chat-status-pill__island" data-active="">
        {status.blocked ? (
          <button
            type="button"
            className="chat-status-pill"
            data-tone="broken"
            onClick={onRepair}
          >
            <LiveStatusGlyph kind="attention" animate={false} />
            Repair connection
          </button>
        ) : (
          <span className="chat-status-pill" role="status">
            <LiveStatusGlyph kind="reconnecting" />
            <span className="chat-status-pill__label">{status.label}</span>
          </span>
        )}
      </div>
    </div>
  );
}
