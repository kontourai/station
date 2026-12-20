import type { CustomAppearanceVisual } from '@kontourai/station-contracts/custom-appearance';

export const SCENE_NAMES = {
  valley: 'River valley',
  coast: 'Beacon coast',
  dunes: 'Moonlit dunes',
} satisfies Record<
  NonNullable<CustomAppearanceVisual['scene']> | 'valley',
  string
>;
