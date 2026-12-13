import type {
  DeviceFfmpegState,
  DevicePlatformReadiness,
  DeviceToolchainStatus,
  DeviceToolState,
} from '@kontourai/station-contracts/device-toolchain';
import type {
  MobileDeviceInventory,
  MobileDeviceSummary,
} from '@kontourai/station-contracts/mobile-device';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { useMobileDeviceInventoryQuery } from '@kontourai/station-sdk/mobile-devices-query';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { ArrowLeftGlyph } from '../../components/icons/Glyph';
import { StatusSummary } from '../../components/StatusSummary';
import { SkeletonBlock } from '../../components/state';
import { Toggle } from '../../components/Toggle';
import { openExternalLink } from '../../platform/openExternalLink';
import { DEVICE_HOST_FAILURE_COPY } from '../deviceOutcome';
import { DeviceShares } from './DeviceShares';
import { DeviceToolVersions } from './DeviceToolVersions';
import {
  type DeviceToolchainAction,
  DeviceToolchainRequestError,
  useDeviceToolchainAction,
  useDeviceToolchainStatus,
} from './deviceToolchainApi';
import './DeviceSetupWizard.css';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';

/**
 * Three-step device setup (#1970, D11): the device hub, simulator/emulator
 * readiness, and agent access. Each switch is the consent for what its step
 * says it installs; nothing is fetched until a switch is turned on. Every
 * status line is the server's derived state, polled while it moves.
 */

const STEPS = ['Device helper', 'Simulators', 'Agent access'] as const;

const PHASE_LABEL = {
  preparing: 'preparing',
  downloading: 'downloading',
  verifying: 'verifying',
  publishing: 'finishing',
} as const;

const REMEDY: Record<
  Exclude<DevicePlatformReadiness['reason'], 'ready'>,
  string
> = {
  'requires-macos':
    'iOS requires macOS. To use a remote Mac, enable Developer tools and add it under Device hosts.',
  'xcode-missing':
    'Install Xcode and open it to finish setup. Select Xcode in Settings › Locations › Command Line Tools.',
  'android-sdk-missing':
    'Install the SDK with Android Studio or set Android SDK location in Settings › Advanced.',
  'adb-missing':
    'Install Android SDK Platform-Tools in Android Studio’s SDK Manager.',
  'emulator-missing':
    'The Android Emulator is missing. Install it in Android Studio’s SDK Manager.',
  'android-cmdline-tools-missing':
    'Install Android SDK Command-line Tools (latest) in Android Studio’s SDK Manager.',
  'java-missing':
    'Java is missing. Set its location in Settings › Advanced or install Android Studio.',
  'ffmpeg-missing':
    'ffmpeg was not found, so Android screens cannot be shown. Install ffmpeg, then check again.',
};

function platformSummary(
  platform: DevicePlatformReadiness,
  inventory: MobileDeviceInventory | undefined,
  devices: MobileDeviceSummary[],
): { label: string; tone: 'neutral' | 'positive' | 'caution' } {
  if (!platform.ready) return { label: 'Setup needed', tone: 'caution' };
  if (!inventory) return { label: 'Tools found', tone: 'neutral' };
  if (!devices.length)
    return inventory.state === 'ready'
      ? { label: 'No devices', tone: 'caution' }
      : { label: 'Unknown', tone: 'neutral' };
  const starting = devices.filter((device) => device.starting).length;
  const running = devices.filter(
    (device) => device.booted && !device.starting,
  ).length;
  const stopped = devices.length - running - starting;
  return {
    label: [
      running && `${running} running`,
      starting && `${starting} starting`,
      stopped && `${stopped} stopped`,
    ]
      .filter(Boolean)
      .join(' · '),
    tone: running ? 'positive' : 'neutral',
  };
}

function PlatformHelp({
  platform,
  empty,
}: {
  platform: DevicePlatformReadiness;
  empty: boolean;
}) {
  const ios = platform.platform === 'ios';
  if (platform.ready && !empty) return null;
  const message =
    platform.reason !== 'ready'
      ? REMEDY[platform.reason]
      : ios
        ? 'Install an iOS runtime in Xcode › Settings › Components. In Window › Devices and Simulators, add a simulator.'
        : 'In Android Studio’s Device Manager, choose Create device, select a phone and download a system image.';
  return (
    <>
      <span>{message}</span>
      {platform.reason !== 'requires-macos' &&
      platform.reason !== 'ffmpeg-missing' ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            void openExternalLink(
              ios
                ? 'https://developer.apple.com/xcode/'
                : platform.ready
                  ? 'https://developer.android.com/studio/run/managing-avds'
                  : 'https://developer.android.com/studio',
            )
          }
        >
          {ios
            ? 'Xcode setup'
            : platform.ready
              ? 'Android device guide'
              : 'Android setup'}
        </Button>
      ) : null}
    </>
  );
}

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

