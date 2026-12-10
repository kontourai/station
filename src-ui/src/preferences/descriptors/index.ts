import type { PreferenceDescriptor } from '../preference-descriptor';
import { appearanceDescriptors } from './appearance';
import { notificationDescriptors } from './notifications';

export const PREFERENCE_DESCRIPTORS: readonly PreferenceDescriptor[] = [
  ...Object.values(appearanceDescriptors),
  ...notificationDescriptors,
];

const byId = new Map(
  PREFERENCE_DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]),
);

export function preferenceDescriptor(id: string) {
  const descriptor = byId.get(id);
  if (!descriptor) throw new Error(`Unknown preference: ${id}`);
  return descriptor;
}
