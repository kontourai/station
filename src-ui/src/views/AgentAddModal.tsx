import { matchesSkillSource } from '@kontourai/station-contracts/agent';
import type { Skill } from '@kontourai/station-contracts/catalog';
import { useState } from 'react';
import { Button } from '../components/Button';
import { CheckboxGlyph } from '../components/Checkbox';
import { Dialog } from '../components/Dialog';
import { SkeletonList } from '../components/state';
import { selectAgentSkills } from './agent-editor/agentsViewUtils';
import type { AgentFormData } from './agent-editor/types';
import { skillOriginTag } from './skills/skill-view-utils';

interface AgentAddModalProps {
  type: 'skills';
  availableSkills: Skill[];
  form: AgentFormData;
  setForm: React.Dispatch<React.SetStateAction<AgentFormData>>;
  onClose: () => void;
  isLoading?: boolean;
}

export function AgentAddModal({
  type,
  availableSkills,
  form,
  setForm,
  onClose,
  isLoading,
}: AgentAddModalProps) {
  const [search, setSearch] = useState('');
  const q = search.toLowerCase();
  const noun = 'Skills';

  // CAT-R06: every row rendered `<button onClick=toggle><Checkbox/></button>`,
  // and `Checkbox` is a `<label>` around a real input. A `<label>` inside a
  // `<button>` is invalid interactive nesting — the label click activated the
  // input, which synthesised a second click that bubbled to the button, so the
  // toggle fired twice and netted to zero. Clicking the tick box literally did
  // nothing; only the row's text worked. The row is the control now: it draws
  // the state with `CheckboxGlyph` and announces it with `aria-pressed`.
  //
  // Was a hand-rolled overlay with `responsive-surface-*` classes pasted on:
  // it looked like a dialog and behaved like a div — no focus containment, no
  // Escape, no focus restoration, and its own header/footer/button chrome.
  // On the shared `Dialog` it gets the lifecycle and the one chrome (SHELL-02).
  return (
    <Dialog
      title={`Add ${noun}`}
      closeLabel="Close add items"
      onClose={onClose}
      size="lg"
      panelClassName="agent-skill-picker"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <input
        type="text"
        className="editor-input"
        placeholder={`Search ${noun.toLowerCase()}…`}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {isLoading && (
        <SkeletonList count={4} label={`Loading ${noun.toLowerCase()}`} />
      )}
      {type === 'skills' &&
        availableSkills
          .filter(
            (s) =>
              !q ||
              s.name.toLowerCase().includes(q) ||
              s.description?.toLowerCase().includes(q),
          )
          .map((skill) => {
            const enabled =
              form.skills.includes(skill.name) &&
              matchesSkillSource(skill, form.skillBindings);
            return (
              <button
                type="button"
                key={skill.name}
                className={`editor__tool-item${enabled ? ' editor__tool-item--active' : ''}`}
                aria-pressed={enabled}
                onClick={() => {
                  setForm((f) => {
                    const others = f.skills.filter(
                      (name) => name !== skill.name,
                    );
                    return selectAgentSkills(
                      f,
                      enabled ? others : [...others, skill.name],
                      skill,
                    );
                  });
                }}
              >
                <CheckboxGlyph checked={enabled} />
                <div className="editor__tool-info">
                  <div className="editor__tool-name">
                    {skill.name} · {skillOriginTag(skill)}
                  </div>
                  {skill.description && (
                    <div className="editor__tool-desc">{skill.description}</div>
                  )}
                </div>
              </button>
            );
          })}
    </Dialog>
  );
}
