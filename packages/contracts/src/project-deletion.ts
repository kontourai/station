/**
 * Delete for a Project (#5069): what the question before it counts and says,
 * and why it can be refused. Apart from `project-lifecycle.ts`, which the app
 * loads at every start.
 */

/** How many there are, or `null` when that could not be read. Never 0 for unknown. */
export type ProjectDeletionCount = number | null;

/** What Delete means for a Project's channels, and for the people in it. */
export interface ProjectDeletionChannels {
  readonly messages: number;
  readonly byOtherPeople: number;
  /**
   * Chats that began when an agent was asked in a channel. They stay, with what
   * they were told, and are part of `keeps.sessions`.
   */
  readonly agentChats: number;
  /** Copies on other Stations, which can't be deleted from here. */
  readonly copies: readonly {
    /** The other Station's name, when this one knows it. */
    readonly station: string | null;
    /** The channels are used on there, and not only kept. */
    readonly goesOn: boolean;
  }[];
  /**
   * Why Delete is refused now. `standby`: this Station holds the safety copy.
   * `moving`: the channels are being moved to another Station. `unconfirmed`:
   * the safety copy hasn't got the last messages yet, so it can't take over.
   */
  readonly blocked?: 'standby' | 'moving' | 'unconfirmed';
  /** People besides the operator who can open the Project now. */
  readonly losingAccess: number;
}

/**
 * `GET /api/projects/:slug/deletion-preview`: what Delete removes and what it
 * keeps, counted from the same records the delete acts on. An optional field
 * is absent on a Station that does not report it.
 */
export interface ProjectDeletionPreview {
  readonly removes: {
    /** Layouts stored with the Project. */
    readonly layouts: ProjectDeletionCount;
    /**
     * Knowledge documents stored with the Project. Documents of a category
     * kept in a repository or a chosen folder stay and are not counted.
     */
    readonly knowledgeDocuments: ProjectDeletionCount;
    /** Project memory notes. */
    readonly memoryNotes?: ProjectDeletionCount;
    /** Walkthroughs. Recordings of Tasks stay with them. */
    readonly recordings?: ProjectDeletionCount;
    /** Skills that belong to the Project. */
    readonly skills?: ProjectDeletionCount;
    /** Apps that stored data with the Project. */
    readonly appData?: ProjectDeletionCount;
    /** Knowledge libraries stored inside the Project's own folder. */
    readonly knowledgeLibraries?: ProjectDeletionCount;
    readonly libraryFiles?: ProjectDeletionCount;
    /** Whether what was typed and shown in its terminals is kept. */
    readonly terminalHistory?: boolean | null;
    /**
     * Whether the Project's Browser has profiles: cookies, website logins and
     * visited pages. `null` when that could not be read.
     */
    readonly browserData?: boolean | null;
    /** Whether it has reviews, proposed changes or Factory runs. */
    readonly workRecords?: boolean | null;
    /** Scheduled jobs that belong to the Project. */
    readonly schedules: ProjectDeletionCount;
    /** Anything else in the Project's folder. */
    readonly otherFiles?: ProjectDeletionCount;
  };
  /** Running turns in the Project's chats that Delete stops. */
  readonly stops: { readonly runningSessions: ProjectDeletionCount };
  /** Kept on the Station after the Project is gone. */
  readonly keeps: {
    readonly tasks: ProjectDeletionCount;
    readonly sessions: ProjectDeletionCount;
    /** Automations that start work in the Project. They no longer start. */
    readonly automations?: ProjectDeletionCount;
    /** Schedules that work in the Project and don't belong to it. */
    readonly schedules?: ProjectDeletionCount;
    /** Agents that belong to the Project. */
    readonly agents?: ProjectDeletionCount;
    /** What the Project works in, `false` when it has no folder. */
    readonly checkout?: 'repository' | 'folder' | false | null;
    /** Where that is, from the home folder (`~`) where it lies in it. */
    readonly folder?: string;
    /**
     * Copies of all of Station's data that failed updates left, which can
     * still contain the Project: `in-updates` when Updates shows the reader
     * where they are.
     */
    readonly olderCopies?: 'in-updates' | 'somewhere' | false | null;
    /** Names of the Project's knowledge libraries. Their files stay. */
    readonly knowledgeLibraries?: readonly string[] | null;
  };
  /** `null` when it could not be read; Delete is refused then. */
  readonly channels?: ProjectDeletionChannels | null;
  /**
   * Folders that are not the Project's own and lie inside the folder Station
   * keeps for it, such as a checkout. Delete is refused while there is one, or
   * while nobody knows (`null`).
   */
  readonly guests?: readonly string[] | null;
}

