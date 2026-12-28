import { preloadableLazy } from './preloadable-lazy';
import { resolveViewFromPath } from './routing';

export const loadBuiltinHome = () => import('../views/HomeView');
export const loadBuiltinChat = () => import('../components/chat-dock/ChatDock');

export const ChatsRoute = preloadableLazy(() => import('./ChatsRoute'));
export const ProjectPage = preloadableLazy(() =>
  import('../views/ProjectPage').then(({ ProjectPage }) => ({
    default: ProjectPage,
  })),
);
export const SettingsView = preloadableLazy(() =>
  import('../views/SettingsView').then((module) => ({
    default: module.SettingsView,
  })),
);

export async function preloadDirectDestination(path: string) {
  switch (resolveViewFromPath(path).type) {
    case 'chats':
      return ChatsRoute.preload();
    case 'project':
    case 'project-files':
      return ProjectPage.preload();
    case 'settings':
      return SettingsView.preload();
  }
}
