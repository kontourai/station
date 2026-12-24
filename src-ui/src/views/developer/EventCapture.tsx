import { useId, useState } from 'react';
import { ChoiceMenu } from '../../components/ChoiceMenu';
import { ReplayCaptureControls } from '../../components/chat/ReplayCaptureControls';
import { PageSection } from '../../components/PageSection';
import { chatBelongsToStation } from '../../connections/station-state';
import {
  activeChatsStore,
  useActiveChatIds,
  useActiveChatState,
} from '../../contexts/ActiveChatsContext';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';

export function EventCapture() {
  const id = useId();
  const scope = useHostRequestAuthorityScope();
  const ids = useActiveChatIds();
  const [selection, setSelection] = useState<{
    id: string;
    authorityKey: string;
  }>();
  const selectedId =
    selection?.authorityKey === scope?.authorityKey
      ? (selection?.id ?? '')
      : '';
  const chat = useActiveChatState(selectedId);
  const chats = activeChatsStore.getSnapshot();
  const sources = ids.flatMap((id) => {
    const entry = chats[id];
    return entry?.currentSessionId &&
      !entry.replay &&
      chatBelongsToStation(entry)
      ? [{ id, title: entry.title ?? entry.agentName }]
      : [];
  });
  const source =
    scope?.isCurrent() &&
    chat?.currentSessionId &&
    chat.agentSlug &&
    !chat.replay &&
    chatBelongsToStation(chat)
      ? {
          apiBase: scope.apiBase,
          agentName: chat.agentName ?? 'Replay',
          source: {
            threadId: chat.currentSessionId,
            conversationId: chat.conversationId,
            agentSlug: chat.agentSlug,
            provider: chat.provider,
            model: chat.model,
          },
        }
      : undefined;
  return (
    <PageSection title="Event capture" headingAs="h3">
      <label htmlFor={id}>Chat to record</label>
      {/* A shared choice menu, not the kit's native select. */}
      <ChoiceMenu
        label="Chat to record"
        fieldId={id}
        value={selectedId}
        placeholder="Choose an open chat"
        options={sources.map(({ id, title }) => ({
          id,
          label: title ?? 'Untitled chat',
        }))}
        onChange={(value) => {
          if (scope?.isCurrent())
            setSelection({ id: value, authorityKey: scope.authorityKey });
        }}
      />
      <ReplayCaptureControls source={source} />
    </PageSection>
  );
}
