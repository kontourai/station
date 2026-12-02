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
import {
  CONNECTION_SECTIONS,
  type ConnectionSectionId,
} from './connections-hub/connection-sections';
import { IntegrationStatusSection } from './connections-hub/IntegrationStatusSection';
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
    subtitle: 'Claude Code, Codex and other engines that run agents',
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
 * eyebrow links back to Customize, which on a phone is the only way back to
 * the list.
 */
export function CustomizeSectionFrame({
  sectionId,
  children,
  creating = false,
  phoneAdd = 'floating',
}: {
  sectionId: ConnectionSectionId;
  children: ReactNode;
  creating?: boolean;
  /** Where the add action sits on a phone: floating, or inline above the page. */
  phoneAdd?: 'floating' | 'inline';
}) {
  return (
    <SplitPaneReturnFocusProvider>
      <CustomizeSectionFrameInner
        sectionId={sectionId}
        creating={creating}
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
  phoneAdd,
}: {
  sectionId: ConnectionSectionId;
  children: ReactNode;
  creating?: boolean;
  phoneAdd: 'floating' | 'inline';
}) {
  const section = {
    ...CONNECTION_SECTIONS.find((entry) => entry.id === sectionId)!,
    ...SECTION_COPY[sectionId],
  };
  const { navigate } = useNavigation();
  const mobileReturnFocus = useSplitPaneExternalReturnFocus();
  const [detail, setDetail] = useState<CustomizeDetailHeader | null>(null);
  const named = creating || detail !== null;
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
    title: detail ? detail.title : creating ? 'Add engine' : section.title,
    subtitle: detail
      ? detail.subtitle
      : creating
        ? undefined
        : section.subtitle,
  });
  const add = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (sectionId === 'knowledge') return navigate('/settings?view=knowledge');
    mobileReturnFocus?.captureExternalReturnFocus(event.currentTarget);
    navigate(`${section.path}/new`);
  };
  if (creating)
    return (
      <div className="customize-section-frame">
        <PageHeaderScope>{children}</PageHeaderScope>
      </div>
    );
  return (
    <DetailHeaderContext.Provider value={setDetail}>
      <div className="pane-host customize-section-frame">
        {/* The same shared primary scale as every other page action on
          desktop; on a phone it floats instead of taking a row. */}
        {!detail && (
          <PageCreateAction
            label={section.addLabel}
            onClick={add}
            phone={phoneAdd}
          />
        )}
        <IntegrationStatusSection />
        {sectionId === 'tools' && <OutsideClientsSection />}
        <PageHeaderScope>{children}</PageHeaderScope>
      </div>
    </DetailHeaderContext.Provider>
  );
}
