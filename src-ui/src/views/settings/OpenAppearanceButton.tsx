import { Button } from '../../components/Button';
import { useNavigation } from '../../contexts/NavigationContext';

/**
 * Color theme, flavor and accent moved to the Appearance page. Settings keeps
 * a row for `theme` and `accent-color` that leads there, so its own search,
 * the palette's Settings targets and recorded `highlight=` links still land
 * on something that answers them.
 */
const labels = {
  theme: 'Open Appearance',
  accent: 'Choose accent',
  text: 'Adjust text size',
};

export function OpenAppearanceButton({
  section,
}: {
  section: keyof typeof labels;
}) {
  const { navigate } = useNavigation();
  const path =
    section === 'theme' ? '/appearance' : `/appearance?section=${section}`;
  return (
    <Button size="sm" onClick={() => navigate(path)}>
      {labels[section]}
    </Button>
  );
}