/** One line of the question before Delete. */
export interface ProjectDeletionLine {
  /** Absent for what is not counted; `null` when the count could not be read. */
  readonly count?: ProjectDeletionCount;
  readonly label: string;
  readonly note?: string;
}

/**
 * What a person decides by, in the app and on the command line: what is gone
 * for good, what stays, and what stops working. Only what there is, the most
 * precious first. A count that could not be read is still listed.
 */
export interface ProjectDeletionFacts {
  /** Not "for good" while an older copy can still contain it. */
  readonly goneTitle: string;
  /** What a person ticks when more than the settings goes. */
  readonly tick: string;
  readonly gone: readonly ProjectDeletionLine[];
  readonly stays: readonly ProjectDeletionLine[];
  readonly stops: readonly ProjectDeletionLine[];
}

export function describeProjectDeletion(
  preview: ProjectDeletionPreview,
): ProjectDeletionFacts {
  const { removes, stops, keeps, channels } = preview;
  const line = (
    count: ProjectDeletionCount | undefined,
    one: string,
    many = `${one}s`,
    note?: string,
  ): ProjectDeletionLine[] =>
    count === undefined || count === 0
      ? []
      : [{ count, label: count === 1 ? one : many, ...(note && { note }) }];
  /** Something there is or isn't, and nobody counts. */
  const kept = (
    there: boolean | null | undefined,
    label: string,
    note?: string,
  ): ProjectDeletionLine[] => {
    const named = { label, ...(note && { note }) };
    return there === null ? [{ count: null, ...named }] : there ? [named] : [];
  };
  const libraries = keeps.knowledgeLibraries;
  // Part of the chats, so they only get a line when that count can't hold them.
  const fromChannels = channels?.agentChats ?? 0;
  const included = keeps.sessions !== null && fromChannels <= keeps.sessions;
  const { olderCopies } = keeps;
  return {
    goneTitle: olderCopies ? 'Gone from Station' : 'Gone for good',
    tick: olderCopies
      ? 'Delete all of this from Station'
      : 'Delete all of this for good',
    gone: [
      ...line(removes.knowledgeDocuments, 'knowledge document'),
      ...line(removes.memoryNotes, 'memory note'),
      ...(channels === null
        ? [{ count: null, label: 'channel messages' }]
        : line(
            channels?.messages,
            'channel message',
            'channel messages',
            channels?.byOtherPeople ? 'Also from other people' : undefined,
          )),
      ...line(removes.recordings, 'recording'),
      ...line(removes.libraryFiles, 'Library file'),
      ...line(
        removes.knowledgeLibraries,
        'knowledge library',
        'knowledge libraries',
      ),
      ...line(removes.skills, 'Project skill'),
      ...line(removes.appData, 'app’s data', 'apps’ data'),
      ...kept(
        removes.browserData,
        'Browser data',
        'With website logins and visited pages',
      ),
      ...kept(
        removes.terminalHistory,
        'Terminal history',
        'What was typed and shown',
      ),
      ...kept(
        removes.workRecords,
        'Reviews, proposed changes and Factory runs',
      ),
      ...line(removes.schedules, 'schedule'),
      ...line(removes.layouts, 'saved view'),
      ...line(removes.otherFiles, 'other file'),
      {
        label: 'Project settings',
        note: 'Such as tools, agent teams and invitations',
      },
    ],
    stays: [
      ...line(
        keeps.tasks,
        'Task',
        'Tasks',
        'Find them with Search. Only title and status can still be opened',
      ),
      ...line(
        keeps.sessions,
        'chat',
        'chats',
        included && fromChannels
          ? `Including ${fromChannels} from channels, with what was said there`
          : undefined,
      ),
      ...(included
        ? []
        : line(
            fromChannels,
            'chat from a channel',
            'chats from channels',
            'With what was said there',
          )),
      ...(channels?.copies ?? []).map(({ station, goesOn }) => {
        const where = station ?? 'another Station';
        return {
          label: goesOn
            ? `The channels stay on ${where} and go on there`
            : `The copy of the channels on ${where} stays there`,
        };
      }),
      ...line(keeps.agents, 'agent'),
      ...(libraries === null
        ? [{ count: null, label: 'knowledge libraries' }]
        : (libraries ?? []).map((name) => ({
            label: `Library “${name}”`,
            note: 'Disconnect it under Customize > Knowledge',
          }))),
      // Unless Station knows that there is none.
      ...(keeps.checkout === false
        ? []
        : [
            {
              label:
                keeps.checkout === 'folder'
                  ? `${keeps.folder ?? 'The folder'} and its files`
                  : 'Repository, branches and pull requests',
              ...(keeps.folder && keeps.checkout !== 'folder'
                ? { note: `In ${keeps.folder}` }
                : {}),
            },
          ]),
      ...(olderCopies
        ? [
            {
              label: 'Copies of older data from a failed update',
              note:
                olderCopies === 'in-updates'
                  ? 'They can still contain this Project (see Updates)'
                  : 'They can still contain this Project',
            },
          ]
        : []),
    ],
    stops: [
      ...line(stops.runningSessions, 'running chat'),
      ...line(
        channels?.losingAccess,
        'person loses access',
        'people lose access',
      ),
      ...line(
        keeps.automations,
        'automation',
        'automations',
        'Can’t start work here',
      ),
      ...line(
        keeps.schedules,
        'schedule',
        'schedules',
        'Can’t start work here',
      ),
    ],
  };
}

