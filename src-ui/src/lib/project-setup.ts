import { PROJECT_SETUP_UNFINISHED_CODE } from '@kontourai/station-contracts/project-identity';
import {
  PROJECT_SETUP_OBSTACLES,
  type ProjectSetupObstacle,
} from '@kontourai/station-contracts/project-setup';
import { StationHttpError } from '@kontourai/station-sdk/client';

/** What keeps Station from finishing a Project's setup, if it said so. */
export function projectSetupObstacle(
  error: unknown,
): { obstacle: ProjectSetupObstacle; text: string } | undefined {
  if (
    !(error instanceof StationHttpError) ||
    error.code !== PROJECT_SETUP_UNFINISHED_CODE
  )
    return undefined;
  const obstacle = (error.details as { obstacle?: string } | undefined)
    ?.obstacle;
  return obstacle && Object.hasOwn(PROJECT_SETUP_OBSTACLES, obstacle)
    ? {
        obstacle: obstacle as ProjectSetupObstacle,
        text: PROJECT_SETUP_OBSTACLES[obstacle as ProjectSetupObstacle],
      }
    : undefined;
}
