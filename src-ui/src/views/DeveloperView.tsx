import { useMemo } from 'react';
import { inItsPlace, latePart } from '../components/LazyBoundary';
import { PageEyebrowTrail, usePageHeader } from '../components/page-frame';
import { SectionNavigation } from '../components/SectionNavigation';
import { useNavigation } from '../contexts/NavigationContext';
import type { DeveloperTab } from '../types';
import './DeveloperView.css';

const LogsTab = latePart(
  () => import('./developer/LogsTab'),
  inItsPlace('Logs'),
);
const SystemTab = latePart(
  () => import('./developer/SystemTab'),
  inItsPlace('System'),
);
const MemoryTab = latePart(
  () => import('./developer/MemoryTab'),
  inItsPlace('Memory'),
);
const ArchiveTab = latePart(
  () => import('./developer/ArchiveTab'),
  inItsPlace('the archive'),
);

// These bodies own substantial optional dependency subtrees. Keeping their
// imports here makes DeveloperView the only route-level owner of monitoring.
const TelemetryTab = latePart(
  () => import('./developer/TelemetryTab'),
  inItsPlace('Monitoring'),
);

const tabs: Array<{ id: DeveloperTab; label: string; description: string }> = [
  {
    id: 'logs',
    label: 'Logs',
    description: 'Search server output and inspect structured records.',
  },
  {
    id: 'system',
    label: 'System',
    description: 'Inspect this Station, host resources, and Engine readiness.',
  },
  {
    id: 'telemetry',
    label: 'Monitoring',
    description:
      'Investigate activity, tool latency, usage, and inference routing.',
  },
  {
    id: 'memory',
    label: 'Memory',
    description:
      'Inspect recall and canonical records in configured knowledge stores.',
  },
  {
    id: 'archive',
    label: 'Archive',
    description: 'Browse session history and download diagnostics.',
  },
];

export function DeveloperView({
  tab = 'logs',
  apiBase,
}: {
  tab?: DeveloperTab;
  apiBase: string;
}) {
  const { navigate } = useNavigation();
  const active = tab;
  // archive#4463: the frame owns the tab title; Developer links to its parent.
  const eyebrow = useMemo(
    () => (
      <PageEyebrowTrail
        segments={[
          { label: 'Developer', onClick: () => navigate('/developer') },
        ]}
      />
    ),
    [navigate],
  );
  usePageHeader({
    eyebrow,
    title: tabs.find((item) => item.id === active)?.label ?? 'Developer',
    subtitle: tabs.find((item) => item.id === active)?.description,
  });
  const body =
    active === 'logs' ? (
      <LogsTab />
    ) : active === 'system' ? (
      <SystemTab apiBase={apiBase} />
    ) : active === 'telemetry' ? (
      <TelemetryTab />
    ) : active === 'memory' ? (
      <MemoryTab />
    ) : (
      <ArchiveTab apiBase={apiBase} />
    );
  return (
    <div className="pane-host developer-view section-nav-rail">
      <SectionNavigation
        label="Developer sections"
        pickerLabel="Developer section"
        items={tabs
          // Memory is hidden for the first release: it has no tab of its own,
          // and its address still opens it for the link that names it.
          .filter(({ id }) => id !== 'memory' || active === 'memory')
          .map(({ id, label }) => ({
            key: id,
            label,
            href: `/developer/${id}`,
          }))}
        activeKey={active}
        onNavigate={(key) => navigate(`/developer/${key}`)}
      />
      <div className="section-nav-rail__body developer-view__body">{body}</div>
    </div>
  );
}