/**
 * Offer Station's pinned ffmpeg for Android screens. Clicking Install is the
 * consent, stated beside it as for the device helper. Where Station cannot
 * offer one, the caller shows the install-it-yourself message instead.
 */
function FfmpegInstall({
  ffmpeg,
  pending,
  onRun,
}: {
  ffmpeg: Exclude<
    DeviceFfmpegState,
    { state: 'ready' } | { state: 'unavailable' }
  >;
  pending: boolean;
  onRun: (action: DeviceToolchainAction) => void;
}) {
  if (ffmpeg.state === 'installing')
    return (
      <span role="status">
        Installing ffmpeg… {megabytes(ffmpeg.receivedBytes)} of{' '}
        {megabytes(ffmpeg.totalBytes)}
      </span>
    );
  return (
    <span className="device-setup__ffmpeg">
      <span>
        {ffmpeg.state === 'failed'
          ? `ffmpeg did not install: ${ffmpeg.detail}`
          : 'Android screens need ffmpeg, which was not found.'}
      </span>
      <span>
        By installing, you agree to download ffmpeg {ffmpeg.version} (
        {megabytes(ffmpeg.bytes)}) into Station’s own folder.
      </span>
      <Button
        size="sm"
        pending={pending}
        onClick={() => onRun({ kind: 'install-ffmpeg', consent: true })}
      >
        {ffmpeg.state === 'failed' ? 'Retry install' : 'Install ffmpeg'}
      </Button>
    </span>
  );
}

function DevicePlatformChecks({
  requestScope,
  status,
  pending,
  onRun,
  onRecheck,
}: {
  requestScope: ApiRequestScope;
  status: DeviceToolchainStatus;
  pending: boolean;
  onRun: (action: DeviceToolchainAction) => void;
  onRecheck: () => Promise<DeviceToolchainStatus>;
}) {
  const inventory = useMobileDeviceInventoryQuery(requestScope, {
    refetchOnMount: 'always',
  });
  const list = inventory.isError ? undefined : inventory.data;
  const ffmpeg = status.ffmpeg;
  return (
    <section className="device-setup__step">
      <h3 className="device-setup__step-title">Simulators and emulators</h3>
      <ul className="device-setup__platforms">
        {status.platforms.map((platform) => {
          const devices =
            list?.devices.filter((d) => d.platform === platform.platform) ?? [];
          return (
            <li key={platform.platform} className="device-setup__platform">
              <StatusSummary
                title={platform.platform === 'ios' ? 'iOS' : 'Android'}
                badge={platformSummary(platform, list, devices)}
              />
              {platform.reason === 'ffmpeg-missing' &&
              ffmpeg &&
              ffmpeg.state !== 'unavailable' &&
              ffmpeg.state !== 'ready' ? (
                <FfmpegInstall
                  ffmpeg={ffmpeg}
                  pending={pending}
                  onRun={onRun}
                />
              ) : (
                <PlatformHelp
                  platform={platform}
                  empty={list?.state === 'ready' && !devices.length}
                />
              )}
            </li>
          );
        })}
      </ul>
      <div role="status" className="device-setup__muted">
        {inventory.isPending
          ? 'Looking for devices…'
          : !list || list.state === 'unavailable'
            ? list?.failure
              ? DEVICE_HOST_FAILURE_COPY[list.failure].title
              : 'The device list could not be read.'
            : list.state === 'partial'
              ? 'The device list may be incomplete.'
              : list.devices.length
                ? 'When setup finishes, start or open a device in the Device pane.'
                : 'You only need one platform. Check again after adding a device.'}
      </div>
      <Button
        size="sm"
        pending={pending || inventory.isFetching}
        onClick={() => {
          void Promise.allSettled([onRecheck(), inventory.refetch()]);
        }}
      >
        Check again
      </Button>
      {list?.devices.length ? (
        <>
          <h3 className="device-setup__step-title">Share with Projects</h3>
          <div className="device-setup__muted">
            You can use devices locally without sharing.
          </div>
          <div className="device-setup__muted">
            When you share a device, Project admins and owners can see its
            screen and take control.
          </div>
          <DeviceShares requestScope={requestScope} />
        </>
      ) : null}
    </section>
  );
}

type Line = {
  tone: 'progress' | 'ready' | 'problem';
  text: string;
  action?: { label: string; run: DeviceToolchainAction };
};

