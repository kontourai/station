import { useSkillsQuery } from '@kontourai/station-sdk';
import { useState } from 'react';
import { useDevicePresentation } from '../../hooks/useDevicePresentation';
import { useLocale } from '../../i18n/LocaleContext';
import type { NavigationView } from '../../types';
import { Button } from '../Button';
import { hostLabel } from '../host-action/host-action-copy';
import { DashboardGlyph, DocumentGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import { HomeCard } from './HomeCard';

const loadCodexImport = () =>
  import('../setup/CodexPromptImportDialog').then((module) => ({
    default: module.CodexPromptImportDialog,
  }));

export default function HomeSuggestion({
  kind,
  onNavigate,
  onSettled,
}: {
  kind: 'codex-import' | 'apps-tip';
  onNavigate: (view: NavigationView) => void;
  onSettled: () => void;
}) {
  const locale = useLocale();
  if (kind === 'codex-import')
    return <CodexImportOffer onSettled={onSettled} />;
  const onDiscover = () => {
    onSettled();
    onNavigate({ type: 'apps', tab: 'discover' });
  };
  return (
    <HomeCard
      testId="apps-tip"
      title={locale.ui('Add an app to your sidebar')}
      icon={<DashboardGlyph />}
      iconTone="accent"
      dismissLabel="Dismiss the apps tip"
      onDismiss={onSettled}
      action={
        <Button {...locale.textProps} variant="secondary" onClick={onDiscover}>
          {locale.ui('Discover apps')}
        </Button>
      }
    >
      <p {...locale.textProps}>
        {locale.ui(
          'Each app gives you a dedicated view of your projects, chats or agents.',
        )}
      </p>
    </HomeCard>
  );
}

function CodexImportOffer({ onSettled }: { onSettled: () => void }) {
  const locale = useLocale();
  const [importing, setImporting] = useState(false);
  const hostName = hostLabel(useDevicePresentation());
  // Read ahead of the dialog, which plans names against what already exists.
  const skills = useSkillsQuery();
  return (
    <HomeCard
      testId="codex-import-offer"
      title={locale.ui('Import your Codex prompts as skills')}
      icon={<DocumentGlyph />}
      dismissLabel="Dismiss the Codex prompts offer"
      onDismiss={onSettled}
      action={
        <Button
          {...locale.textProps}
          onClick={() => setImporting(true)}
          disabled={skills.isLoading || importing}
        >
          {locale.ui('Import…')}
        </Button>
      }
      below={
        importing && (
          <LazyBoundary
            load={loadCodexImport}
            surface={{
              id: 'codex-prompt-import',
              label: 'the Codex import dialog',
            }}
            pending={
              <SkeletonBlock
                count={1}
                label={locale.ui('Opening Codex import')}
              />
            }
            componentProps={{
              open: true,
              existingSkillNames: (skills.data ?? []).map(
                (skill: { name?: string; id: string }) =>
                  skill.name || skill.id,
              ),
              // Only closing the dialog or dismissing the card ends the offer.
              onClose: onSettled,
            }}
          />
        )
      }
    >
      <p>
        Station found a Codex prompts folder on {hostName}. Nothing is imported
        until you choose.
      </p>
    </HomeCard>
  );
}
