/** Code-block chrome, imported by the asynchronous markdown renderer. */

import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useLocale } from '../../i18n/LocaleContext';
import { copyToClipboard } from '../../lib/clipboard';
import { triggerHaptic } from '../../platform/native/haptics';
import { Button } from '../Button';
import { CheckGlyph, CopyGlyph } from '../icons/Glyph';
import { ResponsiveSurfaceActions } from '../ResponsiveDialogSurface';
import './CodeBlockFrame.css';

export function CodeBlockFrame({
  lang,
  code,
  html,
}: {
  lang: string;
  code: string;
  html: string | null;
}) {
  const locale = useLocale();
  const bodyRef = useRef<HTMLDivElement>(null);
  const [repeatActions, setRepeatActions] = useState(false);
  // #4407: long lines wrap on a phone, where a sideways scroll hides most of
  // each line; elsewhere they scroll. Wrap overrides either for this block.
  const isMobile = useIsMobile();
  const [wrapChoice, setWrapChoice] = useState<boolean | null>(null);
  const wrapped = wrapChoice ?? isMobile;
  // Measured before paint: a tall block's second bar is there in its first
  // frame, not added under it a frame later.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const viewport = body.closest<HTMLElement>('.chat-messages');
    const measure = () => {
      // The footer repeats Copy only for a block taller than what the reader
      // can see. A reading viewport squeezed below half the window (a dock
      // mid-relayout after a rotation, #4392) is not that page: measured
      // against it, every short block grew a second bar (#4393).
      const pageHeight = viewport
        ? Math.max(viewport.clientHeight, window.innerHeight / 2)
        : window.innerHeight;
      setRepeatActions(body.getBoundingClientRect().height > pageHeight);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    if (viewport) observer.observe(viewport);
    window.addEventListener('resize', measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // "Copied" is only ever shown for a clipboard write that resolved
  // (archive#3339, the same defect as #3317's dir-path button). Station is
  // routinely reached over plain http:// from another device, where
  // `navigator.clipboard` does not exist at all, and a permission refusal
  // rejects — the old `clipboard?.writeText(code)` no-opped or threw into an
  // unhandled rejection and reported success either way.
  //
  // Unlike the #3317 button this needs no live region: its accessible name is
  // name-from-content, so the label change IS the name change. There is no
  // fixed `aria-label` pinning the name past the state.
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  const copyResetRef = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (copyResetRef.current !== undefined) {
        window.clearTimeout(copyResetRef.current);
      }
    },
    [],
  );

  const handleCopy = useCallback(async () => {
    const copied = await copyToClipboard(code);
    if (copied) triggerHaptic('light');
    setCopyState(copied ? 'copied' : 'failed');
    if (copyResetRef.current !== undefined) {
      window.clearTimeout(copyResetRef.current);
    }
    copyResetRef.current = window.setTimeout(() => setCopyState('idle'), 1500);
  }, [code]);

  // The footer carries Copy alone: a second language label read as a second
  // header (#4393).
  const actions = (footer: boolean) => (
    <ResponsiveSurfaceActions
      className={`code-block-actions${footer ? ' code-block-actions--footer' : ''}`}
    >
      {!footer && <span>{lang}</span>}
      {!footer && (
        <Button
          {...locale.textProps}
          variant="ghost"
          aria-pressed={wrapped}
          title={locale.ui('Wrap long lines')}
          onClick={() => setWrapChoice(!wrapped)}
        >
          {locale.ui('Wrap')}
        </Button>
      )}
      <Button
        variant="ghost"
        onClick={() => void handleCopy()}
        title={
          copyState === 'failed'
            ? `${currentDeviceNoun().sentenceStart} refused clipboard access — select the code to copy it manually.`
            : locale.ui('Copy code')
        }
      >
        {copyState === 'copied' ? (
          <>
            <CheckGlyph /> {locale.ui('Copied')}
          </>
        ) : copyState === 'failed' ? (
          locale.ui("Can't copy")
        ) : (
          <>
            <CopyGlyph /> {locale.ui('Copy')}
          </>
        )}
      </Button>
    </ResponsiveSurfaceActions>
  );
  return (
    <div className="code-block-frame" data-wrap={wrapped ? '' : undefined}>
      {actions(false)}
      <div ref={bodyRef} className="code-block-body" dir="ltr" translate="no">
        {html ? (
          <div dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <pre>
            <code>{code}</code>
          </pre>
        )}
      </div>
      {repeatActions && actions(true)}
    </div>
  );
}