/** Why the Project can't be deleted now, or `undefined`. */
export function projectDeletionRefusal({
  channels,
  guests,
}: Pick<ProjectDeletionPreview, 'channels' | 'guests'>): string | undefined {
  if (guests === null)
    return 'Station can’t tell now whether another folder lies in this Project’s own, so it can’t delete it.';
  if (guests?.length)
    return `${guests.join(', ')} ${guests.length === 1 ? 'lies' : 'lie'} in the folder Station keeps for this Project, and would be deleted with it. Move ${guests.length === 1 ? 'it' : 'them'} somewhere else first.`;
  if (channels === null)
    return 'Station can’t read this Project’s channels now, so it can’t delete them.';
  if (!channels?.blocked) return undefined;
  const station = channels.copies[0]?.station ?? 'another Station';
  switch (channels.blocked) {
    case 'standby':
      return `This is the safety copy for the Project on ${station}. This mirror can’t be turned off yet.`;
    case 'unconfirmed':
      return `The last messages haven’t reached the copy on ${station} yet. Delete the Project when that Station is online again and has them.`;
    default:
      return `The channels are being moved between this Station and ${station}. Delete the Project when that is done.`;
  }
}

/** `DELETE /api/projects/:slug`. The Project is gone in either case. */
export interface ProjectDeleted {
  /** `false`: something of it is still stored. Station removes it later. */
  readonly cleaned: boolean;
}

/** Said after a Delete that couldn't clear everything at once. */
export const PROJECT_STILL_CLEARING =
  'The Project is deleted. Station couldn’t clear all of its data yet and keeps trying by itself.';

/** Whether Delete takes more with it than the Project's own settings. */
export function projectDeletionHasContent({
  gone,
  stops,
}: ProjectDeletionFacts): boolean {
  return gone.length > 1 || stops.length > 0;
}
