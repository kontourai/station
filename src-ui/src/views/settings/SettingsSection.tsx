import { createContext, type ReactNode } from 'react';
import { PageSection } from '../../components/PageSection';
import { useUiLabels } from '../../i18n/UiMessages';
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
  const text = useUiLabels();
  const catalogTitle = SETTINGS_SECTIONS.find(
    (section) => `section-${section.id}` === id,
  )?.title;
  return (
    <PageSection
      id={id}
      className="settings__section"
      title={
        <>
          <span className="settings__section-icon" aria-hidden="true">
            {icon}
          </span>{' '}
          {catalogTitle ? text(catalogTitle) : title}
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
