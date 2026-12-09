import { lazy } from 'react';
import type { AppViewContentProps } from './AppViewContent';
import { isCataloguePageTab } from './routing';

const ProjectAdminRoute = lazy(() =>
  import('./ProjectAdminRoute').then((module) => ({
    default: module.ProjectAdminRoute,
  })),
);
const ProjectFlowConsoleView = lazy(() =>
  import('../views/ProjectFlowConsoleView').then((module) => ({
    default: module.ProjectFlowConsoleView,
  })),
);
const ConsoleBoardView = lazy(() =>
  import('../views/ConsoleBoardView').then((module) => ({
    default: module.ConsoleBoardView,
  })),
);

const AgentsView = lazy(() =>
  import('../views/AgentsView').then((module) => ({
    default: module.AgentsView,
  })),
);
const GuidanceView = lazy(() =>
  import('../views/GuidanceView').then((module) => ({
    default: module.GuidanceView,
  })),
);
const RegistryView = lazy(() =>
  import('../views/RegistryView').then((module) => ({
    default: module.RegistryView,
  })),
);
const AppsView = lazy(() =>
  import('../views/apps/AppsView').then((module) => ({
    default: module.AppsView,
  })),
);
const CustomizeLanding = lazy(() =>
  import('../views/customize/CustomizeLanding').then((module) => ({
    default: module.CustomizeLanding,
  })),
);
const CustomizeSectionFrame = lazy(() =>
  import('../views/CustomizeSectionFrame').then((module) => ({
    default: module.CustomizeSectionFrame,
  })),
);
const ProviderSettingsView = lazy(() =>
  import('../views/ProviderSettingsView').then((module) => ({
    default: module.ProviderSettingsView,
  })),
);
const SubscriptionPage = lazy(() =>
  import('../views/providers/SubscriptionPage').then((module) => ({
    default: module.SubscriptionPage,
  })),
);
const AgentConnectionView = lazy(() =>
  import('../views/AgentConnectionView').then((module) => ({
    default: module.AgentConnectionView,
  })),
);
const EnginesPage = lazy(() =>
  import('../views/engines/EnginesPage').then((module) => ({
    default: module.EnginesPage,
  })),
);
const IntegrationsView = lazy(() =>
  import('../views/IntegrationsView').then((module) => ({
    default: module.IntegrationsView,
  })),
);
const KnowledgeConnectionView = lazy(() =>
  import('../views/KnowledgeConnectionView').then((module) => ({
    default: module.KnowledgeConnectionView,
  })),
);
const ComputersPage = lazy(() =>
  import('../views/connections-hub/ComputersPage').then((module) => ({
    default: module.ComputersPage,
  })),
);
const StationPage = lazy(() =>
  import('../views/station/StationPage').then((module) => ({
    default: module.StationPage,
  })),
);
const SettingsView = lazy(() =>
  import('../views/SettingsView').then((module) => ({
    default: module.SettingsView,
  })),
);
const ProfilePage = lazy(() =>
  import('../pages/ProfilePage').then((module) => ({
    default: module.ProfilePage,
  })),
);
const AppearancePage = lazy(() =>
  import('../pages/AppearancePage').then((module) => ({
    default: module.AppearancePage,
  })),
);
const NotificationsPage = lazy(() =>
  import('../pages/NotificationsPage').then((module) => ({
    default: module.NotificationsPage,
  })),
);
const DeveloperView = lazy(() =>
  import('../views/DeveloperView').then((module) => ({
    default: module.DeveloperView,
  })),
);
const ScheduleView = lazy(() =>
  import('../views/ScheduleView').then((module) => ({
    default: module.ScheduleView,
  })),
);
const AutomationPage = lazy(() =>
  import('../views/schedule/AutomationPage').then((module) => ({
    default: module.AutomationPage,
  })),
);

