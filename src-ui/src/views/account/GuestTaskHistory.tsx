import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  type ChatScrollAnchor,
  captureChatScrollAnchor,
  restoreChatScrollAnchor,
} from '../../components/chat/chatScrollAnchor';
import { ArrowDownGlyph } from '../../components/icons/Glyph';
import { Tabs, tabElementId, tabPanelElementId } from '../../components/Tabs';

function atEnd(region: HTMLElement) {
  return region.scrollHeight - region.clientHeight - region.scrollTop <= 1;
}

export function GuestTaskHistory({
  tab,
  onSelect,
  through,
  latest,
  children,
  brief,
}: {
  tab: string;
  onSelect(tab: string): void;
  through?: number;
  latest?: number;
  children: ReactNode;
  brief: ReactNode;
}) {
  const chat = tab === 'Chat';
  const region = useRef<HTMLElement>(null);
  const place = useRef<ChatScrollAnchor | null>(null);
  // Publication checks temporarily remove the rows. Remember only this
  // visit’s scroll offset until the same publication is admitted again.
  const lastTop = useRef(0);
  const followEnd = useRef(false);
  const available = through !== undefined;
  useLayoutEffect(() => {
    if (available && region.current) region.current.scrollTop = lastTop.current;
  }, [available]);

  // Markdown can replace its plain-text projection after End. Keep the
  // requested edge only for these rows, never for a later page or reply.
  useLayoutEffect(() => {
    followEnd.current = false;
    const element = region.current;
    const content = element?.firstElementChild;
    if (
      !chat ||
      through === undefined ||
      latest === undefined ||
      !element ||
      !content ||
      typeof ResizeObserver === 'undefined'
    )
      return;
    const observer = new ResizeObserver(() => {
      if (!followEnd.current) return;
      element.scrollTop = element.scrollHeight;
      lastTop.current = element.scrollTop;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [chat, through, latest]);

  const [readThrough, setReadThrough] = useState<number>();
  // A checkpoint can include private records. Only a newly admitted human
  // message beyond it signals activity. Paging the same snapshot doesn't.
  const activity =
    through !== undefined &&
    readThrough !== undefined &&
    latest !== undefined &&
    latest > readThrough;

  useLayoutEffect(() => {
    if (through === undefined || (!chat && readThrough !== undefined)) return;
    const element = region.current;
    if (element && place.current) {
      restoreChatScrollAnchor(element, place.current);
      place.current = null;
    }
    if (readThrough === undefined || (element && atEnd(element)))
      setReadThrough(through);
  }, [chat, through, readThrough]);

  function jump() {
    const element = region.current;
    if (!element) return;
    followEnd.current = true;
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
    element.focus({ preventScroll: true });
    setReadThrough(through);
  }

  return (
    <>
      <div className="guest-history__navigation">
        <Tabs
          id="guest-shared-task"
          className="task-room-guest__tabs"
          aria-label="Shared Task views"
          fill
          activation="automatic"
          activeKey={tab}
          onSelect={(next) => {
            if (next !== tab && region.current)
              place.current = captureChatScrollAnchor(region.current);
            onSelect(next);
          }}
          items={[
            { key: 'Brief', label: 'Brief' },
            { key: 'Chat', label: 'Chat', attention: !chat && activity },
          ]}
        />
        {chat && activity && (
          <Button variant="ghost" tone="link" onClick={jump}>
            <ArrowDownGlyph /> New messages
          </Button>
        )}
      </div>
      <div
        role="tabpanel"
        id={tabPanelElementId('guest-shared-task', tab)}
        aria-labelledby={tabElementId('guest-shared-task', tab)}
      >
        {chat && (
          <section
            ref={region}
            aria-label="Task messages"
            className="guest-history__messages"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard readers use Page Up, Page Down and End in this scroll region.
            tabIndex={0}
            onKeyDown={(event) => {
              if (
                event.target !== event.currentTarget ||
                event.key !== 'End' ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              )
                return;
              event.preventDefault();
              jump();
            }}
            onScroll={(event) => {
              if (through === undefined) return;
              const element = event.currentTarget;
              if (element.scrollTop < lastTop.current)
                followEnd.current = false;
              lastTop.current = element.scrollTop;
              if (atEnd(element)) setReadThrough(through);
            }}
          >
            {children}
          </section>
        )}
        {brief}
      </div>
    </>
  );
}
