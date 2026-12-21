import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { idleAfterHomeStartPaint } from '../../app-shell/after-home-paint';
import { showChatPageOrDock } from '../../app-shell/chat-placement';
import {
  APP_DESTINATION_REGISTRY,
  customizeItemForView,
} from '../../app-shell/destination-registry';
import { resolveViewFromPath } from '../../app-shell/routing';
import { withShortcutHint } from '../../contexts/KeyboardShortcutsContext';
import { useNavigationActions } from '../../contexts/NavigationContext';
import { useShortcutDisplay } from '../../hooks/useKeyboardShortcut';
import { useLocale } from '../../i18n/LocaleContext';
import { dispatchNewChatIntent } from '../../lib/newChatIntent';
import { FOCUSABLE_SELECTOR } from '../../utils/focusable';
import { useSidebarPins } from '../../views/customize/useSidebarPins';
import { NewChatGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { UpdatesControl } from '../updates/UpdatesControl';
import { destinationIcon } from './nav-items';
import { ProjectSidebarApps } from './ProjectSidebarApps';
import { QuietRow } from './QuietRow';
import { SidebarAccountControl } from './SidebarAccountControl';
import './ProjectSidebarFooter.css';
import './QuietSidebar.css';

/**
 * Runs `use` with the route preloader, which loads once Home has painted or a
 * row is about to be pressed, never before.
 */
const withRoutePreload =
  (use: (module: typeof import('../../app-shell/route-preload')) => void) =>
  () =>
    void import('../../app-shell/route-preload').then(use, () => {});

/**
 * The quiet sidebar's parts (`docs/design/first-release-navigation.md`,
 * `navigation-06` to `navigation-11`): New chat, Automations, Apps and the
 * footer. `ProjectSidebar` keeps the frame, the header, the Home row and the
 * Projects list, and loads this chunk after them.
 */
interface QuietSidebarPartProps {
  hideHeading?: boolean;
  shortcutsFolded?: boolean;
  part: 'new-chat' | 'places' | 'apps' | 'footer';
  collapsed: boolean;
  isMobile: boolean;
  navigate: (path: string) => void;
  activePath: string;
  onAfterNavigate?: () => void;
  /** Closes the phone drawer without handing focus back to its trigger. */
  onCloseForChat?: () => void;
}

const loadCustomizeAttention = () => import('./CustomizeAttention');
const loadWaitingOnYouSource = () =>
  import('../../views/project-page/ProjectWaitingOnYouSource').then(
    ({ ProjectWaitingOnYouSource }) => ({ default: ProjectWaitingOnYouSource }),
  );
/** The dot is decorative: a chunk that cannot load leaves the row without it. */
const noAttention = () => null;

function QuietFooter({
  shortcutsFolded,
  collapsed,
  isMobile,
  navigate,
  activePath,
  onAfterNavigate,
}: Omit<QuietSidebarPartProps, 'part'>) {
  const locale = useLocale();
  const view = resolveViewFromPath(activePath);
  const [needsAttention, setNeedsAttention] = useState(false);
  const { pinned } = useSidebarPins();
  const item = customizeItemForView(view);
  const customizeCurrent =
    item !== null &&
    (shortcutsFolded || !pinned.some((pin) => pin.id === item));
  const go = (path: string) => {
    navigate(path);
    if (isMobile) onAfterNavigate?.();
  };
  const customize = APP_DESTINATION_REGISTRY.get('customize');
  const settings = APP_DESTINATION_REGISTRY.get('settings');
  return (
    <div className="sidebar__footer sidebar__footer--quiet">
      <AfterFirstView>
        <LazyBoundary
          load={loadCustomizeAttention}
          componentProps={{ onChange: setNeedsAttention }}
          pending={null}
          unavailable={noAttention}
          shareAcrossMounts
        />
      </AfterFirstView>
      {customize && (
        <QuietRow
          // The dot's meaning joins the name: a dot alone says nothing to
          // assistive technology.
          label={locale.builtIn(customize.label())}
          accessibleLabel={
            needsAttention
              ? locale.message('sidebar.attention', {
                  name: locale.builtIn(customize.label()),
                })
              : locale.builtIn(customize.label())
          }
          icon={destinationIcon('customize')}
          current={customizeCurrent}
          collapsed={collapsed}
          trailing={
            needsAttention ? (
              <span className="sidebar__quiet-dot" aria-hidden="true" />
            ) : null
          }
          onSelect={() => go(customize.route)}
          onIntent={withRoutePreload((m) => m.preloadRoute(customize.route))}
        />
      )}
      <div className="sidebar__quiet-settings">
        {settings && (
          <QuietRow
            label={locale.builtIn(settings.label())}
            icon={destinationIcon('settings')}
            current={view.type === 'settings'}
            collapsed={collapsed}
            onSelect={() => go(settings.route)}
            onIntent={withRoutePreload((m) => m.preloadRoute(settings.route))}
          />
        )}
        <div className="sidebar__footer-identity">
          <div className="sidebar__update">
            <UpdatesControl collapsed onNavigate={go} />
          </div>
          <SidebarAccountControl
            activePath={activePath}
            collapsed={collapsed}
            onNavigate={go}
            onDismissDrawer={isMobile ? onAfterNavigate : undefined}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * After the phone drawer closes for New chat, focus is nowhere: the drawer
 * leaves it to the chat. Once the chat dock has drawn, its composer takes it,
 * or its first control when it has no composer. A dock that focuses itself
 * first wins, and after about a second and a half without a composer the
 * first control takes it.
 */
function focusChatWhenItOpens() {
  let frames = 0;
  const step = () => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const dock = document.getElementById('chat-dock');
    const composer = dock?.querySelector<HTMLElement>('textarea');
    if (composer) {
      composer.focus();
      return;
    }
    if (++frames < 90) {
      requestAnimationFrame(step);
      return;
    }
    dock?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus();
  };
  requestAnimationFrame(step);
}

/**
 * New chat: the same request the dock's own New chat makes. With no dock
 * listening, it shows Chat the way the palette's "Open chat dock" does. It is
 * an action, so it is never the current row. Its hint is the dock's shortcut
 * as bound now, and the drawer leaves the hint out.
 */
function QuietNewChat({
  collapsed,
  isMobile,
  onCloseForChat,
}: Omit<QuietSidebarPartProps, 'part'>) {
  const locale = useLocale();
  const { setDockState } = useNavigationActions();
  const shortcut = useShortcutDisplay('dock.newChat');
  const label = locale.ui('New chat');
  const hint = isMobile || shortcut === 'Not set' ? '' : shortcut;
  return (
    <QuietRow
      label={label}
      // The name carries every word the row shows: a name that leaves out the
      // visible shortcut hint is one speech control cannot match.
      accessibleLabel={hint && !collapsed ? `${label} ${hint}` : label}
      title={withShortcutHint(label, 'dock.newChat', () => hint)}
      icon={<NewChatGlyph />}
      current={false}
      collapsed={collapsed}
      className=" sidebar__quiet-new-chat"
      trailing={
        hint && !collapsed ? (
          <>
            {/* A space, so the words on screen read "New chat Ctrl+T". */}{' '}
            <kbd dir="ltr" translate="no" className="sidebar__quiet-hint">
              {hint}
            </kbd>
          </>
        ) : null
      }
      onSelect={() => {
        // The drawer closes first, so the chat opens over the page and not
        // under a drawer that is still leaving.
        if (isMobile) flushSync(() => onCloseForChat?.());
        if (!dispatchNewChatIntent({}))
          showChatPageOrDock(() => setDockState(true));
        if (isMobile) focusChatWhenItOpens();
      }}
    />
  );
}

export default function QuietSidebarPart({
  part,
  ...props
}: QuietSidebarPartProps) {
  if (part === 'new-chat') return <QuietNewChat {...props} />;
  if (part === 'apps') {
    return (
      <>
        <AfterFirstView>
          <LazyBoundary
            load={loadWaitingOnYouSource}
            componentProps={{}}
            pending={null}
            unavailable={noAttention}
            shareAcrossMounts
          />
        </AfterFirstView>
        <ProjectSidebarApps {...props} />
      </>
    );
  }
  if (part === 'footer') return <QuietFooter {...props} />;
  return <QuietPlaces {...props} />;
}

/**
 * Automations. It also warms every destination row's page once Home has
 * painted and the browser is idle, so a first visit does not wait on its code.
 */
function QuietPlaces(props: Omit<QuietSidebarPartProps, 'part'>) {
  const locale = useLocale();
  const onHome = props.activePath === '/';
  useEffect(
    () =>
      idleAfterHomeStartPaint(
        onHome,
        withRoutePreload((m) => m.warmDestinations()),
      ),
    [onHome],
  );
  const automations = APP_DESTINATION_REGISTRY.get('schedule');
  if (!automations) return null;
  const current =
    APP_DESTINATION_REGISTRY.getDestinationForView(
      resolveViewFromPath(props.activePath),
    )?.id === automations.id;
  return (
    <QuietRow
      label={locale.builtIn(automations.label())}
      icon={destinationIcon('schedule')}
      current={current}
      collapsed={props.collapsed}
      onSelect={() => {
        props.navigate(automations.route);
        if (props.isMobile) props.onAfterNavigate?.();
      }}
      onIntent={withRoutePreload((m) => m.preloadRoute(automations.route))}
    />
  );
}
