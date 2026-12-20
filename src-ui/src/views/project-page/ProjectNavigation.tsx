import { useNavigation } from '../../contexts/NavigationContext';
import { navigationStore } from '../../contexts/navigation-store';
import {
  type ProjectDestination,
  projectDestination,
  projectRoomAddress,
} from './project-navigation';
import {
  openProjectRoom,
  projectPath,
  useProjectSearch,
} from './project-room-navigation';

export function useProjectDestination(slug: string) {
  const { navigate, setProject, setLayout, selectedProjectLayout } =
    useNavigation();
  const search = useProjectSearch();
  const destination =
    selectedProjectLayout === 'tasks' ? 'tasks' : projectDestination(search);
  const room = projectRoomAddress(search);
  /**
   * Open a thread, or leave it for its channel (#4795). Each is a pushed
   * entry to the address it names, so the device's Back retraces it. The
   * in-room back buttons name their parent rather than calling
   * `history.back()`: a same-path query traversal is replayed through the
   * room's navigation guards and is not a reliable way back.
   */
  function openThread(rootId: string | undefined) {
    navigate(projectPath(slug), { section: 'room', thread: rootId ?? null });
  }
  /** A phone's room screen back to the Project's channel list. */
  function leaveRoom() {
    navigate(projectPath(slug), {
      section: null,
      channel: null,
      thread: null,
    });
  }
  function selectDestination(next: ProjectDestination) {
    if (next === destination) return;
    if (next === 'tasks') return setLayout(slug, 'tasks');
    if (next === 'sources') return setProject(slug, { page: 'files' });
    if (next === 'overview') return setProject(slug);
    const open = () =>
      navigate(projectPath(slug), {
        section: next,
        // The room's address belongs to the room destination.
      });
    navigationStore.runNavigationGuards(open);
  }
  return {
    destination,
    selectDestination,
    room,
    openRoom: (channelId: string | undefined) =>
      openProjectRoom(slug, channelId),
    openThread,
    leaveRoom,
  };
}
