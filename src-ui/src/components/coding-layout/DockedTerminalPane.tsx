import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApiBase } from '../../contexts/ApiBaseContext';
import { useProject } from '../../contexts/ProjectsContext';
import { userFacingErrorMessage } from '../../utils/errorText';
import { isSeparateCopy, PanelPlace } from '../../workspace-panes/PanelPlace';
import { usePanelFolder } from '../../workspace-panes/usePanelFolder';
import { usePanelThread } from '../../workspace-panes/usePanelThread';
import { Button } from '../Button';
import { ErrorState, SkeletonBlock } from '../state';
import { CodingTerminalPane } from './CodingTerminalPane';
import { useTerminalSessionStore } from './terminalSessionStore';

interface Props {
  projectSlug: string;
  workingDir: string;
}

/**
 * The Terminal beside a chat (`usePanelThread`). A chat that works in a
 * separate copy has shells of its own, which start in that copy; every other
 * chat, and a pane beside none, uses the Project's.
 */
export function DockedTerminalPane(props: Props) {
  const chat = usePanelThread();
  // Opening the Project's shell now and swapping it a moment later would
  // leave one running that nobody asked for.
  if (chat?.pending)
    return <SkeletonBlock count={2} label="Loading terminals" />;
  return chat && chat.projectSlug === props.projectSlug ? (
    <ChatTerminal
      key={chat.conversationId}
      {...props}
      conversationId={chat.conversationId}
    />
  ) : (
    <ProjectTerminal {...props} />
  );
}

function ProjectTerminal(props: Props) {
  return (
    <CodingTerminalPane
      key="project"
      presentation="pane"
      {...props}
      place={
        <PanelPlace
          projectSlug={props.projectSlug}
          projectFolder={props.workingDir}
          folder={props.workingDir}
        />
      }
    />
  );
}

function ChatTerminal({
  conversationId,
  ...props
}: Props & { conversationId: string }) {
  const place = usePanelFolder(conversationId, props.workingDir);
  if (place.state === 'pending')
    return <SkeletonBlock count={2} label="Loading terminals" />;
  if (place.state === 'failed')
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t tell which folder this chat uses"
        description={userFacingErrorMessage(place.error)}
        action={<Button onClick={place.retry}>Try now</Button>}
      />
    );
  return isSeparateCopy(place.folder, props.workingDir) ? (
    <CopyTerminals
      {...props}
      conversationId={conversationId}
      folder={place.folder}
      chatTitle={place.chatTitle}
    />
  ) : (
    <ProjectTerminal {...props} />
  );
}

/** Shells that run in the Project's folder keep running, one press away. */
function CopyTerminals({
  conversationId,
  folder,
  chatTitle,
  ...props
}: Props & {
  conversationId: string;
  folder: string;
  chatTitle: string | null;
}) {
  const [showProject, setShowProject] = useState(false);
  const { apiBase, connectionId } = useApiBase();
  const projectId = useProject(props.projectSlug).project?.id;
  const store = useTerminalSessionStore();
  const project = useQuery({
    queryKey: [
      'coding-terminal-sessions',
      apiBase,
      connectionId ?? '',
      projectId ?? '',
      'project',
    ],
    queryFn: () => store.list({ projectId: projectId!, bindingKey: 'project' }),
    enabled: Boolean(projectId),
    retry: false,
  });
  const running = (project.data ?? []).filter(
    (session) =>
      session.kind !== 'command' &&
      (session.status === 'running' || session.status === 'starting'),
  ).length;
  // The server starts a chat's shell where the chat works.
  const binding = showProject ? 'project' : `conversation:${conversationId}`;
  return (
    <CodingTerminalPane
      key={binding}
      presentation="pane"
      {...props}
      bindingKey={binding}
      place={
        <PanelPlace
          projectSlug={props.projectSlug}
          projectFolder={props.workingDir}
          folder={showProject ? props.workingDir : folder}
          chatTitle={chatTitle}
        />
      }
      stripAction={
        showProject || running > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setShowProject((shown) => !shown)}
          >
            {showProject ? 'This chat' : `Project (${running})`}
          </Button>
        ) : undefined
      }
    />
  );
}
