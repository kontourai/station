import type { SettingsCatalogEntry } from '../views/settings/settings-catalog-types';
import type { PreferenceDescriptor } from './preference-descriptor';

export function projectPreference<const Id extends string>(
  descriptor: PreferenceDescriptor & { id: Id },
  legacy = true,
) {
  const { availability, legacyCatalog, storage } = descriptor;
  const conditional = availability?.operator
    ? 'operator'
    : availability?.platform;
  const keywords = legacy ? legacyCatalog?.keywords : undefined;
  const searchWords =
    legacy && descriptor.id === 'push-notifications'
      ? undefined
      : descriptor.searchWords;
  return {
    id: descriptor.id,
    title: (legacy && legacyCatalog?.title) || descriptor.label,
    section: descriptor.section,
    scope: descriptor.scope,
    ...(!legacy && descriptor.help ? { help: descriptor.help } : {}),
    ...(keywords ? { keywords } : {}),
    ...(searchWords ? { searchKeywords: searchWords } : {}),
    ...('key' in storage ? { configKeys: [storage.key] } : {}),
    ...(conditional ? { conditional } : {}),
    ...(availability?.developerTools
      ? { requiresDeveloperTools: true as const }
      : {}),
    ...(descriptor.destination ? { destination: descriptor.destination } : {}),
  } satisfies SettingsCatalogEntry;
}
