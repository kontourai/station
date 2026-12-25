import { SearchableChoice } from '../components/SearchableChoice';
import { Empty } from '../components/state';
import { useDeviceSettingsActions } from '../contexts/DeviceSettingsContext';
import { useProjects } from '../contexts/ProjectsContext';
import { chooseProjectFor, usePageChat } from './page-chat';
import './PanelProject.css';

/** A tool that needs a Project's folder and has none: the choice, right here. */
export function ChoosePanelProject({ tool }: { tool: string }) {
  const { projects } = useProjects();
  const { setDeviceSetting } = useDeviceSettingsActions();
  const chat = usePageChat();
  if (chat?.remote)
    return (
      <div className="dock-slot__body">
        <Empty
          variant="compact"
          label={`${tool} can’t open here`}
          description="This chat runs on another Station. Use its tools there."
        />
      </div>
    );
  return (
    <div className="dock-slot__body panel-project">
      <Empty
        label={`${tool} needs a Project`}
        description={
          chat
            ? 'This chat has none. Choose whose folder to use.'
            : 'Choose whose folder to use.'
        }
        action={
          projects.length > 0 && (
            <div className="panel-project__choice">
              <SearchableChoice
                label="Project"
                noun="Projects"
                value=""
                placeholder="Choose a Project"
                options={projects.map(({ slug, name }) => ({
                  id: slug,
                  label: name,
                }))}
                onChange={(slug) =>
                  chat
                    ? chooseProjectFor(chat.id, slug)
                    : setDeviceSetting('chatDockProjectSlug', slug)
                }
              />
            </div>
          )
        }
      />
    </div>
  );
}
