/**
 * #6862: where a job's check script runs, and the setting that allows it.
 * The folder is the one the job's agent works in, so a script and its agent
 * see the same files.
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { automationTargetConversationId } from '@kontourai/station-contracts/scheduler';
import type { ConfigLoader } from '../../domain/config-loader.js';
import { prepareNoProjectChatScratch } from '../../services/orchestration/no-project-chat-folder.js';
import {
  defaultedProjectWorkingDirectory,
  type ProjectService,
} from '../../services/projects/project-service.js';
import type { ScheduledCheckScripts } from '../../services/scheduling/builtin-scheduler.js';
import { checkScriptsSupported } from '../../services/scheduling/check-script.js';
import { expandTilde } from '../../utils/paths.js';

export function composeCheckScripts(context: {
  projectService: Pick<ProjectService, 'listProjects' | 'getProject'>;
  configLoader: Pick<
    ConfigLoader,
    'getProjectHomeDir' | 'loadAppConfig' | 'readAppConfigSync'
  >;
  /** The folder a conversation's current Session recorded, if any. */
  conversationFolder(conversationId: string): string | undefined;
}): ScheduledCheckScripts {
  const projectFolder = (match: { id?: string; slug?: string }) => {
    const project = context.projectService
      .listProjects()
      .find(({ id, slug }) =>
        match.id === undefined ? slug === match.slug : id === match.id,
      );
    if (!project) throw new Error('its Project is not on this Station.');
    const config = context.projectService.getProject(project.slug);
    return config.workingDirectory
      ? resolve(expandTilde(config.workingDirectory))
      : defaultedProjectWorkingDirectory(
          project.slug,
          context.configLoader.getProjectHomeDir(),
        );
  };
  return {
    supported: checkScriptsSupported(),
    // Settings that cannot be read hold a script rather than run it.
    enabled() {
      try {
        return (
          context.configLoader.readAppConfigSync().checkScriptsEnabled === true
        );
      } catch {
        return false;
      }
    },
    async folderFor(job, reserveConversation) {
      if (job.projectId) return projectFolder({ id: job.projectId });
      // A run without a chat has no folder of its own.
      if (!job.target) return homedir();
      const conversationId = automationTargetConversationId(job.target);
      if (conversationId) {
        const folder = context.conversationFolder(conversationId);
        if (!folder)
          throw new Error('Station has no recorded folder for its chat.');
        return folder;
      }
      if (job.target.kind !== 'dedicated')
        throw new Error('its chat is missing.');
      if (job.target.workspace)
        return projectFolder({ slug: job.target.workspace.projectSlug });
      // Its chat starts after this check, in the folder made here.
      const { noProjectChatFolder } =
        await context.configLoader.loadAppConfig();
      if (noProjectChatFolder === 'home') return homedir();
      const reserved = reserveConversation();
      if (!reserved)
        throw new Error('Station could not prepare its chat folder.');
      return prepareNoProjectChatScratch(
        reserved,
        context.configLoader.getProjectHomeDir(),
      );
    },
  };
}
