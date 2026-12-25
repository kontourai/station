import { Button } from '../components/Button';
import { requestProjectShell } from '../components/coding-layout/terminalShellRequest';
import { useProject } from '../contexts/ProjectsContext';
import {
  type BoundProject,
  setTerminalProject,
  usePageChat,
  useTerminalProject,
} from './page-chat';
import { useDockProject } from './useDockProject';
import './TerminalStays.css';

/** Over a terminal that stayed in its own folder when the chat changed. */
export function TerminalStays({ projectSlug }: { projectSlug: string }) {
  const besideChat = usePageChat() !== null;
  const terminal = useTerminalProject();
  return besideChat && terminal?.projectSlug === projectSlug ? (
    <Stays {...terminal} />
  ) : null;
}

function Stays({ projectId, projectSlug }: BoundProject) {
  const { pending, ...own } = useDockProject();
  const there = useProject(projectSlug).project?.name ?? projectSlug;
  const here = useProject(own.projectSlug ?? '').project?.name;
  if (pending || own.projectId === projectId) return null;
  return (
    <div className="terminal-stays">
      <span>
        This terminal runs in <strong>{there}</strong>.
      </span>
      {here && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            if (!own.projectId || !own.projectSlug) return;
            requestProjectShell(own.projectSlug);
            setTerminalProject({
              projectId: own.projectId,
              projectSlug: own.projectSlug,
            });
          }}
        >
          Open one in {here}
        </Button>
      )}
    </div>
  );
}
