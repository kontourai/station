import type { ConversationListItem } from '@kontourai/station-sdk';
import type { AgentData } from '../../contexts/AgentsContext';
import type { ProjectMetadata } from '../../contexts/ProjectsContext';
import type { ChatSession } from '../../types';
import { LazyBoundary } from '../LazyBoundary';

const loadSessionPickerModal = () =>
  import('../modals/SessionPickerModal').then((m) => ({
    default: m.SessionPickerModal,
  }));

interface ChatDockModalStackProps {
  agents: AgentData[];
  projects: ProjectMetadata[];
  sessions: ChatSession[];
  showSessionPicker: boolean;
  onCloseSessionPicker: () => void;
  onSessionPickerSelect: (
    conversation: ConversationListItem,
  ) => undefined | boolean | Promise<undefined | boolean>;
}

export function ChatDockModalStack({
  agents,
  projects,
  sessions,
  showSessionPicker,
  onCloseSessionPicker,
  onSessionPickerSelect,
}: ChatDockModalStackProps) {
  return (
    <>
      {showSessionPicker && (
        <LazyBoundary
          load={loadSessionPickerModal}
          componentProps={{
            isOpen: showSessionPicker,
            agents,
            projects,
            activeConversationIds: sessions
              .map((s) => s.conversationId)
              .filter(Boolean) as string[],
            onSelect: onSessionPickerSelect,
            onClose: onCloseSessionPicker,
          }}
          opens={{ title: 'Open chat', closeLabel: 'Close' }}
        />
      )}
    </>
  );
}
