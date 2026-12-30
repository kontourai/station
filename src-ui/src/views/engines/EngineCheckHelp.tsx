import { useId, useState } from 'react';
import { ActionRow } from '../../components/ActionRow';
import { Button } from '../../components/Button';
import { DisclosureToggle } from '../../components/DisclosureToggle';
import { CHECK_SENDS } from './engine-repair';

/**
 * Under a check that failed or was unclear: the part of this page its sentence
 * names, and what the engine really said. Station keeps that nowhere, so
 * "Details" is there only for whoever has just checked.
 */
export function EngineCheckHelp({
  reason,
  detail,
  modelsId,
  advancedId,
  onOpenAdvanced,
}: {
  reason: string;
  detail: string | undefined;
  /** The Models part of the page. */
  modelsId: string;
  /** The button that opens Advanced. */
  advancedId: string;
  onOpenAdvanced: () => void;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const show = (id: string) => {
    // Focus brings it into view, too.
    document.getElementById(id)?.focus();
  };
  // A sentence names one part at most.
  const part = /\bunder (Models|Advanced)\b/.exec(reason)?.[1];
  return (
    <>
      <small>{CHECK_SENDS}</small>
      <ActionRow
        primaryFirst
        overflowLabel="More about this check"
        primary={
          part && (
            <Button
              size="sm"
              onClick={() => {
                if (part === 'Advanced') onOpenAdvanced();
                show(part === 'Advanced' ? advancedId : modelsId);
              }}
            >
              {part}
            </Button>
          )
        }
        secondary={
          detail && (
            <DisclosureToggle
              className="engine-check-help__toggle"
              expanded={open}
              controls={open ? detailId : undefined}
              onToggle={() => setOpen((now) => !now)}
            >
              Details
            </DisclosureToggle>
          )
        }
      />
      {detail && open && (
        <pre id={detailId} className="engine-check-help__detail">
          {detail}
        </pre>
      )}
    </>
  );
}
