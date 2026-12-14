import { APP_DESTINATION_REGISTRY } from '../app-shell/destination-registry';
import type { activeChatsStore } from '../contexts/active-chats-store';
import type { NavigationActions } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import type { PluginCommandEffectRunInput } from './plugin-command-effect-coordinator';
import { getPluginCommandEffectCoordinator } from './plugin-command-effect-transport';
import type { PluginPaletteCommand } from './plugin-command-registry';

interface PalettePluginContext
  extends Pick<
    PluginCommandEffectRunInput,
    'apiBase' | 'requestScope' | 'currentGeneration'
  > {
  selectedProject: string | null;
  activeChatId: string | null;
  draft: ReturnType<typeof activeChatsStore.captureComposerDraft>;
  notify: (message: string) => void;
  navigate: NavigationActions['navigate'];
  showSurfacePage: (surfaceId: string) => void;
}

/** Loaded with the coordinator only when a plugin row is chosen. */
export function runPalettePluginCommand(
  command: PluginPaletteCommand,
  {
    apiBase,
    requestScope,
    selectedProject,
    activeChatId,
    draft,
    currentGeneration,
    notify,
    navigate,
    showSurfacePage,
  }: PalettePluginContext,
) {
  const { contribution, pluginName, installationGeneration } = command;
  if (!installationGeneration) return;
  const common = {
    apiBase,
    requestScope,
    pluginId: pluginName,
    commandId: contribution.id,
    installationGeneration,
    context:
      selectedProject || activeChatId
        ? {
            ...(selectedProject ? { projectSlug: selectedProject } : {}),
            ...(activeChatId ? { activeChatSessionId: activeChatId } : {}),
          }
        : undefined,
    currentGeneration,
    notify,
  };
  if (contribution.intent.kind === 'navigate') {
    getPluginCommandEffectCoordinator().runCommand({
      ...common,
      target: {
        kind: 'destination',
        destinationId: contribution.intent.surfaceId,
      },
      apply: (content) => {
        if (content.kind !== 'navigate') return false;
        const destination = APP_DESTINATION_REGISTRY.get(content.destinationId);
        if (!destination) return false;
        // Match a built-in palette destination: region surfaces use
        // the page verb, which updates the RegionModel directly and
        // does not enter navigate()'s asynchronous guard flow. Guard
        // preflight below remains specific to route destinations.
        if (destination.regionSurface) {
          showSurfacePage(destination.regionSurface);
          return true;
        }
        // Owner decision (#1419): a plugin-command navigation settles
        // `aborted` with a notice rather than opening the async
        // discard-changes dialog `navigate()` would otherwise run —
        // the local effect stays one synchronous step. Answered for
        // THIS target: `wouldNavigationGuardBlock` shares the exact
        // predicate `navigate()` itself uses, so a guard that would
        // never actually run (same pathname, no guard registered)
        // never blocks this command either.
        if (navigationStore.wouldNavigationGuardBlock(destination.route)) {
          notify(
            'Unsaved changes are blocking navigation. This command was cancelled.',
          );
          return false;
        }
        if (destination.palette?.params) {
          navigate(destination.route, destination.palette.params);
        } else {
          navigate(destination.route);
        }
        return true;
      },
    });
    return;
  }
  if (!activeChatId || !draft) return;
  getPluginCommandEffectCoordinator().runCommand({
    ...common,
    target: { kind: 'composer', sessionId: activeChatId },
    apply: (content) =>
      content.kind === 'seed-composer' &&
      draft.replaceInputIfUnchanged(content.text),
  });
}
