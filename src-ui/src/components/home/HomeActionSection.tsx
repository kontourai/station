import type { ReactNode } from 'react';
import { rememberOpener } from '../../hooks/sectionFocusIntent';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { useLocale } from '../../i18n/LocaleContext';
import { useUiMessages } from '../../i18n/UiMessages';
import { hasLocalStationForProfile } from '../../platform/client-origin-surface';
import { usePlatformProfile } from '../../platform/PlatformProfileContext';
import type { NavigationView } from '../../types';
import type {
  HomeViewNavigation,
  useHomeViewModel,
} from '../../views/home/useHomeViewModel';

type HomeViewModel = ReturnType<typeof useHomeViewModel>;

interface HomeActionSectionProps {
  continuation: HomeViewNavigation | null;
  model: HomeViewModel;
  onNavigate: (view: NavigationView) => void;
}

/**
 * #1582 E5: Home's "Open last project" card named the project by its SLUG
 * while the sidebar, on the same screen, named the same project by its name.
 *
 * A `NavigationView` carries only a slug — it is a route, not a project record
 * — so the name has to come from the record the catalog already holds, keyed
 * by that slug. This is the same lookup `HomeSurface`'s `projectOpener` makes,
 * and `useProjectsQuery` is untyped in the SDK, so the two fields this reads
 * are named here rather than inferred as `any`.
 *
 * The slug remains the answer when no record matches. That is not a cosmetic
 * fallback: the section renders a skeleton until `projectsQuery` settles
 * (`actionsLoading`), so an unmatched slug here means the project is gone from
 * the catalog, and the slug is then the only handle anything has on it.
 */
function continuationProjectLabel(
  continuation: HomeViewNavigation,
  projects: { slug: string; name?: string }[] | undefined,
): string {
  const slug =
    continuation.type === 'layout'
      ? continuation.projectSlug
      : continuation.slug;
  return (projects ?? []).find((entry) => entry.slug === slug)?.name || slug;
}

interface HomeActionCardProps {
  className?: string;
  label: string;
  title: string;
  /** Drawn before the title: the project's accent, as the sidebar draws it. */
  leading?: ReactNode;
  /** A third line only where it says something the title does not. */
  detail?: string;
  /** Names this card for a route that opens from it and returns focus to it. */
  returnKey?: string;
  onClick: () => void;
}

function HomeActionCard({
  className = '',
  label,
  title,
  leading,
  detail,
  returnKey,
  onClick,
}: HomeActionCardProps) {
  return (
    <button
      type="button"
      className={`home-view__action${className ? ` ${className}` : ''}`}
      data-return-key={returnKey}
      onClick={() => {
        if (returnKey) rememberOpener(returnKey);
        onClick();
      }}
    >
      <span>{label}</span>
      <strong className="home-view__action-title">
        {leading}
        {title}
      </strong>
      {detail ? <small>{detail}</small> : null}
    </button>
  );
}

export function HomeActionSection({
  continuation,
  model,
  onNavigate,
}: HomeActionSectionProps) {
  const locale = useLocale();
  const profile = usePlatformProfile();
  const canChooseFolder = hasLocalStationForProfile(profile);
  const text = useUiMessages();
  const projectSources = canChooseFolder
    ? text('Repository, folder, documents or tools')
    : text('Repository, documents, tools or blank');
  // The sidebar's colours, from the one project list it shows.
  const accents = useProjectAccents();
  const continuationSlug = continuation
    ? continuation.type === 'layout'
      ? continuation.projectSlug
      : continuation.slug
    : undefined;

  return (
    <section
      className="home-view__actions"
      aria-label={locale.ui('Work actions')}
    >
      {/* V2: a label, the thing, and a detail only where one says something
          the title does not. The helper lines ("Resume your previous
          workspace", "1 project already available") explained the cards. */}
      <HomeActionCard
        label={locale.ui('Agents')}
        title={locale.ui('Explore agents')}
        onClick={() => onNavigate({ type: 'agents' })}
      />
      <HomeActionCard
        label={locale.ui('Project')}
        title={locale.ui('New Project')}
        detail={projectSources}
        returnKey="home-new-project"
        onClick={() => onNavigate({ type: 'project-new' })}
      />
      {continuation && (
        <HomeActionCard
          className="home-view__action--quiet"
          label={locale.ui('Last project')}
          leading={
            continuationSlug && accents.get(continuationSlug) ? (
              <span
                className="home-view__action-accent"
                aria-hidden="true"
                style={{ backgroundColor: accents.get(continuationSlug) }}
              />
            ) : null
          }
          title={continuationProjectLabel(continuation, model.projects)}
          onClick={() => onNavigate(continuation)}
        />
      )}
    </section>
  );
}
