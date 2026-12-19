import type { ComponentProps } from 'react';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useScopedProjectRunLocationsQuery } from '../../contexts/ProjectsContext';
import { stationIdentityKey } from '../../lib/newChatIntent';
import type { ProjectChatComposerDraft } from '../../lib/projectChatEvents';
import type { StartChatArguments } from '../chat-start/startChatSelection';
import { NewChatModal } from '../modals/NewChatModal';
import { reportDraftStart } from './reportDraftStart';
import { runSeveralModelStart } from './severalModelStart';

type NewChatProps = ComponentProps<typeof NewChatModal>;

/**
 * A requested composer draft, as the New Chat picker's removable context
 * item. `verbatim` so the text lands exactly as the requester wrote it.
 */
export function composerDraftContext(
  draft: ProjectChatComposerDraft | undefined,
): NewChatProps['draftContext'] {
  if (!draft) return undefined;
  return {
    title: draft.title,
    description: draft.description,
    framing: 'verbatim',
    items: [
      {
        id: 'composer-draft',
        label: draft.label,
        detail: draft.detail,
        messageLine: draft.message,
      },
    ],
  };
}

// Load the sequence runner and its delivery reporting with the draft so
// neither Home nor the first send needs an extra request.
type SequenceHandler<K extends 'onSelectSeveral' | 'onStartAnother'> = (
  run: typeof runSeveralModelStart,
  report: typeof reportDraftStart,
  ...args: Parameters<NonNullable<NewChatProps[K]>>
) => void | Promise<void>;

export type DockStartComposerProps = Omit<
  NewChatProps,
  | 'projectRunLocations'
  | 'requestAuthority'
  | 'startSurface'
  | 'draftContext'
  | 'onSelectSeveral'
  | 'onStartAnother'
> & {
  onSelectSeveral?: SequenceHandler<'onSelectSeveral'>;
  onStartAnother?: SequenceHandler<'onStartAnother'>;
  /** The Project a sidebar or plugin request named, with its draft. */
  newChatProjectOverride?: {
    slug: string | null;
    name: string;
    composerDraft?: ProjectChatComposerDraft;
  } | null;
};

/**
 * The dock's New chat draft: the one start surface (`NewChatModal`) in the
 * dock's chat body, for a chat or a Task. Forks pick in
 * `ConversationForkDialog` instead.
 *
 * #3391: the run-locations read lives here, not in the dock, so it is
 * mounted only while the draft is: the dock and the Project list never wait
 * on a project folder, and the composer names the stored folder until it
 * answers.
 */
export function DockStartComposer({
  newChatProjectOverride,
  activeProjectSlug,
  ...props
}: DockStartComposerProps) {
  const projectRunLocations = useScopedProjectRunLocationsQuery().data;
  const requestAuthority = useHostRequestAuthorityScope();
  const autopilot = props.startSelection?.autopilot;
  const select = (...args: StartChatArguments) => {
    if (autopilot) {
      if (
        !requestAuthority?.isCurrent() ||
        stationIdentityKey(requestAuthority) !== autopilot.stationKey
      )
        throw new Error(
          'Start with Autopilot on its original Station. Your message is kept.',
        );
      const project = props.projects.find(({ slug }) => slug === args[1]);
      if (args[15] !== true && project?.defaultEnvironment?.kind === 'saved')
        throw new Error(
          'Choose this Station to start this chat with Autopilot.',
        );
      args[19] = autopilot;
    }
    return props.onSelect(...args);
  };
  return (
    <NewChatModal
      {...props}
      startSurface
      onSelect={autopilot ? select : props.onSelect}
      onSelectSeveral={
        autopilot
          ? undefined
          : props.onSelectSeveral?.bind(
              null,
              runSeveralModelStart,
              reportDraftStart,
            )
      }
      onStartAnother={props.onStartAnother?.bind(
        null,
        runSeveralModelStart,
        reportDraftStart,
      )}
      requestAuthority={requestAuthority}
      projectRunLocations={projectRunLocations}
      activeProjectSlug={
        newChatProjectOverride ? newChatProjectOverride.slug : activeProjectSlug
      }
      draftContext={composerDraftContext(newChatProjectOverride?.composerDraft)}
    />
  );
}
