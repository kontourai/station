import { useState } from 'react';
import {
  type RenderedSourceMode,
  RenderedSourceToggle,
} from '../../components/RenderedSourceToggle';
import { InertRenderedMarkdown } from '../../workspace-panes/InertRenderedMarkdown';

const LABELS = {
  group: 'Skill preview mode',
  rendered: 'Readable',
  source: 'Source',
};

export function SkillContentPreview({ content }: { content: string }) {
  const [mode, setMode] = useState<RenderedSourceMode>('rendered');

  return (
    <div className="skill-content-preview">
      <RenderedSourceToggle labels={LABELS} mode={mode} onChange={setMode} />
      {mode === 'source' ? (
        <pre className="skill-content-preview__source">{content}</pre>
      ) : (
        <InertRenderedMarkdown content={content} />
      )}
    </div>
  );
}
