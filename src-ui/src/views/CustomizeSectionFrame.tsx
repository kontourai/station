import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { PageBackLink } from '../components/PageBackLink';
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
import {
  CONNECTION_SECTIONS,
  type ConnectionSectionId,
} from './connections-hub/connection-sections';
import { OutsideClientsSection } from './connections-hub/OutsideClientsSection';

/** Each item's header and add action. */
const SECTION_COPY: Readonly<
  Record<
    ConnectionSectionId,
    { title: string; subtitle: string; addLabel: string }
  >
> = {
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
    title: 'Tools',
    subtitle: 'Connect tool servers and choose which agents use them',
    addLabel: 'Add tool server',
  },
  knowledge: {
    title: 'Knowledge',
    subtitle: 'What agents can look up',
    addLabel: 'Add knowledge source',
  },
};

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
  sectionId: ConnectionSectionId;
  children: ReactNode;
  creating?: boolean;
  /** One item's page under the list, which shows the link back to the list. */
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
  sectionId: ConnectionSectionId;
  children: ReactNode;
  creating?: boolean;
  detail?: boolean;
  phoneAdd: 'floating' | 'inline';
}) {
  const section = {
    ...CONNECTION_SECTIONS.find((entry) => entry.id === sectionId)!,
    ...SECTION_COPY[sectionId],
  };
  const { navigate } = useNavigation();
  const mobileReturnFocus = useSplitPaneExternalReturnFocus();
  const [published, setPublished] = useState<CustomizeDetailHeader | null>(
    null,
  );
  const named = creating || detail || published !== null;
  const eyebrow = useMemo(
    () => (
      <PageEyebrowTrail
        segments={[
          { label: 'Customize', onClick: () => navigate('/customize') },
          ...(named
            ? [{ label: section.title, onClick: () => navigate(section.path) }]
            : []),
        ]}
      />
    ),
    [navigate, named, section.title, section.path],
  );
  usePageHeader({
    eyebrow,
    title: published
      ? published.title
      : creating
        ? 'Add engine'
        : section.title,
    subtitle: published
      ? published.subtitle
      : creating || detail
        ? undefined
        : section.subtitle,
  });
  const add = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (sectionId === 'knowledge') return navigate('/settings?view=knowledge');
    mobileReturnFocus?.captureExternalReturnFocus(event.currentTarget);
    navigate(`${section.path}/new`);
  };
  if (creating || detail)
    return (
      <div className="customize-section-frame">
        <PageBackLink to={section.path} label={section.title} />
        <PageHeaderScope>{children}</PageHeaderScope>
      </div>
    );
  return (
    <DetailHeaderContext.Provider value={setPublished}>
      <div className="pane-host customize-section-frame">
        {/* The same shared primary scale as every other page action on
          desktop; on a phone it floats instead of taking a row. */}
        {!published && (
          <PageCreateAction
            label={section.addLabel}
            onClick={add}
            phone={phoneAdd}
          />
        )}
        {sectionId === 'tools' && <OutsideClientsSection />}
        <PageHeaderScope>{children}</PageHeaderScope>
      </div>
    </DetailHeaderContext.Provider>
  );
}
