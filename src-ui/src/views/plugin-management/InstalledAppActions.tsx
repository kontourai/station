import { parseRegistryAppFacts } from '@kontourai/station-contracts/catalog';
import type { LayoutMetadata } from '@kontourai/station-contracts/layout';
import { useSkillExperienceInventoryQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { boardPath } from '../../app-shell/board-route';
import { Button } from '../../components/Button';
import { ErrorState } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { openNewChatDraft } from '../../lib/newChatIntent';
import { AgentSetup } from './AgentSetup';
import type { ReadyPlugin } from './types';
import './InstalledAppActions.css';

function SkillActions({ plugin }: { plugin: string }) {
  const skills = useSkillExperienceInventoryQuery({ refetchOnMount: 'always' });
  const { setDockState } = useNavigation();
  const [failed, setFailed] = useState(false);
  const count = skills.data?.experiences.filter(
    (item) => item.identity.pluginId === plugin,
  ).length;
  if (skills.isError)
    return (
      <ErrorState
        variant="compact"
        title="Couldn’t check visual skills"
        action={<Button onClick={() => void skills.refetch()}>Retry</Button>}
      />
    );
  if (!count) return null;
  return (
    <div className="plugins__launch">
      <span>
        {count === 1 ? '1 visual skill' : `${count} visual skills`} in New chat
      </span>
      <Button
        variant="primary"
        onClick={async () => {
          const opened = await openNewChatDraft(
            { handoff: { kind: 'skills' } },
            () => setDockState(true),
          );
          setFailed(!opened);
        }}
      >
        Choose a skill
      </Button>
      {failed && (
        <span role="status">In a new chat, choose “Use a visual skill”.</span>
      )}
    </div>
  );
}

export function InstalledAppActions({
  plugin,
  apps,
  isCurrent,
}: {
  plugin: ReadyPlugin;
  apps: LayoutMetadata[];
  isCurrent?: () => boolean;
}) {
  const { navigate } = useNavigation();
  const facts = parseRegistryAppFacts(plugin.app);
  return (
    <>
      {apps.map((app) => (
        <div key={app.id} className="plugins__launch">
          <span>Personal view</span>
          <Button
            variant="primary"
            onClick={() => {
              if (!isCurrent || isCurrent()) navigate(boardPath(app.slug));
            }}
          >
            Open {app.name}
          </Button>
        </div>
      ))}
      {facts?.kind === 'none' && <SkillActions plugin={plugin.name} />}
      {!!plugin.agents?.length && <AgentSetup plugin={plugin.name} />}
    </>
  );
}
