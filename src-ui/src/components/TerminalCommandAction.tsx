import { REPOSITORY_SIGN_IN_COMMANDS } from '@kontourai/station-contracts/terminal-transport';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useDockProject } from '../workspace-panes/useDockProject';
import { Button } from './Button';
import { TerminalPanel } from './coding-layout/TerminalPanel';
import { PlayGlyph, TerminalGlyph } from './icons/Glyph';
import { TerminalCommandCard } from './TerminalCommandCard';

/** GitLab's sign-in. GitHub's needs no terminal: `GitHubSignInCard`. */
export function TerminalCommandAction({
  authority,
  stationName,
}: {
  authority: ApiRequestScope;
  stationName: string;
}) {
  const host = useHostRequestAuthorityScope();
  const { projectId, projectSlug } = useDockProject();
  const [runTarget, setRunTarget] = useState<{
    projectId: string;
    projectSlug: string;
  }>();
  const [terminalId, setTerminalId] = useState<string>();
  const command = REPOSITORY_SIGN_IN_COMMANDS.gitlab.join(' ');
  const targetMatches = Boolean(
    host?.apiBase === authority.apiBase &&
      host.authorityKey === authority.authorityKey &&
      host.isCurrent(),
  );
  return (
    <TerminalCommandCard
      label={
        <>
          <TerminalGlyph /> {stationName}
        </>
      }
      command={command}
      action={
        targetMatches && projectSlug && projectId ? (
          <Button
            variant="ghost"
            aria-label="Run in terminal"
            title="Run in terminal"
            disabled={Boolean(runTarget)}
            onClick={() => {
              if (host?.isCurrent()) setRunTarget({ projectId, projectSlug });
            }}
          >
            <PlayGlyph />
          </Button>
        ) : undefined
      }
    >
      {runTarget && targetMatches && (
        <div className="terminal-command__session">
          <TerminalPanel
            projectSlug={runTarget.projectSlug}
            workingDir=""
            viewKey="repository-sign-in"
            terminalId={terminalId}
            onOpened={setTerminalId}
            target={{ projectId: runTarget.projectId, bindingKey: 'project' }}
            launch={{ kind: 'repository-sign-in', provider: 'gitlab' }}
            ended={{
              message:
                'Sign-in command ended. Retry repositories to check access.',
            }}
            isActive
          />
        </div>
      )}
    </TerminalCommandCard>
  );
}
