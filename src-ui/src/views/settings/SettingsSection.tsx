import { createContext, type ReactNode } from 'react';
import { PageSection } from '../../components/PageSection';
import { useLocale } from '../../i18n/LocaleContext';
import {
  SETTINGS_SECTIONS,
  type SettingsCatalogEntry,
} from './settings-catalog';

type RowMatches = readonly SettingsCatalogEntry[] | null;
export const SettingsRowMatches = createContext<RowMatches>(null);

export function SettingsSection({
  id,
  icon,
  title,
  action,
  matches = null,
  children,
}: {
  id?: string;
  icon: ReactNode;
  title: string;
  /**
   * One compact control on the header line, right-aligned (#3557). Optional:
   * a section without it renders exactly as before.
   */
  action?: ReactNode;
  matches?: RowMatches;
  children: ReactNode;
}) {
  const { translation, textProps } = useLocale();
  const section = SETTINGS_SECTIONS.find(
    (entry) => `section-${entry.id}` === id,
  );
  const localizedTitle = section && translation?.sections[section.id];
  return (
    <PageSection
      id={id}
      className="settings__section"
      title={
        <>
          <span className="settings__section-icon" aria-hidden="true">
            {icon}
          </span>{' '}
          {localizedTitle ? (
            <span {...textProps}>{localizedTitle}</span>
          ) : (
            (section?.title ?? title)
          )}
        </>
      }
      bodyClassName="settings__section-body"
      {...(action ? { actions: action } : {})}
    >
      <SettingsRowMatches.Provider value={matches}>
        {children}
      </SettingsRowMatches.Provider>
    </PageSection>
  );
}
