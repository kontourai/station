import './Segmented.css';

export type RenderedSourceMode = 'rendered' | 'source';

export function RenderedSourceToggle({
  mode,
  onChange,
  labels,
  className,
  forcedSource = false,
}: {
  mode: RenderedSourceMode;
  onChange: (mode: RenderedSourceMode) => void;
  labels: { group: string; rendered: string; source: string };
  className?: string;
  forcedSource?: boolean;
}) {
  return (
    <fieldset
      className={
        className
          ? `segmented rendered-source-toggle ${className}`
          : 'segmented rendered-source-toggle'
      }
    >
      <legend className="sr-only">{labels.group}</legend>
      <button
        type="button"
        className="segmented__option"
        aria-pressed={mode === 'rendered'}
        disabled={forcedSource}
        onClick={() => onChange('rendered')}
      >
        {labels.rendered}
      </button>
      <button
        type="button"
        className="segmented__option"
        aria-pressed={mode === 'source'}
        onClick={() => onChange('source')}
      >
        {labels.source}
      </button>
    </fieldset>
  );
}