export function ManagementViewContent({
  currentView,
  agents,
  apiBase,
  availableModels,
  defaultModel,
  onNavigate,
  onReturnToOutlet,
  onSettingsSaved,
}: AppViewContentProps) {
  if (
    currentView.type === 'project-new' ||
    currentView.type === 'project-edit'
  ) {
    return (
      <ProjectAdminRoute
        route={currentView}
        onReturnToOutlet={onReturnToOutlet}
      />
    );
  }
  if (currentView.type === 'project-session-board') {
    return <ConsoleBoardView projectSlug={currentView.slug} />;
  }
  if (currentView.type === 'project-flow-console') {
    return (
      <ProjectFlowConsoleView
        projectSlug={currentView.slug}
        runId={currentView.runId}
      />
    );
  }
  if (
    currentView.type === 'agents' ||
    currentView.type === 'agent-new' ||
    currentView.type === 'agent-edit'
  ) {
    return (
      <AgentsView
        agents={agents}
        apiBase={apiBase}
        availableModels={availableModels}
        defaultModel={defaultModel}
        onNavigate={onNavigate}
      />
    );
  }

  if (currentView.type === 'guidance') {
    return <GuidanceView route={currentView} />;
  }
  if (currentView.type === 'registry') {
    // Only a catalogue page renders a catalogue; any other registry view
    // shows Apps › Discover, where its address redirects.
    return isCataloguePageTab(currentView.tab) ? (
      <RegistryView initialTab={currentView.tab} />
    ) : (
      <AppsView tab="discover" />
    );
  }
  if (currentView.type === 'apps') {
    return <AppsView tab={currentView.tab} />;
  }
  if (currentView.type === 'customize') {
    return <CustomizeLanding />;
  }
  if (currentView.type === 'connections-models') {
    return (
      <CustomizeSectionFrame sectionId="providers" phoneAdd="inline">
        <ProviderSettingsView onNavigate={onNavigate} />
      </CustomizeSectionFrame>
    );
  }
  if (currentView.type === 'connections-model-edit') {
    return (
      <CustomizeSectionFrame sectionId="providers">
        <ProviderSettingsView
          selectedProviderId={currentView.id}
          onNavigate={onNavigate}
        />
      </CustomizeSectionFrame>
    );
  }
  if (currentView.type === 'connections-subscription') {
    return (
      <CustomizeSectionFrame sectionId="providers">
        <SubscriptionPage engineId={currentView.id} />
      </CustomizeSectionFrame>
    );
  }
  if (currentView.type === 'connections-engine-edit') {
    return (
      <CustomizeSectionFrame
        sectionId="engines"
        creating={currentView.id === 'new'}
        detail={currentView.id !== 'new'}
      >
        <AgentConnectionView
          selectedRuntimeId={currentView.id}
          agents={agents}
          onNavigate={onNavigate}
        />
      </CustomizeSectionFrame>
    );
  }
  if (currentView.type === 'connections-engines') {
    return (
      <CustomizeSectionFrame sectionId="engines" phoneAdd="inline">
        <EnginesPage />
      </CustomizeSectionFrame>
    );
  }
  // A deep link to one catalogue entry (`/customize/engines/new/<id>`,
  // and the legacy `/connections/acp/new/<id>` that redirects here) opens
  // the same Add engine flow on that entry's confirm step.
  if (currentView.type === 'connections-engine-new') {
    return (
      <CustomizeSectionFrame sectionId="engines" creating>
        <AgentConnectionView
          selectedRuntimeId="new"
          addChoiceId={currentView.providerId}
          agents={agents}
          onNavigate={onNavigate}
        />
      </CustomizeSectionFrame>
    );
  }
  if (
    currentView.type === 'connections-tools' ||
    currentView.type === 'connections-tool-edit'
  ) {
    return (
      <CustomizeSectionFrame sectionId="tools">
        <IntegrationsView />
      </CustomizeSectionFrame>
    );
  }
  if (currentView.type === 'connections-knowledge') {
    return (
      <CustomizeSectionFrame sectionId="knowledge">
        <KnowledgeConnectionView />
      </CustomizeSectionFrame>
    );
  }
  if (currentView.type === 'connections-computers') {
    return <ComputersPage />;
  }
  if (currentView.type === 'station') {
    return <StationPage section={currentView.section} />;
  }
  if (currentView.type === 'settings') {
    return (
      <SettingsView
        // Escape from Settings is a dismissal, the same return as the ⌘,
        // toggle: the outlet's occupant, not Home by name (#1523).
        onBack={onReturnToOutlet}
        onSaved={onSettingsSaved}
        onNavigate={onNavigate}
      />
    );
  }
  if (currentView.type === 'profile') {
    return <ProfilePage />;
  }
  if (currentView.type === 'appearance') {
    return <AppearancePage />;
  }
  if (currentView.type === 'notifications') {
    return <NotificationsPage />;
  }
  if (currentView.type === 'developer') {
    return <DeveloperView tab={currentView.tab} apiBase={apiBase} />;
  }
  if (currentView.type === 'schedule') {
    return <ScheduleView />;
  }
  if (currentView.type === 'automation') {
    return <AutomationPage name={currentView.name} />;
  }
  return null;
}
