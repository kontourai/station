/**
 * What keeps Station from finishing a Project's setup: the obstacle that
 * `project_setup_unfinished` carries, with a sentence for each. They stand apart
 * from the code itself, which every start of the app reads.
 */

/** What is in the way, and what a person can do. Names no path. */
export const PROJECT_SETUP_OBSTACLES = {
  folder_missing:
    'Its folder isn’t there. Put it back, or choose another folder in the Project’s settings.',
  source_repository_missing:
    'One of its sources belongs to a repository that isn’t the one in its folder. Choose the folder with that repository in the Project’s settings.',
  origin_unclear:
    'The repository in its folder has several remotes, and none is called origin. Rename the one to use to origin, then try again.',
  git_missing:
    'Its folder holds a repository, and Git isn’t installed on the computer Station runs on. Install Git, then try again.',
  repository_unreadable:
    'Station couldn’t read the repository in its folder. Check that Git works there.',
} as const;
export type ProjectSetupObstacle = keyof typeof PROJECT_SETUP_OBSTACLES;