function installLine(
  tool: DeviceToolState,
  name: string,
  retry: DeviceToolchainAction,
): Line | undefined {
  switch (tool.state) {
    case 'not-installed':
      return {
        tone: 'problem',
        text: `Install ${name} ${tool.requiredVersion} to finish setup.`,
        action: { label: 'Install', run: retry },
      };
    case 'installing':
      return {
        tone: 'progress',
        text: `Installing ${name}… (step ${tool.step} of ${tool.totalSteps}: ${PHASE_LABEL[tool.phase]})`,
      };
    case 'failed':
      return {
        tone: 'problem',
        text: `Installing ${name} failed: ${tool.detail}`,
        ...(tool.retryable ? { action: { label: 'Retry', run: retry } } : {}),
      };
    case 'update-available':
      return {
        tone: 'problem',
        text: `${name} ${tool.installedVersion} is installed; Station now requires ${tool.requiredVersion}.`,
        action: {
          label: 'Update',
          run: { kind: 'update', tool: tool.tool },
        },
      };
    default:
      return undefined;
  }
}

function hubStatusLine(status: DeviceToolchainStatus): Line | undefined {
  if (status.hubSource === 'configured')
    return {
      tone: 'ready',
      text: 'Using the device helper set in Settings (Device helper URL).',
    };
  if (!status.hubEnabled && status.hub.state !== 'installing') return undefined;
  const install = installLine(status.hub, 'the device helper', {
    kind: 'hub',
    enabled: true,
    consent: true,
  });
  if (install) return install;
  if (status.hub.state !== 'installed') return undefined;
  switch (status.hubProcess.state) {
    case 'starting':
      return { tone: 'progress', text: 'Starting the device helper…' };
    case 'restarting':
      return {
        tone: 'progress',
        text: 'The device helper stopped; Station is restarting it…',
      };
    case 'blocked':
      return {
        tone: 'problem',
        text: status.hubProcess.detail,
        action: { label: 'Check again', run: { kind: 'start-hub' } },
      };
    case 'crashed':
      return {
        tone: 'problem',
        text: `The device helper stopped after repeated failures. ${status.hubProcess.detail}`,
        action: { label: 'Start again', run: { kind: 'start-hub' } },
      };
    case 'running':
      return { tone: 'ready', text: 'The device helper is ready.' };
    case 'stopped':
      return {
        tone: 'ready',
        text: 'The device helper is installed and starts when a device view needs it.',
      };
  }
}

function hubReady(status: DeviceToolchainStatus): boolean {
  return (
    status.hubSource === 'configured' ||
    (status.hubEnabled &&
      status.hub.state === 'installed' &&
      status.hubProcess.state !== 'crashed' &&
      status.hubProcess.state !== 'blocked')
  );
}

function StatusLine({
  line,
  pending,
  onRun,
}: {
  line: Line | undefined;
  pending: boolean;
  onRun: (action: DeviceToolchainAction) => void;
}) {
  if (!line) return null;
  return (
    <div
      className={`device-setup__status device-setup__status--${line.tone}`}
      role={line.tone === 'problem' ? 'alert' : 'status'}
    >
      <p>{line.text}</p>
      {line.action ? (
        <Button
          size="sm"
          pending={pending}
          onClick={() => line.action && onRun(line.action.run)}
        >
          {line.action.label}
        </Button>
      ) : null}
    </div>
  );
}

function Choice({
  title,
  description,
  label,
  checked,
  disabled,
  onChange,
  children,
}: {
  title: string;
  description: ReactNode;
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <section className="device-setup__step">
      <h3 className="device-setup__step-title">{title}</h3>
      <div className="device-setup__choice">
        <div id={descriptionId} className="device-setup__muted">
          {description}
        </div>
        <span className="device-setup__toggle">
          <Toggle
            checked={checked}
            disabled={disabled}
            label={label}
            describedBy={descriptionId}
            onChange={onChange}
          />
        </span>
      </div>
      {children}
    </section>
  );
}

