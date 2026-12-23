import { ChoiceMenu } from '../../components/ChoiceMenu';
import { FolderGlyph } from '../../components/icons/Glyph';

export function BoardProjectChoice({
  projects,
  value,
  onChange,
  setup = false,
}: {
  projects: { slug: string; name: string }[];
  value: string;
  onChange: (slug: string) => void;
  setup?: boolean;
}) {
  const label = setup ? 'Project for a Project watch' : 'Project';
  const options = [
    { id: '', label: setup ? 'Choose a Project' : 'All available Projects' },
    ...projects.map(({ slug, name }) => ({ id: slug, label: name })),
  ];
  if (value && !projects.some((p) => p.slug === value))
    options.push({ id: value, label: 'Selected Project unavailable' });
  return (
    <div className="content-stack">
      <span>{label}</span>
      <ChoiceMenu
        icon={<FolderGlyph />}
        label={label}
        options={options}
        value={value}
        onChange={onChange}
      />
    </div>
  );
}
