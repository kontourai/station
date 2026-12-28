import { Component, type ReactNode, type RefObject, useId } from 'react';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { APP_DESTINATION_REGISTRY } from '../../app-shell/destination-registry';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useMenuTriggerToggle } from '../../hooks/useMenuTriggerToggle';
import { useScopedAttention } from '../../hooks/useScopedAttention';
import { hasFailedAttention } from '../../utils/attention';
import { BarCount } from '../BarCount';
import { BellGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { needsYouHere, useUnsentHere } from '../notifications/unsent-here';
import { useBellNews } from './useBellNews';

/** Beside the first paint: what others sent can wait a moment. */
const loadForYouDot = () =>
  import('./ForYouDot').then(({ ForYouDot }) => ({ default: ForYouDot }));

/** A fault while the bell draws takes away the bell, not the page around it. */
class BellBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  private retry: ReturnType<typeof setTimeout> | undefined;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    // By then the Inbox has been read again.
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.setState({ failed: false }), 15_000);
  }

  componentWillUnmount() {
    clearTimeout(this.retry);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type HeaderBellProps = {
  /** The bell itself, which the notification tray anchors to (#6215). */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  showNotifications: boolean;
  onOpenNotifications: () => void;
  onCloseNotifications: () => void;
};

export function HeaderBell(props: HeaderBellProps) {
  return (
    <BellBoundary>
      <Bell {...props} />
    </BellBoundary>
  );
}

function Bell({
  buttonRef,
  showNotifications,
  onOpenNotifications,
  onCloseNotifications,
}: HeaderBellProps) {
  const authority = useHostRequestAuthorityScope();
  const { attention } = useScopedAttention(authority);
  const notificationDestination = APP_DESTINATION_REGISTRY.get('notifications');
  if (!notificationDestination) {
    throw new Error('Notifications destination is not registered');
  }
  const notificationLabel = notificationDestination.label();
  const unsent = useUnsentHere();
  const forYou = useId();
  const notificationBadge = notificationDestination.badge?.({
    attentionCount: needsYouHere(attention, unsent),
  });
  const failed = hasFailedAttention(attention);
  const news = useBellNews(
    authority && `${authority.apiBase} ${authority.authorityKey}`,
    attention?.items,
    notificationBadge?.count ?? 0,
  );

  /**
   * #2081. A plain toggle on `onClick` could not close this
   * popover: the press that reaches it left the panel, and the panel shut on
   * exactly that, so the toggle ran against an already-false state and
   * re-opened what the user pressed to dismiss. The panel now names the bell
   * as its anchor, so a press on it is the trigger's alone.
   *
   * The trigger takes an OPEN and a CLOSE rather than the toggle this prop
   * used to be: the hook calls one or the other from the press-time state, and
   * a toggle on the open path would shut a popover that a hotkey or deep link
   * had opened in the meantime.
   *
   * The overflow menu in this row is NOT wired this way, and that is a
   * finding rather than an omission — see #2081. It renders a full-viewport
   * dismiss backdrop one layer under itself (`OverflowMenu.tsx`, at
   * `--layer-navigation - 1` = 9349; the sidebar's account menu,
   * `ProfileMenu.tsx`, carries the same backdrop) while
   * this toolbar sits at `--layer-sticky` (100) on mobile and at no layer at
   * all otherwise, so while either menu is open its backdrop covers its own
   * trigger and the press lands on the backdrop, which closes it. The
   * stylesheet states the same invariant for the dock's More menu
   * (`index.css:1944-1950`). This popover is the one with no backdrop.
   *
   * That invariant is stated and not tested: nothing pins that a backdrop
   * outranks its own trigger, so raising this toolbar's layer would give four
   * menus this defect back silently. Filed as #2112.
   */
  const notificationTrigger = useMenuTriggerToggle(
    showNotifications,
    onOpenNotifications,
    onCloseNotifications,
  );

  return (
    <div style={{ position: 'relative' }}>
      <button
        ref={buttonRef}
        type="button"
        className="app-toolbar__icon-btn"
        {...notificationTrigger}
        title={notificationLabel}
        aria-describedby={forYou}
        // A comma, not parentheses: the visible count must be a word of
        // the name for label-in-name (WCAG 2.5.3), and "(3" is not "3".
        aria-label={`${notificationLabel}${notificationBadge ? `, ${notificationBadge.label}` : ''}${failed ? ', including a failure' : ''}`}
      >
        {/* #1552 D1: the shared `Glyph` family, not a hand-rolled `strokeWidth:
              2` SVG. This row's three glyphs were drawn at three weights (2 here
              and on the retired help button, 1.5 on the region control, 1.8 in
              `Glyph`); routing them through the one factory is what makes the
              weight a single decision rather than three. */}
        <BellGlyph />
        {notificationBadge ? (
          <BarCount
            count={notificationBadge.count}
            failed={failed}
            beat={news.beat}
          />
        ) : (
          authority && (
            <AfterFirstView>
              <LazyBoundary
                load={loadForYouDot}
                componentProps={{ id: forYou }}
                pending={null}
                // The bell works without it, and has no room to say more.
                unavailable={() => null}
              />
            </AfterFirstView>
          )
        )}
      </button>
      <span className="sr-only" role="status">
        {news.said}
      </span>
    </div>
  );
}