export default function DeviceSetupWizard({
  requestScope,
  onClose,
}: {
  requestScope: ApiRequestScope;
  onClose: () => void;
}) {
  useDecisionSurface('device-agent-control');
  const [step, setStep] = useState(0);
  const status = useDeviceToolchainStatus(requestScope);
  const action = useDeviceToolchainAction(requestScope);
  const run = (next: DeviceToolchainAction) => action.mutate(next);
  const refused =
    (status.error instanceof DeviceToolchainRequestError &&
      status.error.status === 403) ||
    (action.error instanceof DeviceToolchainRequestError &&
      action.error.status === 403);

  let body: ReactNode;
  if (refused || status.data?.canManage === false) {
    body = <p role="alert">Ask the Station operator to set up devices.</p>;
  } else if (status.isPending) {
    body = (
      <SkeletonBlock count={2} label="Checking this Station's device setup" />
    );
  } else if (status.isError) {
    body = (
      <div role="alert" className="device-setup__status">
        <p>The device setup could not be read.</p>
        <Button size="sm" onClick={() => void status.refetch()}>
          Check again
        </Button>
      </div>
    );
  } else {
    const data = status.data;
    const busy =
      action.isPending ||
      data.hub.state === 'installing' ||
      data.agentDevice.state === 'installing';
    if (step === 0) {
      body = (
        <Choice
          title="Turn on the device helper"
          label="Turn on device helper"
          checked={data.hubEnabled || data.hubSource === 'configured'}
          disabled={busy || data.hubSource === 'configured'}
          description={
            <>
              <p>
                Station installs expo-device-hub{' '}
                {data.hub.state === 'installed'
                  ? data.hub.version
                  : data.hub.requiredVersion}{' '}
                from npm into its own home. Station runs the device helper
                locally and only answers requests from Station itself. It lets
                you open simulators and emulators here.
              </p>
              <p>Turning this on is your consent to that download.</p>
            </>
          }
          onChange={(checked) =>
            run(
              checked
                ? { kind: 'hub', enabled: true, consent: true }
                : { kind: 'hub', enabled: false },
            )
          }
        >
          <StatusLine
            line={hubStatusLine(data)}
            pending={action.isPending}
            onRun={run}
          />
        </Choice>
      );
    } else if (step === 1) {
      body = hubReady(data) ? (
        <DevicePlatformChecks
          requestScope={requestScope}
          status={data}
          pending={action.isPending || status.isFetching}
          onRun={run}
          onRecheck={status.recheck}
        />
      ) : (
        <p role="status">Go back to check the device helper.</p>
      );
    } else {
      body = (
        <Choice
          title="Allow agent control"
          label="Allow agents to control devices"
          checked={data.agentAccess}
          disabled={busy}
          description={
            <>
              <p>
                Lets agent sessions on this Station control simulators and
                emulators. Station installs agent-device{' '}
                {data.agentDevice.state === 'installed'
                  ? data.agentDevice.version
                  : data.agentDevice.requiredVersion}{' '}
                from npm when you turn this on.
              </p>
              <p>
                Leave this off to keep manual device controls without giving
                agents access.
              </p>
            </>
          }
          onChange={(checked) =>
            run(
              checked
                ? { kind: 'agent-access', enabled: true, consent: true }
                : { kind: 'agent-access', enabled: false },
            )
          }
        >
          <StatusLine
            line={
              data.agentAccess && data.agentDevice.state === 'installed'
                ? { tone: 'ready', text: 'Agent tools are ready.' }
                : data.agentAccess || data.agentDevice.state === 'installing'
                  ? installLine(data.agentDevice, 'agent tools', {
                      kind: 'agent-access',
                      enabled: true,
                      consent: true,
                    })
                  : undefined
            }
            pending={action.isPending}
            onRun={run}
          />
        </Choice>
      );
    }
  }

  const canContinue =
    !refused &&
    !status.isError &&
    !action.isPending &&
    status.data !== undefined &&
    status.data.canManage !== false &&
    hubReady(status.data);
  return (
    <Dialog
      title="Set up devices"
      subtitle="Review what runs on this Station before using simulators and emulators."
      closeLabel="Close device setup"
      onClose={onClose}
      footer={
        <>
          {step === 0 ? (
            <Button onClick={onClose} variant="ghost">
              Cancel
            </Button>
          ) : (
            <Button onClick={() => setStep(step - 1)} variant="ghost">
              <ArrowLeftGlyph /> Back
            </Button>
          )}
          {step < STEPS.length - 1 ? (
            <Button
              variant="primary"
              disabled={!canContinue}
              onClick={() => setStep(step + 1)}
            >
              Continue
            </Button>
          ) : (
            <Button variant="primary" disabled={!canContinue} onClick={onClose}>
              Done
            </Button>
          )}
        </>
      }
    >
      <div className="device-setup">
        <ol className="device-setup__steps" aria-label="Setup steps">
          {STEPS.map((label, index) => (
            <li
              key={label}
              aria-current={index === step ? 'step' : undefined}
              className={
                index === step
                  ? 'device-setup__step-label device-setup__step-label--current'
                  : 'device-setup__step-label'
              }
            >
              {label}
            </li>
          ))}
        </ol>
        {body}
        {action.isError && !refused ? (
          <p role="alert" className="device-setup__status--problem">
            That change did not go through. Try again.
          </p>
        ) : null}
        <DeviceToolVersions requestScope={requestScope} />
      </div>
    </Dialog>
  );
}
