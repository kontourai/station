import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { PageCreateAction } from '../components/PageCreateAction';
import {
  PageEyebrowTrail,
  PageHeaderScope,
  usePageHeader,
} from '../components/page-frame';
import {
  SplitPaneReturnFocusProvider,
  useSplitPaneExternalReturnFocus,
} from '../components/split-pane-return-focus-context';
import { useNavigation } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import {
  CONNECTION_SECTIONS,
  type ConnectionSectionId,
} from './connections-hub/connection-sections';
import { OutsideClientsSection } from './connections-hub/OutsideClientsSection';

// SUNSET(#4115): remove with the server's outsideAgentReleaseGuard in R6.
// Mounting the panel would request an inventory the release build always refuses.
const outsideClientManagementReleased = false;

/**
 * Each item's header and add action. An item with nothing to add (Knowledge is
 * a status page) has no `addLabel`, and the frame draws no add button for it.
 */
type CustomizeSectionId = ConnectionSectionId | 'skills';

const SECTION_COPY: Readonly<
  Record<
    CustomizeSectionId,
    { title: string; subtitle: string; addLabel?: string }
  >
> = {
  skills: { title: 'Skills', subtitle: '' },
  engines: {
    title: 'Engines',
    subtitle: 'The apps that run your agents, and what each one runs through.',
    addLabel: 'Add engine',
  },
  providers: {
    title: 'Providers',
    subtitle: 'The sign-ins, keys and local models your agents run on',
    addLabel: 'Add provider',
  },
  tools: {
    title: 'Tool servers',
    subtitle: '',
    addLabel: 'Add tool server',
  },
  knowledge: {
    title: 'Knowledge',
    subtitle: 'What agents can look up',
  },
};

function focusProviderLink(link: HTMLSpanElement | null) {
  link?.focus({ preventScroll: true });
}

/** What an item's own page names in the frame's header, in place of the item. */
interface CustomizeDetailHeader {
  title: ReactNode;
  subtitle?: ReactNode;
}

const DetailHeaderContext = createContext<
  ((detail: CustomizeDetailHeader | null) => void) | null
>(null);

/**
 * Names the page the frame hosts: its title and subtitle replace the item's,
 * and the eyebrow reads "Customize / Providers" so the way back is on every
 * width. Memoise the nodes at the call site (they are compared by identity).
 */
export function useCustomizeDetailHeader(detail: CustomizeDetailHeader): void {
  const publish = useContext(DetailHeaderContext);
  useLayoutEffect(() => {
    publish?.(detail);
  }, [publish, detail]);
  useLayoutEffect(() => () => publish?.(null), [publish]);
}

/**
 * The frame for a Customize item that hosts one of today's connection
 * screens: its header, its add action and the screen. The Customize page's
 * left list is the way between items, so there is no section rail here. The
 * eyebrow links back to Customize, and a page under the item's list (an
 * engine's page, Add engine) also shows a "‹ Engines" link above its content.
 */
export function CustomizeSectionFrame({
  sectionId,
  children,
  creating = false,
  detail = false,
  phoneAdd = 'floating',
}: {
  sectionId: CustomizeSectionId;
  children: ReactNode;
  creating?: boolean;
  /** One item's page under the list, which names the list in the eyebrow. */
  detail?: boolean;
  /** Where the add action sits on a phone: floating, or inline above the page. */
  phoneAdd?: 'floating' | 'inline';
}) {
  return (
    <SplitPaneReturnFocusProvider>
      <CustomizeSectionFrameInner
        sectionId={sectionId}
        creating={creating}
        detail={detail}
        phoneAdd={phoneAdd}
      >
        {children}
      </CustomizeSectionFrameInner>
    </SplitPaneReturnFocusProvider>
  );
}

function CustomizeSectionFrameInner({
  sectionId,
  children,
  creating = false,
  detail = false,
  phoneAdd,
}: {
  sectionId: CustomizeSectionId;
  children: ReactNode;
  creating?: boolean;
  detail?: boolean;
  phoneAdd: 'floating' | 'inline';
}) {
  const section = {
    path:
      sectionId === 'skills'
        ? '/skills'
        : CONNECTION_SECTIONS.find((entry) => entry.id === sectionId)!.path,
    ...SECTION_COPY[sectionId],
  };
  const { navigate } = useNavigation();
  const mobileReturnFocus = useSplitPaneExternalReturnFocus();
  const [published, setPublished] = useState<CustomizeDetailHeader | null>(
    null,
  );
  const named = creating || detail || published !== null;
  const focusProviderBreadcrumb =
    sectionId === 'providers' &&
    !navigationStore.captureLocation().pathname.endsWith('/new') &&
    navigationStore.adjacentLocation(-1)?.pathname === section.path;
  const eyebrow = useMemo(
    () => (
      <PageEyebrowTrail
        segments={[
          { label: 'Customize', onClick: () => navigate('/customize') },
          ...(named
            ? [
                {
                  label: section.title,
                  onClick: () => navigate(section.path),
                  ref: focusProviderBreadcrumb ? focusProviderLink : undefined,
                },
              ]
            : []),
        ]}
      />
    ),
    [navigate, named, focusProviderBreadcrumb, section.title, section.path],
  );
  // On a computer the top bar shows the way instead of the eyebrow, and its
  // last link is the one back to this list.
  useLayoutEffect(() => {
    if (!focusProviderBreadcrumb) return;
    const links = document.querySelectorAll<HTMLElement>(
      '.app-toolbar__breadcrumb-link',
    );
    links[links.length - 1]?.focus({ preventScroll: true });
  }, [focusProviderBreadcrumb]);
  usePageHeader({
    eyebrow,
    title: published
      ? published.title
      : creating
        ? 'Add an engine'
        : section.title,
    subtitle: published
      ? published.subtitle
      : creating
        ? 'An engine is the app that runs your agent. Station starts it and shows its work here.'
        : detail
          ? undefined
          : section.subtitle,
  });
  const add = (event: React.MouseEvent<HTMLButtonElement>) => {
    mobileReturnFocus?.captureExternalReturnFocus(event.currentTarget);
    navigate(`${section.path}/new`);
  };
  return (
    <DetailHeaderContext.Provider value={setPublished}>
      <div
        className={`pane-host customize-section-frame customize-section-frame--${sectionId}`}
      >
        {/* The same shared primary scale as every other page action on
          desktop; on a phone it floats instead of taking a row. */}
        {!published && !creating && !detail && section.addLabel && (
          <PageCreateAction
            label={section.addLabel}
            onClick={add}
            phone={phoneAdd}
          />
        )}
        {outsideClientManagementReleased && sectionId === 'tools' && !named && (
          <OutsideClientsSection />
        )}
        <PageHeaderScope>{children}</PageHeaderScope>
      </div>
    </DetailHeaderContext.Provider>
  );
}
