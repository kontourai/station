import type { RegistryItem } from '@kontourai/station-contracts/catalog';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ArrowRightGlyph } from '../../components/icons/Glyph';

export function AppShowcase({
  showcase,
  name,
  from,
  added,
  busy,
  onReview,
  onManage,
}: {
  showcase: NonNullable<RegistryItem['showcase']>;
  name: string;
  from: string;
  added: boolean;
  busy: boolean;
  onReview: () => void;
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [failedCover, setFailedCover] = useState<string>();
  const art = failedCover !== showcase.cover && (
    <img
      className="app-showcase__art"
      src={`data:image/webp;base64,${showcase.cover}`}
      alt={showcase.alt}
      width={960}
      height={400}
      loading="lazy"
      onError={() => setFailedCover(showcase.cover)}
    />
  );
  return (
    <>
      <button
        type="button"
        className="app-showcase__open"
        aria-label={`How it works for ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {art}
        <span>
          How it works <ArrowRightGlyph />
        </span>
      </button>
      {open && (
        <Dialog
          title={name}
          subtitle={from}
          closeLabel="Close walkthrough"
          onClose={() => setOpen(false)}
          footer={
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                if (added) onManage();
                else onReview();
              }}
            >
              {added ? 'Manage app' : 'Review installation'}
            </Button>
          }
        >
          <div className="app-showcase">
            {art}
            <ol aria-label="How it works">
              {showcase.steps.map((step, index) => (
                <li key={step.title + index}>
                  <span aria-hidden="true">{index + 1}</span>
                  <div>
                    <strong>{step.title}</strong>
                    <p>{step.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="app-showcase__setup">
              <strong>What you’ll need</strong>
              <p>{showcase.setup}</p>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
