import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { Input } from '@kontourai/ui/react';
import { useId, useRef, useState } from 'react';
import { IconButton } from '../../components/IconButton';
import { CheckGlyph, LinkGlyph } from '../../components/icons/Glyph';
import { isLoopbackOrigin } from '../../lib/accountSharingOrigin';
import { copyToClipboard } from '../../lib/clipboard';

export function GuestReviewLink({
  number,
  getLink,
}: {
  number: number;
  getLink(): Promise<string | undefined>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const field = useId();
  const [copy, setCopy] = useState<
    'copied' | 'unavailable' | { manual: string }
  >();
  const [pending, setPending] = useState(false);
  async function copyLink() {
    if (pending) return;
    setPending(true);
    setCopy(undefined);
    try {
      const href = await getLink();
      if (!button.current || button.current.closest('[hidden]')) return;
      if (!href) return;
      const copied = await copyToClipboard(href);
      setCopy(copied ? 'copied' : { manual: href });
    } catch {
      setCopy('unavailable');
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <IconButton
        className="guest-review__copy"
        ref={button}
        aria-label={`Copy link to thread ${number}`}
        aria-busy={pending}
        onClick={() => void copyLink()}
      >
        {copy === 'copied' ? <CheckGlyph /> : <LinkGlyph />}
      </IconButton>
      {copy &&
        (typeof copy === 'object' ? (
          <label htmlFor={field} className="guest-review__link">
            Copy link manually
            {isLoopbackOrigin(copy.manual) &&
              ` · ${currentDeviceNoun().stationComputerStart} only`}
            <Input
              id={field}
              readOnly
              value={copy.manual}
              onFocus={(event) => event.target.select()}
            />
          </label>
        ) : (
          <span className="guest-review__link" role="status">
            {copy === 'unavailable'
              ? 'This discussion is unavailable.'
              : isLoopbackOrigin(window.location.origin)
                ? `Copied · ${currentDeviceNoun().stationComputerStart} only`
                : 'Link copied'}
          </span>
        ))}
    </>
  );
}
