import type {
  TelemetryPublisherId,
  TelemetryTierChoices,
} from '@kontourai/station-contracts/product-telemetry';
import { PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL } from '@kontourai/station-contracts/product-telemetry';
import type {
  ProjectConfig,
  ProjectMetadata,
} from '@kontourai/station-contracts/project';
import { useChatWorkspacePreview } from '../app-shell/chat-workspace-preview';
import { SAFE_MODE_PATH } from '../app-shell/shellBootAdmission';
import { useStationRoutesPreview } from '../components/connections/useStationRoutes';
import { SectionNavigation } from '../components/SectionNavigation';
import { TextSizeControl } from '../components/TextSizeControl';
import { useDeveloperFeatures } from '../hooks/useDeveloperFeatures';
import { useTelemetryStatus } from '../hooks/useTelemetryStatus';
import {
  CHAT_RETURN_HINT,
  CHAT_RETURN_OPTIONS,
} from '../lib/composerReturnKey';
import {
  afterInitialStartup,
  initialStartupIsActive,
} from '../lib/startup-presentation';
import { describeStationFailure } from '../utils/stationFailure';
import { AccountPreferencesSection } from './settings/AccountPreferencesSection';
import { DeveloperFeatures } from './settings/DeveloperFeatures';
import { LanguageSetting } from './settings/LanguageSetting';
import { SettingsScopeBadge } from './settings/SettingsScopeBadge';
import { YouCard } from './settings/YouCard';
import './SettingsView.css';
import {
  APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE,
  EXTERNAL_SESSION_HISTORY_PREVIEW,
} from '@kontourai/station-contracts/orchestration';
import {
  PROJECT_OVERRIDABLE_APP_SETTING_KEYS,
  type ProjectOverridableAppSettingKey,
  type ProjectSettingsOverrides,
} from '@kontourai/station-contracts/project-settings-overrides';
import {
  authenticatedFetch,
  isPluginVisibilityForbidden,
  StationReadOnlyError,
  useConfigProvenanceQuery,
  useFeaturePreviewsQuery,
  useInvalidateQuery,
  usePluginVisibilityQuery,
  useUpdateProjectMutation,
} from '@kontourai/station-sdk';
import { updateAppLogLevel } from '@kontourai/station-sdk/app-config';
import { Select } from '@kontourai/ui/react';
import { useMutation } from '@tanstack/react-query';
import {
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import {
  AccountIdentityConflict,
  isAccountIdentityConflict,
} from '../components/AccountIdentityConflict';
import { Button } from '../components/Button';
import { DesktopSetupAction } from '../components/first-run/DesktopSetupAction';
import { ThemeToggle } from '../components/header/ThemeToggle';
import { InlineLink } from '../components/InlineLink';
import { ArrowLeftGlyph } from '../components/icons/Glyph';
import { LazyBoundary } from '../components/LazyBoundary';
import { ConfirmModal } from '../components/modals/ConfirmModal';
import { PageCallout } from '../components/PageCallout';
import { PageSection } from '../components/PageSection';
import type { SectionNavItem } from '../components/SectionNav';
import {
  ErrorState,
  FilteredEmpty,
  LastingState,
  Skeleton,
  SkeletonBlock,
} from '../components/state';
import { AttachedNotice } from '../components/state/AttachedNotice';
import { Toggle } from '../components/Toggle';
import { useApiBase } from '../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { useConfigActions, useConfigSnapshot } from '../contexts/ConfigContext';
import {
  useDeviceSettings,
  useDeviceSettingsActions,
} from '../contexts/DeviceSettingsContext';
import {
  useScopedProjectQuery,
  useScopedProjectsQuery,
} from '../contexts/ProjectsContext';
import { useRegionModelOptional } from '../contexts/RegionModelContext';
import { useActiveStationName } from '../hooks/useActiveStationName';
import { useCloseShortcut } from '../hooks/useCloseShortcut';
import { useSectionNavigation } from '../hooks/useSectionNavigation';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard';
import {
  type UsageReceiver,
  usageSharingChoiceAuthority,
  useUsageSharing,
} from '../hooks/useUsageSharing';
import { useLocale } from '../i18n/LocaleContext';
import { DeviceSettingsImportVersionError } from '../lib/device-settings-store';
import { prefersReducedMotion } from '../lib/reduced-motion';
import { usePlatformProfile } from '../platform/PlatformProfileContext';
import { chatRegion, type DockRegionId } from '../regions/region-model';
import type { AppConfig, NavigationView } from '../types';
import {
  ANSWER_DELIVERY_OPTIONS,
  type AnswerDeliveryMode,
  answerDeliveryModeOf,
  settingsForAnswerDelivery,
} from '../utils/answerDelivery';
import { AboutSection } from './settings/AboutSection';
import { AgentDefaultsSection } from './settings/AgentDefaultsSection';
import { AnswerSharesSection } from './settings/AnswerSharesSection';
import { AutomationsSection } from './settings/AutomationsSection';
import { BrowserDevicesSection } from './settings/BrowserDevicesSection';
import { ComputerAccessSection } from './settings/ComputerAccessSection';
import { DeviceHostsSection } from './settings/DeviceHostsSection';
import {
  DIAGNOSTICS_SHARING_WARNING,
  downloadDiagnosticsBundle,
} from './settings/diagnostics-download';
import { EnvironmentStatus } from './settings/EnvironmentStatus';
import { ExternalSessionHistorySettings } from './settings/ExternalSessionHistorySettings';
import { FeaturePreviewsSection } from './settings/FeaturePreviewsSection';
import { KeyboardShortcutsSection } from './settings/KeyboardShortcutsSection';
import { KnowledgeStoreSection } from './settings/KnowledgeStoreSection';
import { MessageContextSettings } from './settings/MessageContextSettings';
import { ModelPickerPreferencesRow } from './settings/ModelPickerPreferencesRow';
import { OpenAppearanceButton } from './settings/OpenAppearanceButton';
import { PairingSection } from './settings/PairingSection';
import { PermissionsSettings } from './settings/PermissionsSettings';
import { PluginVisibilitySection } from './settings/PluginVisibilitySection';
import { OwnMonitoringSection } from './settings/privacy/OwnMonitoringSection';
import {
  KeptOnDeviceSection,
  PrivacySection,
} from './settings/privacy/PrivacySection';
import {
  type UsageChoiceProps,
  UsageNumbersSection,
} from './settings/privacy/UsageNumbersSection';
import {
  buildProjectOverrideUpdate,
  effectiveOverrideValue,
  type ProjectOverrideDraft,
  pendingOverrideChanges,
  projectOverrideDelta,
  savedOverridesFor,
} from './settings/project-override-draft';
import { SettingsOverview } from './settings/SettingsOverview';
import { SettingsPageRow as PageRow } from './settings/SettingsPageRow';
import { SettingsSection as Section } from './settings/SettingsSection';
import {
  StationSettingFields,
  settingsStationAccess,
} from './settings/SettingsStationAccess';
import {
  AGENT_RUNS_KEYS,
  StationConfigSection,
} from './settings/StationConfigSection';
import { StationRoutesSection } from './settings/StationRoutesSection';
import { StationSettingsFailure } from './settings/StationSettingsFailure';
import { StorageReportPanel } from './settings/StorageReport';
import { SystemSection } from './settings/SystemSection';
import {
  formatSettingsMessage,
  localizedSettingsTargetLabel,
  matchingSettingsRows,
  OPERATOR_ONLY_SECTION_IDS,
  OPERATOR_PROOF_SECTION_IDS,
  SETTINGS_CATALOG,
  SETTINGS_SECTIONS,
  type SettingsNavGroup,
  settingsPlatformMessage,
  settingsRow,
  unavailableSettingsPlatform,
} from './settings/settings-catalog';
import {
  SETTINGS_PAGES,
  settingsPageBehind,
  settingsPageForSection,
  settingsSectionsForView,
} from './settings/settings-pages';
import { buildStationResetPlan } from './settings/station-reset';
import { TerminalHistoryUsage } from './settings/TerminalHistoryUsage';
import {
  buildSettingsExportPayload,
  getSettingsValidation,
  parseImportedSettingsFile,
} from './settings/utils';
import {
  NotificationsSection,
  VoiceFeaturesSection,
} from './settings/VoiceFeaturesSection';
import { WorkloadBudgetSettings } from './settings/WorkloadBudgetSettings';

const ALL_LEAF_SECTION_IDS = SETTINGS_SECTIONS.map(({ id }) => id);
const ALL_SETTINGS_VIEWS = [
  ...new Set([
    'overview',
    ...SETTINGS_PAGES.map(({ id }) => id),
    ...ALL_LEAF_SECTION_IDS,
  ]),
];

/**
 * How long a Settings save may stay in flight before the UI stops waiting.
 *
 * The browser SDK deliberately configures no default request deadline
 * (`packages/sdk/src/client/http.ts`) — only the CLI sets one — so a request
 * that never settles would otherwise leave `Save` disabled until reload. The
 * deadline does not cancel the write (it may still land); it releases the UI
 * and keeps the drafts so the user can retry.
 */
/**
 * #2436: the server's message when this device may not set the Station's
 * default approval mode to full access, or `undefined` for any other
 * failure.
 */
function fullAccessRefusal(reason: unknown): string | undefined {
  return reason instanceof Error &&
    (reason as { code?: unknown }).code ===
      APPROVAL_FULL_ACCESS_NOT_GRANTED_CODE
    ? reason.message
    : undefined;
}

export const SETTINGS_SAVE_DEADLINE_MS = 30_000;

export interface SettingsViewProps {
  onBack: () => void;
  onSaved?: () => void;
  onNavigate?: (view: NavigationView) => void;
}

class SharingDetailsChangedError extends Error {}

const accountsRow = settingsRow('local-accounts');
const loadLocalAccounts = () =>
  import('./settings/LocalAccountsSection').then(
    ({ LocalAccountsSection }) => ({
      default: LocalAccountsSection,
    }),
  );

const loadReplySignatureCustomization = () =>
  import('../components/chat/ReplySignatureCustomization');

function AppearanceSettings({
  matches,
}: {
  matches: ReturnType<typeof matchingSettingsRows> | null;
}) {
  const { isMobile } = usePlatformProfile();
  const locale = useLocale();
  const { hapticsEnabled, terminalScreenReader } = useDeviceSettings();
  const { setDeviceSetting } = useDeviceSettingsActions();
  return (
    <Section
      icon="◐"
      title="Appearance"
      id="section-appearance"
      matches={matches}
    >
      <LanguageSetting />
      <PageRow
        {...settingsRow('theme')}
        description="Choose colors, fonts and density in Appearance."
        control={
          <span className="settings__appearance-controls">
            <ThemeToggle />
            <OpenAppearanceButton section="theme" />
          </span>
        }
      />
      <PageRow
        {...settingsRow('text-size')}
        description="Scales text across Station."
        control={<TextSizeControl />}
      />
      {isMobile && (
        <PageRow
          {...settingsRow('haptic-feedback')}
          description="Vibrate while replies stream and when you copy, pair, or confirm a destructive action."
          control={
            <Toggle
              checked={hapticsEnabled}
              onChange={(checked) =>
                setDeviceSetting('hapticsEnabled', checked)
              }
              label={localizedSettingsTargetLabel('haptic-feedback', locale)}
            />
          }
        />
      )}
      <PageRow
        {...settingsRow('terminal-screen-reader')}
        description="Keep a text copy of each terminal for screen readers and announce new output."
        control={
          <Toggle
            checked={terminalScreenReader}
            onChange={(checked) =>
              setDeviceSetting('terminalScreenReader', checked)
            }
            label={localizedSettingsTargetLabel(
              'terminal-screen-reader',
              locale,
            )}
          />
        }
      />
      <PageRow
        {...settingsRow('accent-color')}
        description="Set the color of buttons, links and focus outlines."
        control={<OpenAppearanceButton section="accent" />}
      />
    </Section>
  );
}

/**
 * Settings that are a Project member's own and read nothing of the Station
 * owner's. Everything else in Settings is the owner's (RD-7).
 */
const MEMBER_SETTINGS_SECTION_IDS: ReadonlySet<string> = new Set([
  'appearance',
  'keyboard-shortcuts',
]);

export function SettingsView({ onBack, onSaved }: SettingsViewProps) {
  const { apiBase: currentApiBase } = useApiBase();
  const { observation } = useAuthorityPersistence();
  const previews = useFeaturePreviewsQuery();
  const overviewEnabled =
    previews.data?.some(
      ({ id, enabled }) => id === 'settings-overview' && enabled,
    ) === true;
  // The System sharing row renders only while its Feature Preview is on.
  const projectSharingSetting =
    previews.data?.some(
      ({ id, enabled }) => id === 'project-sharing-setting' && enabled,
    ) === true;
  const previewsPending = previews.data === undefined && previews.isPending;
  // Older hosts always report workload status but refuse writes while the
  // former preview is off. Drop this check when those hosts age out.
  const budgetEditorAvailable =
    previews.data?.every(
      ({ id, enabled }) => id !== 'workload-budget-settings' || enabled,
    ) === true;
  // Third-party history graduated to a setting. Only a host that serves it
  // lists the retired preview as graduated; an older one keeps its switch in
  // Feature previews instead.
  const externalHistorySettingServed =
    previews.data?.some(
      ({ id, graduated }) =>
        id === EXTERNAL_SESSION_HISTORY_PREVIEW && graduated === true,
    ) === true;
  const stationAccess = settingsStationAccess(observation);
  const stationReadOnly = stationAccess !== 'Owner';
  const StationFields = stationReadOnly ? 'fieldset' : 'section';
  const {
    config: configData,
    error: configError,
    retry: retryConfigRead,
    dataUpdatedAt: configUpdatedAt,
  } = useConfigSnapshot();
  const { updateConfig, isSaving } = useConfigActions();
  const invalidate = useInvalidateQuery();
  // #2144 slice 3. The project the page is showing settings FOR. It lives
  // OUTSIDE the Station draft on purpose: a project override is a different
  // document with a different write path, and folding it into `config` would
  // make one Save request carry two authorities' values.
  const [selectedProjectSlug, setSelectedProjectSlug] = useState<string | null>(
    null,
  );
  const [overrideDraft, setOverrideDraft] = useState<ProjectOverrideDraft>({});
  const {
    data: projects,
    error: projectsError,
    refetch: refetchProjects,
  } = useScopedProjectsQuery();
  const projectList: { slug: string; name?: string }[] = Array.isArray(projects)
    ? projects
    : [];
  const { data: selectedProject, dataUpdatedAt: projectReadAt } =
    useScopedProjectQuery(selectedProjectSlug ?? '', {
      enabled: Boolean(selectedProjectSlug),
      refetchOnMount: true,
    });
  // The PUT returns the saved Project. Use it only for the exact snapshot
  // we edited. A successful read may reuse the same object, so compare its
  // fetch generation too.
  const [confirmed, setConfirmed] = useState<{
    snapshot: ProjectConfig;
    readAt: number;
    overrides: ProjectSettingsOverrides;
  }>();
  const savedOverrides =
    confirmed &&
    confirmed.snapshot === selectedProject &&
    confirmed.readAt === projectReadAt
      ? confirmed.overrides
      : savedOverridesFor(selectedProjectSlug ? selectedProject : undefined);
  const updateProject = useUpdateProjectMutation();
  // Asking the SAME route for more provenance, not for different values: the
  // response body stays this Station's config and only the attribution gains
  // the project's scope (`GET /config/app?project=<slug>`, slice 2).
  // A reload restores the last provenance and marks it out of date before this
  // page mounts, so reread on mount: a setting stored elsewhere must appear.
  const { data: provenance } = useConfigProvenanceQuery(
    selectedProjectSlug ?? undefined,
    { refetchOnMount: true },
  );
  // The SAME route read WITHOUT a project, for the Station reset plan only.
  //
  // A scoped read replaces an overridden key's entry with the project's
  // (`{ source: 'file', scope: 'project' }`), which `buildStationResetPlan`
  // reads as an ordinary stored Station value. With a project selected that
  // made the dialog offer to clear a Station setting nobody had stored and
  // send `null` for it to the STATION document — a write against the wrong
  // authority, decided by which project happened to be selected. Reset is a
  // Station action and must read Station provenance, so it gets its own
  // query; React Query keys them apart (`['config','provenance', null]` vs
  // the slug) and dedupes the unscoped one with every other unscoped caller.
  const { data: stationProvenance } = useConfigProvenanceQuery(undefined, {
    refetchOnMount: true,
  });
  const {
    chatFontSize,
    chatReturnBehavior,
    featureSettings,
    developerToolsEnabled,
    // #2144 decision 2: these had a device-settings contract row and no
    // Settings row, so the in-chat gear was the only place to change them.
    chatDockAutoHide,
    closedPanelBar,
    dockSlotPlacement,
  } = useDeviceSettings();
  const { setDeviceSetting, resetDeviceSetting } = useDeviceSettingsActions();
  const platform = usePlatformProfile();
  const { isMobile, isDesktop } = platform;
  const stationName = useActiveStationName();
  const regionModel = useRegionModelOptional();
  const chatDockRegion = regionModel && chatRegion(regionModel.regions);
  const developerFeatures = useDeveloperFeatures();
  const stationRoutesEnabled = useStationRoutesPreview();
  const chatWorkspace = useChatWorkspacePreview().enabled;
  // #2144 slice 6 item D. The same query the disclosure card reads; React
  // Query dedupes on its key so there is one request, not two answers.
  const telemetryDisclosure = useUsageSharing();
  const telemetryStatus = useTelemetryStatus();
  const [telemetryConsentRevision, setTelemetryConsentRevision] = useState<
    string | null
  >(null);
  const [telemetryConsentPublishers, setTelemetryConsentPublishers] = useState<
    UsageReceiver[]
  >([]);
  const [telemetryConsentAuthor, setTelemetryConsentAuthor] =
    useState<string>();
  const locale = useLocale();

  const [config, setConfig] = useState<AppConfig>(
    (configData as AppConfig) || {},
  );
  const [savedConfig, setSavedConfig] = useState<AppConfig>(
    (configData as AppConfig) || {},
  );
  const [isSplitSaving, setIsSplitSaving] = useState(false);
  const saveInFlightRef = useRef(false);
  // When each key was last written from this form, so a server snapshot can be
  // compared against our own writes key by key rather than wholesale.
  const savedAtRef = useRef<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [saveTries, setSaveTries] = useState(0);
  const diagnosticsBundle = useMutation({
    mutationFn: async () => {
      const response = await authenticatedFetch(
        `${currentApiBase}/api/diagnostics/bundle`,
      );
      if (!response.ok) {
        throw new Error('The diagnostics bundle could not be generated.');
      }
      return response.blob();
    },
    onSuccess: downloadDiagnosticsBundle,
  });
  const [showResetModal, setShowResetModal] = useState(false);
  const [customizeReplySignature, setCustomizeReplySignature] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightAnnouncement, setHighlightAnnouncement] = useState('');
  const { activeSection, hrefForSection, navigateToSection } =
    useSectionNavigation(
      ALL_SETTINGS_VIEWS,
      overviewEnabled ? 'overview' : 'general',
      {
        queryKey: 'view',
        legacyQueryKey: 'section',
        clearHighlightOnNavigate: true,
      },
    );
  // Keyed on the objects: a search key or an unrelated state write
  // re-renders the page without serializing either config again.
  const configJson = useMemo(() => JSON.stringify(config), [config]);
  const baselineJson = useMemo(
    () => JSON.stringify(savedConfig),
    [savedConfig],
  );
  const hasChanges =
    configJson !== baselineJson || telemetryConsentRevision !== null;
  const overrideDelta = projectOverrideDelta(overrideDraft, savedOverrides);
  const overrideDirty = Object.keys(overrideDelta).length > 0;
  // ONE guard over both drafts. Two guards would ask twice for a single
  // navigation and let either one discard while the other still holds an
  // unsaved edit.
  const { guard, DiscardModal } = useUnsavedGuard(hasChanges || overrideDirty);
  const selectProject = (slug: string | null) => {
    guard(() => {
      setConfig(savedConfig);
      setTelemetryConsentRevision(null);
      setOverrideDraft({});
      setSelectedProjectSlug(slug);
    });
  };
  const projectOverride = selectedProjectSlug
    ? {
        name:
          projectList.find((entry) => entry.slug === selectedProjectSlug)
            ?.name ?? selectedProjectSlug,
        values: Object.fromEntries(
          PROJECT_OVERRIDABLE_APP_SETTING_KEYS.map((key) => [
            key,
            effectiveOverrideValue(key, overrideDraft, savedOverrides),
          ]),
        ),
        // The set the SAVE will change, which is neither the raw draft nor
        // the delta: a draft entry equal to the stored value is not a change
        // at all, and the delta is too NARROW because the model pair is
        // written whole — resetting one half drops the other. Both rules live
        // in `pendingOverrideChanges`, which reads the request body itself.
        pending: pendingOverrideChanges(overrideDraft, savedOverrides),
        onChange: (key: ProjectOverridableAppSettingKey, value: unknown) =>
          setOverrideDraft((current) => ({ ...current, [key]: value })),
        // `null`, not a delete: the route reads `null` as "drop this
        // override", and removing the key from the draft would only mean
        // "never touched", which saves nothing.
        onReset: (key: ProjectOverridableAppSettingKey) =>
          setOverrideDraft((current) => ({ ...current, [key]: null })),
      }
    : undefined;
  const highlightNotice = highlightAnnouncement ? (
    <div
      className="settings__highlight-notice"
      role="status"
      aria-atomic="true"
    >
      {highlightAnnouncement}
    </div>
  ) : null;
  const showRegion = true;
  // #2067: the operator fact, from the query the plugin-visibility section
  // already makes. React Query dedupes it, so this is the SAME request rather
  // than a second one — and it is what stops the Settings search offering a
  // collaborator a jump to a section the server will refuse to populate.
  // `isOperator` false until the directory resolves is the fail-closed
  // direction, and matches the section, which renders nothing until then.
  // Only a SUCCESSFUL read is proof: after a refresh fails (a refusal or a
  // server error) the query keeps the data of the last success, so `data`
  // alone would go on showing what the server has just stopped vouching for.
  const pluginVisibilityDirectory = usePluginVisibilityQuery();
  // The config read can lose the refusal details. The Project list and
  // operator check also carry Station's advice for this device.
  const accountRefusal = [
    projectsError,
    configError,
    pluginVisibilityDirectory.error,
  ].find(isAccountIdentityConflict);
  const isOperator = pluginVisibilityDirectory.isSuccess;
  // What the PAGE may select is not the same question as `isOperator`: it
  // mirrors what `PluginVisibilitySection` itself renders. The section draws
  // nothing while pending and nothing on the server's refusal, but on any
  // OTHER failure it draws its own error with a Retry — the only way an
  // operator whose one request failed (the query does not retry) gets back.
  // Gating on `data` alone filtered that operator out into a blank body with
  // no error and no Retry (#2182 delta review). So a settled non-forbidden
  // error still selects the section; a refusal and the pending interval do
  // not.
  const operatorSectionsSelectable =
    isOperator ||
    (pluginVisibilityDirectory.isError &&
      !isPluginVisibilityForbidden(pluginVisibilityDirectory.error));
  // Keyed on the CONDITIONAL, not on one section id: a second
  // operator-conditional section would otherwise leak the day somebody adds
  // it.
  // A section that does not own the operator read needs that read to have
  // answered: a refusal and a failed read both leave it hidden, and the Retry
  // stays on the section that owns the failing request.
  // RD-7: a Project member sees only the sections that are theirs alone;
  // the Station's settings are its owner's.
  const operatorMayView = (section: string) =>
    stationAccess === 'Member'
      ? MEMBER_SETTINGS_SECTION_IDS.has(section)
      : OPERATOR_PROOF_SECTION_IDS.has(section)
        ? isOperator
        : operatorSectionsSelectable || !OPERATOR_ONLY_SECTION_IDS.has(section);
  const results = searchQuery.trim()
    ? matchingSettingsRows(searchQuery, {
        text: locale.text,
        isOperator,
        developerToolsEnabled,
        experimentalTrustEnabled: developerFeatures.trust,
        experimentalStationRoutesEnabled: stationRoutesEnabled,
        chatWorkspaceEnabled: chatWorkspace,
        projectSharingSettingEnabled: projectSharingSetting,
      })
    : null;
  const matches =
    results?.filter((entry) => !unavailableSettingsPlatform(entry, platform)) ??
    null;
  const findDiffControls =
    /^(?:diff(?: view)?(?: style| line wrap)?|wrap(?:(?: long)? lines)?|line wrap|unified|split(?: view)?|side by side|changed files)$/i.test(
      searchQuery.trim(),
    );
  const singleResult = results?.length === 1 ? results[0] : undefined;
  const requiredPlatform =
    singleResult && unavailableSettingsPlatform(singleResult, platform);
  const visibleSections = new Set(
    matches
      ? matches.map((entry) => entry.section)
      : activeSection === 'overview'
        ? ALL_LEAF_SECTION_IDS.filter(operatorMayView)
        : settingsSectionsForView(activeSection).filter(operatorMayView),
  );
  const sectionVisible = (section: string) =>
    visibleSections.has(section as never);
  /** Whether the current view selects any section in this scope group. */
  const groupVisible = (group: SettingsNavGroup) =>
    SETTINGS_SECTIONS.some(
      (section) => section.group === group && sectionVisible(section.id),
    );

  const [highlightRequest, setHighlightRequest] = useState(() => ({
    id: new URLSearchParams(window.location.search).get('highlight'),
    nonce: 0,
  }));

  // NavigationStore dispatches popstate for both browser navigation and an
  // in-app same-route query navigation. Keep a separate request state so a
  // second palette selection for the same mounted Settings view is still a
  // new reveal, rather than an ignored equal active-section state update.
  useEffect(() => {
    const syncHighlight = () =>
      setHighlightRequest((previous) => ({
        id: new URLSearchParams(window.location.search).get('highlight'),
        nonce: previous.nonce + 1,
      }));
    window.addEventListener('popstate', syncHighlight);
    return () => window.removeEventListener('popstate', syncHighlight);
  }, []);

  useEffect(() => {
    const highlight = highlightRequest.id;
    const entry = SETTINGS_CATALOG.find(
      (candidate) => candidate.id === highlight,
    );
    // Wait for the previews answer before calling a preview row unavailable.
    if (entry?.conditional === 'project-sharing-setting' && previewsPending)
      return;
    if (
      !highlight ||
      !entry ||
      (entry.conditional === 'chat-workspace' && !chatWorkspace) ||
      (entry.id === 'closed-panel-bar' && isMobile) ||
      (entry.conditional === 'project-sharing-setting' &&
        !projectSharingSetting)
    ) {
      if (highlight) {
        const url = new URL(window.location.href);
        url.searchParams.delete('highlight');
        window.history.replaceState(window.history.state, '', url);
        setHighlightAnnouncement(
          formatSettingsMessage('targetUnavailable', locale),
        );
      }
      return;
    }
    if (
      (entry.conditional === 'developer' && !developerToolsEnabled) ||
      (entry.conditional === 'experimental-trust' &&
        !developerFeatures.trust) ||
      (entry.conditional === 'experimental-station-routes' &&
        !stationRoutesEnabled)
    ) {
      setHighlightAnnouncement(
        'This experimental tool is off. Enable it in Advanced → Developer tools.',
      );
      const url = new URL(window.location.href);
      url.searchParams.delete('highlight');
      window.history.replaceState(window.history.state, '', url);
      return;
    }
    const required = unavailableSettingsPlatform(entry, {
      isMobile,
      isDesktop,
    });
    if (required) {
      const url = new URL(window.location.href);
      url.searchParams.delete('highlight');
      window.history.replaceState(window.history.state, '', url);
      setHighlightAnnouncement(
        settingsPlatformMessage(entry.id, required, locale),
      );
      return;
    }
    // A target owns its section. Clear only the local search filter (drafts
    // stay untouched) and heal a mismatched view before waiting for its row.
    setSearchQuery('');
    const requestedView = new URLSearchParams(window.location.search).get(
      'view',
    );
    if (requestedView !== entry.section) {
      const url = new URL(window.location.href);
      url.searchParams.set('view', entry.section);
      window.history.replaceState(window.history.state, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
    let observer: MutationObserver | undefined;
    let timer: number | undefined;
    let pulseTimer: number | undefined;
    let pulsedTarget: HTMLElement | undefined;
    let done = false;
    const focusOwner = document.activeElement;
    const focusTarget = (target: HTMLElement) => {
      // Leaf controls are preferred when they are editable. Buttons are
      // intentionally excluded: a deep link must not choose a destructive or
      // otherwise surprising action merely because it is first in a row.
      const control = [
        ...target.querySelectorAll<HTMLElement>(
          'input:not([type=radio]):enabled, input:checked:enabled, select:enabled, textarea:enabled, [contenteditable="true"]',
        ),
      ].find(
        (candidate) =>
          !candidate.hidden &&
          candidate.getAttribute('aria-hidden') !== 'true' &&
          !(
            candidate instanceof HTMLInputElement && candidate.type === 'hidden'
          ),
      );
      const destination = control ?? target;
      destination.focus({ preventScroll: true });
      // Browsers may reject a focus target that has become hidden/disabled
      // during the reveal. The labeled catalog row is always the safe fallback.
      if (document.activeElement !== destination) {
        target.focus({ preventScroll: true });
      }
    };
    const reveal = () => {
      const target = document.getElementById(highlight);
      if (!target || done) return false;
      done = true;
      // Several Settings rows still live inside a closed <details> (keyboard
      // shortcuts, update technical detail, host environment). A deep link
      // owns revealing the declared target, not an arbitrary first button
      // inside the section. (Defaults no longer needs this: its fields render
      // directly.)
      target.closest('details')?.setAttribute('open', '');
      target.scrollIntoView?.({
        block: 'center',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
      // Delayed mount must not pull focus away from a person who began typing
      // somewhere else. Closing the palette can restore focus to any
      // surviving ancestor of the row while navigation finishes.
      if (
        document.activeElement === focusOwner ||
        document.activeElement?.contains(target)
      ) {
        focusTarget(target);
      }
      setHighlightAnnouncement(
        formatSettingsMessage('revealed', locale, {
          target: localizedSettingsTargetLabel(entry.id, locale),
        }),
      );
      target.classList.add('settings__highlight-pulse');
      pulsedTarget = target;
      pulseTimer = window.setTimeout(
        () => target.classList.remove('settings__highlight-pulse'),
        1400,
      );
      const url = new URL(window.location.href);
      url.searchParams.delete('highlight');
      window.history.replaceState(window.history.state, '', url);
      observer?.disconnect();
      if (timer !== undefined) window.clearTimeout(timer);
      return true;
    };
    // Take focus before the closing palette restores its opener when the
    // requested row is already mounted. Observe late rows after navigation.
    const start = () => {
      if (reveal()) return;
      observer = new MutationObserver(() => reveal());
      observer.observe(document.body, { childList: true, subtree: true });
      timer = window.setTimeout(() => {
        observer?.disconnect();
        if (done) return;
        done = true;
        const url = new URL(window.location.href);
        url.searchParams.delete('highlight');
        window.history.replaceState(window.history.state, '', url);
        setHighlightAnnouncement(
          formatSettingsMessage('targetTimedOut', locale),
        );
      }, 5_000);
    };
    const cancelStartup = initialStartupIsActive()
      ? afterInitialStartup(start)
      : start();
    return () => {
      cancelStartup?.();
      observer?.disconnect();
      if (timer !== undefined) window.clearTimeout(timer);
      if (pulseTimer !== undefined) window.clearTimeout(pulseTimer);
      pulsedTarget?.classList.remove('settings__highlight-pulse');
    };
  }, [
    highlightRequest,
    isMobile,
    isDesktop,
    locale,
    developerToolsEnabled,
    developerFeatures.trust,
    stationRoutesEnabled,
    chatWorkspace,
    previewsPending,
    projectSharingSetting,
  ]);

  // Reconciling the server snapshot with the form is a question about *time*,
  // not about values: a just-invalidated query can still hold the pre-save
  // payload, and a value comparison cannot tell that apart from the server
  // genuinely changing away and back. React Query's `dataUpdatedAt` is the
  // fetch generation — it advances on every successful fetch even when the
  // payload is identical — so it answers both.
  //
  // A snapshot is adopted only while the form is clean; one that arrives while
  // the user has unsaved drafts is *remembered*, not consumed, and adopted the
  // moment the form becomes clean. Keys this form wrote after that snapshot was
  // fetched keep the local value (the snapshot predates the write); every other
  // key takes server truth, so an external edit is never hidden.
  const adoptedUpdatedAtRef = useRef(configUpdatedAt);
  const unadoptedSnapshotRef = useRef<{
    config: AppConfig;
    updatedAt: number;
  } | null>(null);
  useEffect(() => {
    if (configData && configUpdatedAt > adoptedUpdatedAtRef.current) {
      unadoptedSnapshotRef.current = {
        config: configData as AppConfig,
        updatedAt: configUpdatedAt,
      };
    }
    const snapshot = unadoptedSnapshotRef.current;
    if (!snapshot) return;
    if (configJson !== baselineJson || telemetryConsentRevision) return;

    const localWrites: Record<string, unknown> = {};
    for (const [key, writtenAt] of Object.entries(savedAtRef.current)) {
      if (writtenAt > snapshot.updatedAt) {
        localWrites[key] = (savedConfig as Record<string, unknown>)[key];
      } else {
        delete savedAtRef.current[key];
      }
    }
    const merged = { ...snapshot.config, ...localWrites } as AppConfig;

    adoptedUpdatedAtRef.current = snapshot.updatedAt;
    unadoptedSnapshotRef.current = null;
    setConfig(merged);
    setSavedConfig(merged);
  }, [
    baselineJson,
    configData,
    configJson,
    configUpdatedAt,
    savedConfig,
    telemetryConsentRevision,
  ]);

  useCloseShortcut(onBack);

  const {
    errors: validationErrors,
    warnings: validationWarnings,
    isValid: stationConfigValid,
  } = getSettingsValidation(config);
  const projectModelIncomplete =
    !!selectedProjectSlug &&
    typeof projectOverride?.values.defaultLLMProvider === 'string' &&
    !!projectOverride.values.defaultLLMProvider &&
    (typeof projectOverride.values.defaultModel !== 'string' ||
      !projectOverride.values.defaultModel.trim());
  const isValid = stationConfigValid && !projectModelIncomplete;

  const exportSettings = () => {
    const payload = buildSettingsExportPayload(config);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'station-settings.json';
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const importSettings = async (file: File) => {
    try {
      const { serverConfig, droppedDeviceKeys } =
        await parseImportedSettingsFile(file);
      setTelemetryConsentRevision(null);
      setConfig({ ...config, ...serverConfig });
      // archive#settings-revamp: an invalid device
      // value is dropped (not silently merged, not a hard failure) — surface
      // that it happened rather than absorbing it without a trace.
      setError(
        droppedDeviceKeys.length > 0
          ? `Imported, but ${droppedDeviceKeys.length} device setting${droppedDeviceKeys.length === 1 ? '' : 's'} had an invalid value and kept its current value instead.`
          : null,
      );
    } catch (err) {
      setError(
        err instanceof DeviceSettingsImportVersionError
          ? err.message
          : 'Invalid settings file',
      );
    }
  };

  /** What the person has just read about Detailed is what Save confirms. */
  const adoptDetailedShown = () => {
    setTelemetryConsentRevision(
      telemetryDisclosure.data?.inventoryRevision ?? null,
    );
    setTelemetryConsentAuthor(
      telemetryDisclosure.data?.authorDisclosure?.destination,
    );
  };
  const saveConfig = async () => {
    if (stationReadOnly) return;
    if (!isValid || saveInFlightRef.current) return;
    const changed = Object.fromEntries(
      Object.keys({ ...savedConfig, ...config })
        .filter(
          (key) =>
            (savedConfig as Record<string, unknown>)[key] !==
            (config as Record<string, unknown>)[key],
        )
        .map((key) => {
          const value = (config as Record<string, unknown>)[key];
          // Region's empty input inherits; null is the route's clear signal.
          return [key, key === 'region' && value === '' ? null : value];
        }),
    ) as Partial<AppConfig>;
    // The server merges publishers independently. Do not replay an untouched
    // publisher from a draft that predates a withdrawal on another device.
    const savedTelemetryChoices: TelemetryTierChoices | undefined =
      savedConfig.telemetryTier;
    if (changed.telemetryTier) {
      changed.telemetryTier = Object.fromEntries(
        Object.entries(changed.telemetryTier).filter(
          ([publisher, tier]) =>
            tier !== savedTelemetryChoices?.[publisher as TelemetryPublisherId],
        ),
      );
      if (Object.keys(changed.telemetryTier).length === 0)
        delete changed.telemetryTier;
    }
    if (telemetryConsentRevision) {
      for (const id of telemetryConsentPublishers) {
        if (config.telemetryTier?.[id] === 'full')
          changed.telemetryTier = { ...changed.telemetryTier, [id]: 'full' };
      }
    }
    const { logLevel, ...plainChanges } = changed;
    const dntAtSave = telemetryStatus.data?.publishers;
    const savedPlain: Partial<AppConfig> = {};
    const savedTiers: TelemetryTierChoices = {};
    const plainWrite =
      Object.keys(plainChanges).length > 0
        ? (async () => {
            const { telemetryTier, ...other } = plainChanges;
            try {
              if (
                telemetryConsentRevision !== null &&
                Object.entries(telemetryTier ?? {}).some(
                  ([id, tier]) =>
                    tier === 'full' &&
                    dntAtSave?.[id as TelemetryPublisherId]?.reason !== 'DNT',
                )
              ) {
                const data = telemetryDisclosure.data;
                if (
                  !data ||
                  data.inventoryRevision !== telemetryConsentRevision
                ) {
                  adoptDetailedShown();
                  throw new SharingDetailsChangedError();
                }
                const author = data.authorDisclosure;
                if (
                  telemetryConsentPublishers.includes('kontour') &&
                  telemetryTier?.kontour === 'full' &&
                  dntAtSave?.kontour?.reason !== 'DNT' &&
                  telemetryStatus.data?.authorEndpoint &&
                  (!author ||
                    author.inventoryRevision !== telemetryConsentRevision ||
                    author.destination !== telemetryConsentAuthor ||
                    author.destination !== telemetryStatus.data.authorEndpoint)
                ) {
                  adoptDetailedShown();
                  throw new SharingDetailsChangedError();
                }
                for (const publisher of ['kontour', 'operator'] as const) {
                  if (
                    !telemetryConsentPublishers.includes(publisher) ||
                    telemetryTier?.[publisher] !== 'full' ||
                    dntAtSave?.[publisher]?.reason === 'DNT'
                  )
                    continue;
                  if (
                    publisher === 'kontour' &&
                    !telemetryStatus.data?.authorEndpoint
                  )
                    continue;
                  const response = await authenticatedFetch(
                    `${currentApiBase}/api/usage-telemetry/disclosure/acknowledgements`,
                    {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({
                        acknowledgementProtocol:
                          PRODUCT_TELEMETRY_ACKNOWLEDGEMENT_PROTOCOL,
                        inventoryRevision: telemetryConsentRevision,
                        ...(publisher === 'kontour'
                          ? { publisher, destination: author!.destination }
                          : {}),
                      }),
                    },
                  );
                  if (!response.ok) {
                    void invalidate(['usage-telemetry-disclosure']);
                    throw new Error(
                      'Your choice could not be saved. Read what Detailed sends again, then select Save.',
                    );
                  }
                }
              }
              for (const [id, tier] of Object.entries(telemetryTier ?? {})) {
                const publisher = id as TelemetryPublisherId;
                const result = await updateConfig({
                  telemetryTier: { [publisher]: tier },
                });
                if (
                  result?.ignoredKeys?.some(
                    (entry) => entry.key === 'telemetryTier',
                  )
                )
                  throw new Error('The telemetry tier was refused.');
                savedTiers[publisher] = tier;
                if (
                  (publisher === 'operator' || publisher === 'kontour') &&
                  tier === 'full'
                )
                  setTelemetryConsentRevision(null);
                savedPlain.telemetryTier = {
                  ...savedTelemetryChoices,
                  ...savedTiers,
                };
              }
              if (Object.keys(other).length) {
                await updateConfig(other);
                Object.assign(
                  savedPlain,
                  Object.fromEntries(
                    Object.keys(other).map((key) => [
                      key,
                      (config as Record<string, unknown>)[key],
                    ]),
                  ),
                );
              }
            } finally {
              // An address or a key decides who gets something as well.
              if (
                telemetryTier ||
                'productTelemetryEndpoint' in other ||
                'productTelemetryKeyRef' in other ||
                'otelTelemetryEndpoint' in other ||
                'otelTelemetryKeyRef' in other
              ) {
                void invalidate(['telemetry-status']);
                void invalidate(['usage-telemetry-disclosure']);
                void invalidate(['telemetry-delivery']);
                void invalidate(['telemetry-outbox']);
              }
            }
          })()
        : undefined;
    const logLevelWrite =
      logLevel !== undefined
        ? updateAppLogLevel(currentApiBase, logLevel)
        : undefined;
    // #2144 slice 3: the project's own document, written by its own route.
    // A third independent write rather than a third key in the config PUT —
    // `PUT /api/projects/:slug` is what accepts `null` as "drop this
    // override", and the Station config route has no way to express that.
    // `selectedProject !== undefined` is a real precondition, not a
    // convenience: `savedOverrides` is derived from that record, so an
    // in-flight or failed read presents as "this project overrides nothing"
    // — and `buildProjectOverrideUpdate` would then see a half-pair and null
    // BOTH model fields on a project that had set them.
    // Pinned once: the whole settle path below refers to the project this
    // save was for, not to whatever the selector holds by the time it lands.
    const overrideTarget =
      selectedProjectSlug && overrideDirty && selectedProject !== undefined
        ? {
            slug: selectedProjectSlug,
            snapshot: selectedProject,
            readAt: projectReadAt,
          }
        : undefined;
    const overrideWrite = overrideTarget
      ? updateProject.mutateAsync({
          slug: overrideTarget.slug,
          ...buildProjectOverrideUpdate(overrideDelta, savedOverrides),
        })
      : undefined;
    if (!plainWrite && !logLevelWrite && !overrideWrite) return;

    saveInFlightRef.current = true;
    setIsSplitSaving(true);
    setSaveTries((count) => (error ? count + 1 : 1));
    setError(null);
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const settled = await Promise.race([
        Promise.allSettled([
          plainWrite ?? Promise.resolve(),
          logLevelWrite ?? Promise.resolve(),
          overrideWrite ?? Promise.resolve(),
        ]),
        new Promise<'deadline'>((resolve) => {
          deadlineTimer = setTimeout(
            () => resolve('deadline'),
            SETTINGS_SAVE_DEADLINE_MS,
          );
        }),
      ]);
      if (settled === 'deadline') {
        setError(
          'Save timed out — Station did not answer. Your changes are kept here until you retry; they may not be saved.',
        );
        return;
      }
      const [plainOutcome, logLevelOutcome, overrideOutcome] = settled;
      const plainFailed =
        plainWrite !== undefined && plainOutcome.status === 'rejected';
      const logLevelFailed =
        logLevelWrite !== undefined && logLevelOutcome.status === 'rejected';
      const hasSaved =
        Object.keys(savedPlain).length > 0 ||
        (logLevelWrite !== undefined && logLevelOutcome.status === 'fulfilled');
      if (hasSaved) {
        // Preserve draft spelling until readback, including '' for cleared Region.
        const written = {
          ...savedPlain,
          ...(logLevelWrite &&
          logLevelOutcome.status === 'fulfilled' &&
          logLevelOutcome.value
            ? { logLevel: logLevelOutcome.value.value }
            : {}),
        };
        // Stamp each written key so a server snapshot fetched *before* this
        // write cannot silently roll it back, while one fetched after it still
        // wins — see the reconciliation effect above.
        const writtenAt = Date.now();
        for (const key of Object.keys(written)) {
          savedAtRef.current[key] = writtenAt;
        }
        setSavedConfig((current) => ({ ...current, ...written }));
        invalidate(['config']);
        onSaved?.();
      }
      if (overrideTarget && overrideOutcome.status === 'fulfilled') {
        const saved: ProjectConfig = overrideOutcome.value;
        setConfirmed({
          snapshot: overrideTarget.snapshot,
          readAt: overrideTarget.readAt,
          overrides: savedOverridesFor(saved),
        });
        // An edit made during the request belongs to the next save.
        setOverrideDraft((current) => {
          const remaining = { ...current };
          for (const key of PROJECT_OVERRIDABLE_APP_SETTING_KEYS) {
            if (remaining[key] === overrideDraft[key]) delete remaining[key];
          }
          return remaining;
        });
        void invalidate(['config', 'provenance', overrideTarget.slug]);
      }
      const overrideFailed =
        overrideWrite !== undefined && overrideOutcome.status === 'rejected';
      const stationMessage =
        plainFailed && logLevelFailed
          ? hasSaved
            ? 'Some settings were saved. Log Level and other unsaved changes are kept here until you retry.'
            : 'Log Level and other settings could not be saved. Your changes are kept here until you retry.'
          : logLevelFailed
            ? hasSaved
              ? 'Log Level could not be saved. Other settings were saved; your Log Level change is kept here until you retry.'
              : 'Log Level could not be saved. Your change is kept here until you retry.'
            : plainFailed
              ? plainOutcome.reason instanceof SharingDetailsChangedError
                ? 'What Detailed sends has changed. Read it again, then select Save. Your changes are kept here.'
                : plainOutcome.reason instanceof StationReadOnlyError
                  ? hasSaved
                    ? 'Some settings were saved before Station became unreachable. Unsaved changes are kept here until you retry.'
                    : 'Save failed — Station is unreachable. Your changes are kept here until you retry; they are not saved yet.'
                  : fullAccessRefusal(plainOutcome.reason)
                    ? // #2436: a retry would be refused again; say why instead.
                      `${fullAccessRefusal(plainOutcome.reason)} ${hasSaved ? 'Some settings were saved. Unsaved changes are kept here.' : 'Nothing in this save was stored.'} Choose a stricter default approval mode to save your other changes.`
                    : hasSaved
                      ? 'Some settings were saved. Unsaved changes are kept here until you retry.'
                      : 'Some settings could not be saved. Your changes are kept here until you retry.'
              : null;
      const messages = [
        stationMessage,
        overrideFailed
          ? "This project's overrides could not be saved. Your changes to them are kept here until you retry."
          : null,
      ].filter((message): message is string => message !== null);
      if (messages.length > 0) setError(messages.join(' '));
    } finally {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      saveInFlightRef.current = false;
      setIsSplitSaving(false);
    }
  };

  // What a reset would actually do, recomputed from the provenance the page
  // already holds: only a `source: 'file'` key is stored, and only a stored
  // key changes when it is cleared. The dialog names these, and an empty plan
  // is a disabled confirm rather than a request that silently does nothing.
  const resetPlan = buildStationResetPlan(stationProvenance);

  const resetToDefaults = async () => {
    setShowResetModal(false);
    if (stationReadOnly || resetPlan.keys.length === 0) return;
    try {
      setError(null);
      const result = await updateConfig(resetPlan.delta);
      const ignoredKeys = result?.ignoredKeys ?? [];
      // A key the server declined comes back on a 2xx. Absorbing it here is
      // exactly the failure this whole item exists to remove.
      setError(
        ignoredKeys.length > 0
          ? `Station did not clear ${ignoredKeys
              .map((entry) => entry.key)
              .join(', ')}. Every other setting listed was reset.`
          : null,
      );
      invalidate(['config']);
      onSaved?.();
    } catch (err: any) {
      // `updateAppConfig` throws the route's joined violation messages, so a
      // refusal names the keys instead of disappearing.
      setError(describeStationFailure(err).body);
    }
  };

  const showOverview =
    overviewEnabled &&
    activeSection === 'overview' &&
    !searchQuery.trim() &&
    !highlightRequest.id;
  const renderAccountNotice = (variant?: 'compact') =>
    accountRefusal == null ? null : (
      <AccountIdentityConflict
        apiBase={currentApiBase}
        cause={accountRefusal}
        variant={variant}
        onRecovered={() => {
          retryConfigRead();
          void refetchProjects();
          void pluginVisibilityDirectory.refetch();
        }}
      />
    );

  // Reuse the same filter input across Overview, loading, and results.
  const renderSettingsFrame = (body: ReactNode, controls?: ReactNode) => (
    <>
      <div
        className={`settings${hasChanges || overrideDirty ? ' settings--unsaved' : ''}`}
      >
        {highlightNotice}
        <div className="section-nav-rail">
          <SettingsSectionNav
            overviewEnabled={overviewEnabled}
            searchRef={searchRef}
            searchQuery={searchQuery}
            onSearchChange={(query) => {
              setHighlightAnnouncement('');
              setSearchQuery(query);
            }}
            activeSection={activeSection}
            hrefForSection={hrefForSection}
            navigateToSection={navigateToSection}
          />
          <div
            className="section-nav-rail__body"
            id={
              !ALL_LEAF_SECTION_IDS.includes(activeSection as never)
                ? `section-${activeSection}`
                : undefined
            }
            tabIndex={-1}
          >
            {showOverview && renderAccountNotice()}
            {isDesktop &&
              !showOverview &&
              !searchQuery.trim() &&
              (activeSection === 'general' || activeSection === 'overview') && (
                <DesktopSetupAction />
              )}
            <Suspense
              fallback={
                <SkeletonBlock count={3} label="Loading settings section" />
              }
            >
              {body}
            </Suspense>
          </div>
        </div>
      </div>
      {controls}
      <DiscardModal />
    </>
  );

  // A failed Station settings read hides only the settings the Station
  // owns. This device's settings live here and stay usable offline.
  const stationSettingsUnavailable =
    accountRefusal != null || (!configData && Boolean(configError));
  if ((!configData && !stationSettingsUnavailable) || showOverview) {
    return renderSettingsFrame(
      showOverview ? (
        <SettingsOverview
          access={stationAccess}
          hrefForSection={hrefForSection}
        />
      ) : (
        <SkeletonBlock
          count={3}
          className="settings__skeleton"
          label="Loading settings"
        />
      ),
    );
  }
  const stationGroupVisible = (group: SettingsNavGroup) =>
    !stationSettingsUnavailable && groupVisible(group);
  const stationSectionVisible = (section: string) =>
    !stationSettingsUnavailable && sectionVisible(section);
  // A member can land on General with every row filtered out when
  // Overview is off. A search with no matches has its own empty state.
  const accountHidesPage =
    accountRefusal != null && !searchQuery.trim() && visibleSections.size === 0;
  const stationSettingsHidden =
    stationSettingsUnavailable &&
    [...visibleSections].some((section) =>
      SETTINGS_SECTIONS.some(
        (entry) =>
          entry.id === section &&
          (entry.group !== 'you' || section === 'account-preferences'),
      ),
    );

  const usageChoice: UsageChoiceProps = {
    status: telemetryStatus.data,
    statusFailed: telemetryStatus.isError,
    config,
    savedConfig,
    authority: usageSharingChoiceAuthority(telemetryDisclosure),
    onAuthorityRetry: () => {
      void invalidate(['usage-telemetry-disclosure']);
      void invalidate(['telemetry-status']);
    },
    disclosure: telemetryDisclosure.data,
    readOnly: stationReadOnly,
    detailedReviewed:
      telemetryConsentRevision === null ? [] : telemetryConsentPublishers,
    onDetailedIntent: (receiver) => {
      const revision = telemetryDisclosure.data?.inventoryRevision ?? null;
      const author = telemetryDisclosure.data?.authorDisclosure?.destination;
      setTelemetryConsentPublishers((current) =>
        telemetryConsentRevision === revision &&
        telemetryConsentAuthor === author
          ? [...new Set([...current, receiver])]
          : [receiver],
      );
      adoptDetailedShown();
    },
    onChange: (next) => {
      if (
        next.telemetryTier?.operator !== 'full' &&
        next.telemetryTier?.kontour !== 'full'
      )
        setTelemetryConsentRevision(null);
      setConfig(next);
    },
  };
  const pageBehind = searchQuery.trim()
    ? undefined
    : settingsPageBehind(activeSection);

  return renderSettingsFrame(
    <>
      {pageBehind && (
        <InlineLink
          to={hrefForSection(pageBehind.id)}
          className="settings__back"
        >
          <ArrowLeftGlyph /> {locale.text(pageBehind.title)}
        </InlineLink>
      )}
      {(stationSettingsHidden || accountHidesPage) &&
        (renderAccountNotice() ?? (
          <StationSettingsFailure
            title="Unable to load settings"
            error={configError}
            onRetry={retryConfigRead}
          />
        ))}
      {findDiffControls && (
        <LastingState>
          <p role="status" className="settings__section-note">
            Open a diff and choose Split view or Wrap lines in its toolbar or
            menu.
          </p>
        </LastingState>
      )}
      {!findDiffControls &&
        searchQuery.trim() &&
        visibleSections.size === 0 && (
          <div role="status">
            <FilteredEmpty
              query={searchQuery}
              title={
                singleResult
                  ? locale.text(singleResult.title)
                  : `No settings match “${searchQuery.trim()}”.`
              }
              description={
                singleResult && requiredPlatform
                  ? settingsPlatformMessage(
                      singleResult.id,
                      requiredPlatform,
                      locale,
                    )
                  : undefined
              }
              clearLabel="Clear search"
              onClear={() => {
                setSearchQuery('');
                searchRef.current?.focus();
              }}
            />
          </div>
        )}
      {stationReadOnly &&
        (stationGroupVisible('this-station') ||
          stationGroupVisible('control') ||
          stationGroupVisible('knowledge')) && (
          <PageCallout
            calloutId="station-settings-read-only"
            ariaLabel="Read-only Station settings"
          >
            {stationAccess === 'Member'
              ? 'Members can view Station settings. Owners can change them.'
              : 'Station settings are read-only while access is unverified.'}
          </PageCallout>
        )}
      {sectionVisible('account-preferences') &&
        (!matches || matches.some((row) => row.id === 'your-profile')) && (
          <YouCard />
        )}
      {/* #2144 slice 3: which document the page is showing values for.
      Outside every scope group because it re-attributes rows in more
      than one of them, and the sentence beside it names exactly what a
      project may override — the selector governs attribution for the
      whole page, but only these settings are a project's to change. */}
      {stationSectionVisible('agent-runs') && (
        <div className="settings__project-scope">
          <label
            className="settings__project-scope-label"
            htmlFor="settings-project-scope"
          >
            Defaults for
          </label>
          <Select
            id="settings-project-scope"
            disabled={isSplitSaving}
            className="editor-select"
            value={selectedProjectSlug ?? ''}
            onChange={(event) => selectProject(event.target.value || null)}
          >
            <option value="">All projects</option>
            {projectList.map((project) => (
              <option key={project.slug} value={project.slug}>
                {project.name ?? project.slug}
              </option>
            ))}
          </Select>
          <span className="settings__field-hint">
            Projects can override the model and new-chat workspace.
          </span>
        </div>
      )}

      {stationSectionVisible('account-preferences') && (
        <AccountPreferencesSection />
      )}

      {/* ── Station scope ── */}
      {stationGroupVisible('this-station') && (
        <StationFields
          aria-label="This Station settings"
          className="settings__scope-group"
          disabled={stationReadOnly || undefined}
        >
          <div className="settings__scope-caption">
            <SettingsScopeBadge scope="station" />
          </div>
          {sectionVisible('system') && (
            <>
              <SystemSection
                apiBase={currentApiBase}
                config={config}
                onChange={setConfig}
                onExport={exportSettings}
                onImport={importSettings}
                onResetToDefaults={() => setShowResetModal(true)}
                hasUnsavedChanges={hasChanges}
                provenance={stationProvenance}
              />
              {isOperator && (
                <PageSection className="settings__section">
                  <PageRow
                    label="Safe mode"
                    description="Restart this window without the code of installed apps."
                    control={
                      <Button
                        onClick={() =>
                          guard(() => window.location.assign(SAFE_MODE_PATH))
                        }
                      >
                        Enter Safe mode
                      </Button>
                    }
                  />
                </PageSection>
              )}
              <div
                id={accountsRow.id}
                data-catalog-id={accountsRow.id}
                tabIndex={-1}
              >
                <PageSection
                  className="settings__section local-accounts"
                  title={accountsRow.title}
                >
                  <LazyBoundary
                    load={loadLocalAccounts}
                    componentProps={{}}
                    pending={
                      <SkeletonBlock label="Loading accounts and sign-in" />
                    }
                    surface={{
                      id: accountsRow.id,
                      label: locale.text(accountsRow.title),
                    }}
                  />
                </PageSection>
              </div>
            </>
          )}

          {/* archive#3313: previews persist on the Station (PUT
        /api/feature-previews/:id), so the section lives in this scope. */}
          {sectionVisible('feature-previews') && <FeaturePreviewsSection />}

          {sectionVisible('telemetry') && (
            <PrivacySection
              status={telemetryStatus.data}
              statusFailed={telemetryStatus.isError}
              config={config}
              savedConfig={savedConfig}
              authority={usageSharingChoiceAuthority(telemetryDisclosure)}
              ownReceiverHost={telemetryDisclosure.data?.additionalHost}
              readOnly={stationReadOnly}
              hrefForSection={hrefForSection}
              onChange={setConfig}
            />
          )}
          {sectionVisible('usage-numbers') && (
            <UsageNumbersSection {...usageChoice} />
          )}
          {sectionVisible('own-monitoring') && (
            <OwnMonitoringSection {...usageChoice} provenance={provenance} />
          )}

          {/* archive#1423: answer permalinks the operator has minted. Station
        scope because the shares live on this Station and every client
        of it sees the same list. */}
          {sectionVisible('answer-shares') && <AnswerSharesSection />}

          {/* #4513: GitHub automation sources, rules, open episodes and
        deliveries; each count is the length of the list it heads. */}
          {sectionVisible('github-automations') && <AutomationsSection />}

          {/* #2067: per-principal plugin visibility. Station scope — the
        grants live on this Station — and the section renders nothing
        for a caller the route refuses as a non-operator. */}
          {sectionVisible('plugin-visibility') && (
            <PluginVisibilitySection
              hideWhenEmpty={activeSection === 'privacy'}
            />
          )}
          {sectionVisible('browser-devices') && <BrowserDevicesSection />}
          {/* Operator-only; renders nothing for a caller the routes refuse. */}
          {sectionVisible('computer-access') && <ComputerAccessSection />}
          {/* #1973: SSH device hosts. Operator-only (the same gate as
        plugin visibility); the panel itself is lazy-loaded. */}
          {sectionVisible('device-hosts') && developerToolsEnabled && (
            <DeviceHostsSection />
          )}
          {sectionVisible('host-runtime') && (
            <EnvironmentStatus apiBase={currentApiBase}>
              {/* #2182: three settings whose subject is the machine,
            inside the card that reports on it. Embedded rather than a
            second card, because `section-host-runtime` is one anchor
            and one heading. */}
              <StationConfigSection
                section="host-runtime"
                embedded
                config={config}
                provenance={provenance}
                onChange={setConfig}
                containerScope="station"
                projectOverride={projectOverride}
              />
              <TerminalHistoryUsage />
              <WorkloadBudgetSettings
                showEditor={
                  developerToolsEnabled &&
                  !stationReadOnly &&
                  budgetEditorAvailable
                }
              />
              {externalHistorySettingServed && !stationReadOnly && (
                <ExternalSessionHistorySettings />
              )}
            </EnvironmentStatus>
          )}

          {/* #2182: two of the cards the dissolved "Station
        configuration" section's rows moved to. Their position here is
        `SETTINGS_SECTIONS`' — the nav strip and the page body must
        scroll in the same order, which `settings-catalog-completeness`
        now asserts from the catalog rather than from a list. */}
          {sectionVisible('sources') && (
            <StationConfigSection
              section="sources"
              icon="⚙"
              config={config}
              provenance={provenance}
              onChange={setConfig}
              // This box's caption is "Saved to this Station"; a plain
              // Station row inside it says nothing more.
              containerScope="station"
              projectOverride={projectOverride}
            />
          )}

          {/* Glyphs already on `ui-glyph-coverage-allowlist.json`, not
        new ones: that list is recorded debt (#1704 is shrinking it),
        and a section arriving with its own pictogram would grow it for
        decoration. ⚙ is the dissolved card's own glyph, kept for
        Sources; ◉ and ◆ were already carried. */}
          {sectionVisible('diagnostics') && (
            <Section icon="◫" title="Diagnostics" id="section-diagnostics">
              {isOperator && <StorageReportPanel apiBase={currentApiBase} />}
              <PageRow
                {...settingsRow('diagnostics-bundle')}
                description={`Includes health, configuration and any recent logs. ${DIAGNOSTICS_SHARING_WARNING}`}
                control={
                  <Button
                    variant="secondary"
                    disabled={diagnosticsBundle.isPending}
                    onClick={() => diagnosticsBundle.mutate(undefined)}
                  >
                    Download diagnostics bundle
                  </Button>
                }
              />
              {diagnosticsBundle.isPending && (
                <div
                  className="settings__diagnostics-status"
                  role="status"
                  aria-label="Generating diagnostics bundle"
                >
                  <Skeleton variant="line" />
                </div>
              )}
              {diagnosticsBundle.isError && (
                <ErrorState
                  className="settings__diagnostics-status"
                  variant="compact"
                  title="Diagnostics bundle failed"
                  description="Station could not prepare the diagnostics bundle."
                  action={
                    <Button
                      variant="secondary"
                      onClick={() => diagnosticsBundle.mutate(undefined)}
                    >
                      Retry download
                    </Button>
                  }
                />
              )}
              {/* #4470: TroubleshootHost (deferred overlays) runs the
                  start flow, including the no-engine fallback. The
                  event name is an inline literal for the HelpMenu
                  entry-chunk reason; SettingsViewTroubleshoot.test.tsx
                  binds it to OPEN_TROUBLESHOOT_EVENT. */}
              <PageRow
                {...settingsRow('diagnostics-troubleshoot')}
                description="Investigate a problem with the Station Assistant, then fix it, file it, or both."
                control={
                  <Button
                    variant="secondary"
                    onClick={() =>
                      window.dispatchEvent(
                        new CustomEvent('station:open-troubleshoot'),
                      )
                    }
                  >
                    Troubleshoot
                  </Button>
                }
              />
            </Section>
          )}
        </StationFields>
      )}

      {/* This device's own, so it stays usable for a member and offline. */}
      {sectionVisible('telemetry') && <KeptOnDeviceSection />}

      {/* ── Defaults scope ── */}
      {stationGroupVisible('control') && (
        <section
          aria-label="Control settings"
          className="settings__scope-group"
        >
          <div className="settings__scope-caption">
            <SettingsScopeBadge scope="station" />
          </div>

          {sectionVisible('permissions') && (
            <PermissionsSettings
              stationName={stationName}
              config={config}
              savedConfig={savedConfig}
              provenance={stationProvenance}
              onChange={setConfig}
              readOnly={stationReadOnly}
              projects={
                projects?.filter(
                  (project): project is ProjectMetadata =>
                    'hasWorkingDirectory' in project,
                ) ?? []
              }
            />
          )}

          {sectionVisible('agent-runs') && (
            <StationSettingFields readOnly={stationReadOnly} label="Agent runs">
              <AgentDefaultsSection
                config={config}
                validationErrors={validationErrors}
                validationWarnings={validationWarnings}
                onChange={setConfig}
                projectOverride={projectOverride}
                projectReadReady={selectedProject !== undefined}
                region={config.region || ''}
                regionError={validationErrors.region}
                regionProvenance={provenance?.region}
                provenance={provenance}
                showRegion={showRegion}
                onRegionChange={(value) =>
                  setConfig({ ...config, region: value })
                }
                first={
                  <StationConfigSection
                    section="agent-runs"
                    settingKeys={AGENT_RUNS_KEYS.first}
                    embedded
                    config={config}
                    provenance={provenance}
                    onChange={setConfig}
                    containerScope="station"
                  />
                }
              >
                {/* #2182: what a run starts with and what bounds it —
            which engine carries the built-in agent, its step and
            output-token ceilings, the workspace a new chat gets and
            whether it is checkpointed. */}
                <StationConfigSection
                  section="agent-runs"
                  settingKeys={AGENT_RUNS_KEYS.rest}
                  embedded
                  config={config}
                  provenance={provenance}
                  onChange={setConfig}
                  containerScope="station"
                  projectOverride={projectOverride}
                />
              </AgentDefaultsSection>
            </StationSettingFields>
          )}
        </section>
      )}

      {/* ── This device scope ── */}
      {groupVisible('you') && (
        <section
          aria-label="Personal and device settings"
          className="settings__scope-group"
        >
          {sectionVisible('appearance') && (
            <AppearanceSettings matches={matches} />
          )}

          {sectionVisible('chat') && (
            <Section icon="◇" title="Chat" id="section-chat" matches={matches}>
              {/* The personal override falls back to the saved Station default below. */}
              <PageRow
                {...settingsRow('chat-font-size')}
                resetHandledByControl
                // `savedConfig`, not `config`, in all three places below: this
                // row reports what this device falls back to, which is the
                // STORED Station default. An unsaved draft of
                // `defaultChatFontSize` is not in force anywhere yet, so
                // moving the slider with it would show a fallback no chat is
                // using.
                description={
                  stationSettingsUnavailable
                    ? 'Message text size (10–24px).'
                    : `Message text size (10–24px). Station default: ${savedConfig.defaultChatFontSize ?? 14}px.`
                }
                control={
                  <div className="settings__range-row">
                    <input
                      id="chatFontSize"
                      aria-label={localizedSettingsTargetLabel(
                        'chat-font-size',
                        locale,
                      )}
                      type="range"
                      min="10"
                      max="24"
                      value={
                        chatFontSize ?? savedConfig.defaultChatFontSize ?? 14
                      }
                      onChange={(e) =>
                        setDeviceSetting(
                          'chatFontSize',
                          parseInt(e.target.value, 10),
                        )
                      }
                    />
                    <span className="settings__range-value">
                      {`${chatFontSize ?? savedConfig.defaultChatFontSize ?? 14}px`}
                    </span>
                    {chatFontSize != null && (
                      <Button
                        size="sm"
                        variant="link"
                        aria-label="Reset Chat font size to default"
                        title="Use the Station’s default chat font size."
                        onClick={() => resetDeviceSetting('chatFontSize')}
                      >
                        Reset
                      </Button>
                    )}
                  </div>
                }
              />
              {stationSettingsUnavailable ? (
                // The Station's chat defaults (default text size, title
                // model) live on the Station: say they could not load, here,
                // rather than dropping their rows without a word, unless the
                // page already says so above.
                !stationSettingsHidden &&
                (renderAccountNotice('compact') ?? (
                  <StationSettingsFailure
                    variant="compact"
                    title="Couldn't load Station chat settings"
                    error={configError}
                    onRetry={retryConfigRead}
                  />
                ))
              ) : (
                <StationConfigSection
                  section="chat"
                  embedded
                  readOnly={stationReadOnly}
                  config={config}
                  provenance={provenance}
                  onChange={setConfig}
                  containerScope="device"
                  projectOverride={projectOverride}
                />
              )}
              {/* The composer reads this in every layout, so its row is never
                  gated on a preview: Settings is its only home. */}
              <PageRow
                {...settingsRow('chat-return-behavior')}
                description={CHAT_RETURN_HINT}
                control={
                  <Select
                    aria-label={localizedSettingsTargetLabel(
                      'chat-return-behavior',
                      locale,
                    )}
                    value={chatReturnBehavior}
                    onChange={(event) => {
                      const choice = CHAT_RETURN_OPTIONS.find(
                        ({ value }) => value === event.target.value,
                      );
                      if (choice)
                        setDeviceSetting('chatReturnBehavior', choice.value);
                    }}
                  >
                    {CHAT_RETURN_OPTIONS.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </Select>
                }
              />
              <PageRow
                {...settingsRow('under-each-answer')}
                description={
                  chatWorkspace
                    ? 'Model, time, tokens and costs.'
                    : 'Estimated costs.'
                }
                control={
                  <Button
                    size="sm"
                    onClick={() => setCustomizeReplySignature(true)}
                  >
                    Customize
                  </Button>
                }
              />
              {customizeReplySignature && (
                <LazyBoundary
                  load={loadReplySignatureCustomization}
                  opens={{
                    title: 'Reply signature',
                    closeLabel: 'Close reply signature',
                  }}
                  componentProps={{
                    estimatesOnly: !chatWorkspace,
                    onClose: () => setCustomizeReplySignature(false),
                  }}
                />
              )}
              <ModelPickerPreferencesRow />
              {/* #585: one control names all device-local delivery
            outcomes. The in-chat gear panel renders the same options
            from the same mapping module. */}
              <PageRow
                {...settingsRow('smooth-answer-reveal')}
                description="Show text as it arrives, at a steady pace, or in larger updates between actions."
                control={
                  <Select
                    aria-label={localizedSettingsTargetLabel(
                      'smooth-answer-reveal',
                      locale,
                    )}
                    value={answerDeliveryModeOf(
                      featureSettings?.smoothReveal,
                      featureSettings?.bufferedDelivery,
                    )}
                    onChange={(event) => {
                      const mode = event.target.value as AnswerDeliveryMode;
                      setDeviceSetting('featureSettings', {
                        ...featureSettings,
                        ...settingsForAnswerDelivery(mode),
                      });
                    }}
                  >
                    {ANSWER_DELIVERY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                }
              />
              <PageRow
                {...settingsRow('chat-dock-position')}
                description="The side of the window where chats open. The tabs beside the chat move with it."
                control={
                  <Select
                    aria-label={localizedSettingsTargetLabel(
                      'chat-dock-position',
                      locale,
                    )}
                    value={chatDockRegion ?? dockSlotPlacement}
                    disabled={isMobile || !regionModel}
                    onChange={(event) => {
                      const position = event.currentTarget
                        .value as DockRegionId;
                      if (chatDockRegion)
                        regionModel?.moveRegionPanes(chatDockRegion, position);
                      else regionModel?.placeSurface('chat', position);
                    }}
                  >
                    <option value="left">Left</option>
                    <option value="bottom">Bottom</option>
                    <option value="right">Right</option>
                  </Select>
                }
              />
              {chatWorkspace && !isMobile && (
                <PageRow
                  {...settingsRow('closed-panel-bar')}
                  description="Its tabs stay in reach at the bottom of the window. Turn this off to use a button in the bottom corner instead."
                  control={
                    <Toggle
                      checked={closedPanelBar}
                      onChange={(checked) =>
                        setDeviceSetting('closedPanelBar', checked)
                      }
                      label={localizedSettingsTargetLabel(
                        'closed-panel-bar',
                        locale,
                      )}
                    />
                  }
                />
              )}
              <PageRow
                {...settingsRow('chat-dock-auto-hide')}
                description="Closes the chat panel after five seconds without use."
                control={
                  <Toggle
                    checked={chatDockAutoHide}
                    onChange={(checked) =>
                      setDeviceSetting('chatDockAutoHide', checked)
                    }
                    label={localizedSettingsTargetLabel(
                      'chat-dock-auto-hide',
                      locale,
                    )}
                  />
                }
              />
              {/* #90 D9: the same key the in-chat gear panel sets. */}
              <PageRow
                {...settingsRow('chat-auto-float-browser')}
                description="Show an agent’s browser over its chat when no pane displays it. Closing it keeps it closed for that chat."
                control={
                  <Toggle
                    checked={
                      featureSettings?.autoFloatAgentBrowserSessions !== false
                    }
                    onChange={(checked) =>
                      setDeviceSetting('featureSettings', {
                        ...featureSettings,
                        autoFloatAgentBrowserSessions: checked,
                      })
                    }
                    label={localizedSettingsTargetLabel(
                      'chat-auto-float-browser',
                      locale,
                    )}
                  />
                }
              />
              <MessageContextSettings />
            </Section>
          )}

          {sectionVisible('keyboard-shortcuts') && (
            <Section
              icon="⌨"
              title="Keyboard shortcuts"
              id="section-keyboard-shortcuts"
            >
              <KeyboardShortcutsSection />
            </Section>
          )}

          {sectionVisible('notifications') && <NotificationsSection />}

          {sectionVisible('voice') && (
            <VoiceFeaturesSection
              stationVoice={previews.data?.some(
                (p) => p.id === 'station-voice' && p.enabled,
              )}
            />
          )}

          {/* #2182: pairing is not a voice feature, and now says so. */}
          {sectionVisible('pairing') && <PairingSection />}
          {sectionVisible('station-routes') && <StationRoutesSection />}

          {sectionVisible('developer-tools') && (
            <Section
              icon="⌥"
              title="Developer tools"
              id="section-developer-tools"
            >
              <PageRow
                {...settingsRow('enable-developer-tools')}
                description="Show Developer navigation and experimental feature opt-ins."
                control={
                  <Toggle
                    checked={developerToolsEnabled}
                    onChange={(checked) =>
                      setDeviceSetting('developerToolsEnabled', checked)
                    }
                    label={localizedSettingsTargetLabel(
                      'enable-developer-tools',
                      locale,
                    )}
                  />
                }
              />
              <DeveloperFeatures />
            </Section>
          )}

          {sectionVisible('about') && (
            <AboutSection onOpenSection={navigateToSection} />
          )}
        </section>
      )}

      {/* ── Your knowledge (stays its own top-level card) ──
      The caption keeps the persistence fact the removed scope legend
      used to carry for knowledge (station#1826 delivery review, M2):
      this card sits outside every scope group, so without its own
      caption nothing on the page said knowledge lives on the Station
      and follows you across devices. */}
      {stationGroupVisible('knowledge') && (
        <section
          aria-label="Knowledge settings"
          className="settings__scope-group"
        >
          <div className="settings__scope-caption">
            <SettingsScopeBadge scope="station" />
          </div>
          <KnowledgeStoreSection>
            <StationSettingFields
              label="Station knowledge"
              readOnly={stationReadOnly}
            >
              <StationConfigSection
                section="knowledge"
                embedded
                config={config}
                provenance={provenance}
                onChange={setConfig}
                containerScope="station"
                projectOverride={projectOverride}
              />
            </StationSettingFields>
          </KnowledgeStoreSection>
        </section>
      )}
    </>,
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would draw a frame. */}
      <div
        role="group"
        className="settings__save-bar"
        aria-label="Save settings"
      >
        <AttachedNotice
          place="over"
          side="top"
          notice={
            configData && !showOverview && error
              ? {
                  tone: 'warning',
                  text: error,
                  // The next step is Save, right below.
                  attempt: hasChanges || overrideDirty ? saveTries : undefined,
                  onDismiss: () => setError(null),
                }
              : null
          }
        />
        {(hasChanges || overrideDirty) && (
          <div className="settings__save-pill">
            <span className="settings__save-pill-text" role="status">
              Unsaved changes
            </span>
            <button
              type="button"
              className="settings__save-pill-discard"
              disabled={isSplitSaving}
              onClick={() => {
                setConfig(savedConfig);
                setTelemetryConsentRevision(null);
                setOverrideDraft({});
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="settings__save-pill-btn"
              onClick={saveConfig}
              disabled={
                stationReadOnly || isSaving || isSplitSaving || !isValid
              }
            >
              {isSaving || isSplitSaving
                ? 'Saving…'
                : !isValid
                  ? 'Fix errors'
                  : 'Save'}
            </button>
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={showResetModal}
        title="Reset Station settings"
        message={
          resetPlan.keys.length === 0
            ? 'Nothing to reset. The settings a reset can clear already use their defaults.'
            : `This clears ${resetPlan.keys.length} stored Station setting${resetPlan.keys.length === 1 ? '' : 's'} and lets Station use its default again: ${resetPlan.labels.join(', ')}. The required model settings (Default model, Invoke model, Structure model) and the engine choice for Station's agent are kept. Usage telemetry is not changed by a reset. Settings on this device are not affected. This cannot be undone.`
        }
        confirmLabel="Reset"
        confirmDisabled={resetPlan.keys.length === 0}
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={resetToDefaults}
        onCancel={() => setShowResetModal(false)}
      />
    </>,
  );
}

/** Settings navigation stays within this page. Leaf URLs remain supported. */
export function settingsSectionNavItems(
  hrefForSection: (section: string) => string,
): SectionNavItem[] {
  return SETTINGS_PAGES.map((page) => ({
    key: page.id,
    label: page.title,
    href: hrefForSection(page.id),
  }));
}

function SettingsSectionNav({
  overviewEnabled,
  activeSection,
  hrefForSection,
  navigateToSection,
  searchRef,
  searchQuery,
  onSearchChange,
}: {
  overviewEnabled: boolean;
  activeSection: string;
  hrefForSection: (section: string) => string;
  navigateToSection: (section: string) => void;
  searchRef: React.Ref<HTMLInputElement>;
  searchQuery: string;
  onSearchChange: (query: string) => void;
}) {
  const locale = useLocale();
  const items = settingsSectionNavItems(hrefForSection).map((item) => ({
    ...item,
    label: locale.text(item.label),
  }));
  if (overviewEnabled) {
    items.unshift({
      key: 'overview',
      label: locale.text('Overview'),
      href: hrefForSection('overview'),
    });
  }
  const activePage =
    SETTINGS_PAGES.find((page) => page.id === activeSection) ??
    settingsPageForSection(activeSection);
  const selectedKey = activePage?.id ?? 'overview';
  const choosePage = (key: string) => {
    onSearchChange('');
    navigateToSection(key);
  };
  return (
    <SectionNavigation
      label="Settings sections"
      pickerLabel="Settings section"
      items={items}
      activeKey={selectedKey}
      showSelection={!searchQuery.trim()}
      onNavigate={choosePage}
    >
      <SettingsSearchField
        searchRef={searchRef}
        query={searchQuery}
        onQueryChange={onSearchChange}
      />
    </SectionNavigation>
  );
}

/**
 * The field echoes each key at once; the page follows in a transition, so
 * mounting the matching sections never holds the typed character back and a
 * newer key interrupts the older result.
 */
function SettingsSearchField({
  searchRef,
  query,
  onQueryChange,
}: {
  searchRef: React.Ref<HTMLInputElement>;
  query: string;
  onQueryChange: (query: string) => void;
}) {
  const [draft, setDraft] = useState(query);
  const [filtering, startFiltering] = useTransition();
  // A query the page set itself (Clear search, choosing a page) is adopted
  // once none of this field's keys is still on its way; while one is, the
  // page may briefly hold an older query than the field shows.
  if (!filtering && draft !== query) setDraft(query);
  return (
    <input
      ref={searchRef}
      type="search"
      className="settings__search"
      placeholder="Search settings…"
      value={draft}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        startFiltering(() => onQueryChange(next));
      }}
      aria-label="Filter settings"
    />
  );
}
