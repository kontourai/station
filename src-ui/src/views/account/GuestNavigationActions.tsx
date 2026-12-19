import { Button } from '../../components/Button';
import { IconButton } from '../../components/IconButton';
import { ArrowLeftGlyph, RefreshGlyph } from '../../components/icons/Glyph';

/** Keep the way back and refresh in the same place at either depth. */
export function GuestNavigationActions({
  backTo,
  onBack,
  onRefresh,
}: {
  backTo: 'Projects' | 'Tasks';
  onBack(): void;
  onRefresh(): void;
}) {
  const task = backTo === 'Tasks';
  return (
    <nav
      className="account-entry__guest-heading"
      aria-label={task ? 'Shared Task' : 'Shared Project'}
    >
      <Button
        variant="ghost"
        tone="link"
        aria-label={task ? 'Shared Tasks' : 'All shared Projects'}
        onClick={onBack}
      >
        <ArrowLeftGlyph /> {backTo}
      </Button>
      <IconButton
        aria-label={task ? 'Refresh shared Tasks' : 'Refresh Project'}
        onClick={onRefresh}
      >
        <RefreshGlyph />
      </IconButton>
    </nav>
  );
}
