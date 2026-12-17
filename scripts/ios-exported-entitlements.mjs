import { readFileSync } from 'node:fs';
import { invokedDirectly } from './lib/module-entry.mjs';

function text(value, label) {
  if (typeof value !== 'string' || !value) {
    throw new Error(`Exported iOS entitlements have no ${label}.`);
  }
  return value;
}

function assertObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Exported iOS entitlements must be a JSON object.');
  }
}

/**
 * The keys App Store signing writes into every exported Station binary of a
 * Live Activity build, as the first signed Nightly with both extensions
 * showed (run 36295895609, recorded on #2745) and as `codesign -d
 * --entitlements` reads them from the retained Nightly IPA of run
 * 49731097603: its identity, `get-task-allow` (always false: a
 * debugger can never attach to a store build) and the keychain groups.
 * `beta-reports-active` is TestFlight's and may be absent from another
 * distribution, so it is allowed, never required. Each mode adds only what
 * its target asks for; anything else, such as an unrelated capability, is
 * refused, so a new key is a reviewed change here rather than a silent pass.
 */
const SIGNED_KEYS = Object.freeze([
  'application-identifier',
  'com.apple.developer.team-identifier',
  'get-task-allow',
  'keychain-access-groups',
  'beta-reports-active',
]);
const LIVE_ACTIVITY_APP_KEYS = Object.freeze([
  ...SIGNED_KEYS,
  'aps-environment',
]);
const EXTENSION_KEYS = Object.freeze([...SIGNED_KEYS]);

/**
 * Refuses a debuggable signature and any key outside `allowed`.
 *
 * @param {Record<string, unknown>} value
 * @param {readonly string[]} allowed
 * @param {string} label
 */
function assertSignedKeySet(value, allowed, label) {
  if (value['get-task-allow'] !== false)
    throw new Error(
      `Exported ${label} get-task-allow must be false, got ${JSON.stringify(value['get-task-allow']) ?? '(absent)'}.`,
    );
  if (
    value['beta-reports-active'] !== undefined &&
    value['beta-reports-active'] !== true
  )
    throw new Error(
      `Exported ${label} beta-reports-active must be absent or true, got ${JSON.stringify(value['beta-reports-active'])}.`,
    );
  const unexpected = Object.keys(value)
    .filter((key) => !allowed.includes(key))
    .sort();
  if (unexpected.length > 0)
    throw new Error(
      `Exported ${label} entitlements carry unexpected key(s): ${unexpected.join(', ')}. Allowed: ${allowed.join(', ')}.`,
    );
}

function sameList(actual, expected) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((item, index) => item === expected[index])
  );
}

/**
 * The app's exported entitlements. Without `liveActivity` the app may carry
 * only its default keychain group and no shared group. With it (a build that
 * embeds the Live Activity widget, #2513), the app must carry exactly its
 * default group then the one it shares with the widget, in that order (the
 * plugin derives the shared group from the first), and APNs must be
 * `apsEnvironment` — the environment the build wrote, never inferred here.
 * A Live Activity build's key set is closed (`assertSignedKeySet`, #2745):
 * `get-task-allow` false, nothing unlisted. A build without the widget (Stable
 * with its push switch off) keeps the older open check until a signed export
 * of that shape shows its real key set.
 *
 * @param {unknown} value
 * @param {{ team: string, bundleId: string, liveActivity?: boolean, apsEnvironment?: string }} options
 */
export function inspectExportedIosEntitlements(
  value,
  { team, bundleId, liveActivity = false, apsEnvironment },
) {
  assertObject(value);
  if (liveActivity && !apsEnvironment)
    throw new Error(
      'A Live Activity build names the APNs environment it exported.',
    );
  const expectedApplicationIdentifier = `${team}.${bundleId}`;
  const applicationIdentifier = text(
    value['application-identifier'],
    'application-identifier',
  );
  if (applicationIdentifier !== expectedApplicationIdentifier) {
    throw new Error(
      `Exported iOS application-identifier mismatch: expected ${expectedApplicationIdentifier}, got ${applicationIdentifier}.`,
    );
  }
  const teamIdentifier = text(
    value['com.apple.developer.team-identifier'],
    'com.apple.developer.team-identifier',
  );
  if (teamIdentifier !== team) {
    throw new Error(
      `Exported iOS team identifier mismatch: expected ${team}, got ${teamIdentifier}.`,
    );
  }
  const keychainAccessGroups = value['keychain-access-groups'];
  if (liveActivity) {
    const expectedGroups = [
      expectedApplicationIdentifier,
      `${expectedApplicationIdentifier}.agentactivity`,
    ];
    if (!sameList(keychainAccessGroups, expectedGroups))
      throw new Error(
        `Exported iOS keychain access groups must be exactly [${expectedGroups.join(', ')}] in a Live Activity build.`,
      );
    if (value['aps-environment'] !== apsEnvironment)
      throw new Error(
        `Exported iOS aps-environment must be ${apsEnvironment}, got ${value['aps-environment'] ?? '(absent)'}.`,
      );
  } else if (
    keychainAccessGroups !== undefined &&
    (!Array.isArray(keychainAccessGroups) ||
      keychainAccessGroups.length !== 1 ||
      keychainAccessGroups[0] !== expectedApplicationIdentifier)
  ) {
    throw new Error(
      `Exported iOS keychain access groups must be absent or exactly [${expectedApplicationIdentifier}].`,
    );
  }
  if (value['com.apple.security.application-groups'] !== undefined) {
    throw new Error(
      'Exported iOS entitlements contain an unexpected shared application group.',
    );
  }
  if (liveActivity) assertSignedKeySet(value, LIVE_ACTIVITY_APP_KEYS, 'iOS');
  return {
    applicationIdentifier,
    teamIdentifier,
    keychainAccessGroups: keychainAccessGroups ?? null,
    sharedApplicationGroups: null,
    ...(liveActivity ? { apsEnvironment: value['aps-environment'] } : {}),
  };
}

/**
 * An app extension's exported entitlements: its own application identifier
 * (`<app>.<suffix>`) and ONLY the keychain group the app shares with its
 * extensions — no default group, no push, no app group, and no key outside
 * the closed signed set (#2745). The Live Activity
 * widget (#2513) and the Notification Service Extension (#2590) share one
 * rule; only the identifier suffix and the wording differ.
 *
 * @param {unknown} value
 * @param {{ team: string, appBundleId: string, suffix: string, label: string }} options
 */
function inspectExportedIosExtensionEntitlements(
  value,
  { team, appBundleId, suffix, label },
) {
  assertObject(value);
  const expectedApplicationIdentifier = `${team}.${appBundleId}.${suffix}`;
  const applicationIdentifier = text(
    value['application-identifier'],
    'application-identifier',
  );
  if (applicationIdentifier !== expectedApplicationIdentifier)
    throw new Error(
      `Exported ${label} application-identifier mismatch: expected ${expectedApplicationIdentifier}, got ${applicationIdentifier}.`,
    );
  const teamIdentifier = text(
    value['com.apple.developer.team-identifier'],
    'com.apple.developer.team-identifier',
  );
  if (teamIdentifier !== team)
    throw new Error(
      `Exported ${label} team identifier mismatch: expected ${team}, got ${teamIdentifier}.`,
    );
  const sharedGroup = `${team}.${appBundleId}.agentactivity`;
  if (!sameList(value['keychain-access-groups'], [sharedGroup]))
    throw new Error(
      `Exported ${label} keychain access groups must be exactly [${sharedGroup}].`,
    );
  if (value['aps-environment'] !== undefined)
    throw new Error(`The ${label} extension must not carry push.`);
  if (value['com.apple.security.application-groups'] !== undefined)
    throw new Error(
      `Exported ${label} entitlements contain an unexpected shared application group.`,
    );
  assertSignedKeySet(value, EXTENSION_KEYS, label);
  return {
    applicationIdentifier,
    teamIdentifier,
    keychainAccessGroups: [sharedGroup],
  };
}

/**
 * The Live Activity widget extension's exported entitlements (#2513).
 *
 * @param {unknown} value
 * @param {{ team: string, appBundleId: string }} options
 */
export function inspectExportedIosAgentActivityEntitlements(
  value,
  { team, appBundleId },
) {
  return inspectExportedIosExtensionEntitlements(value, {
    team,
    appBundleId,
    suffix: 'AgentActivity',
    label: 'Live Activity',
  });
}

/**
 * The Notification Service Extension's exported entitlements (#2590).
 *
 * @param {unknown} value
 * @param {{ team: string, appBundleId: string }} options
 */
export function inspectExportedIosNotificationServiceEntitlements(
  value,
  { team, appBundleId },
) {
  return inspectExportedIosExtensionEntitlements(value, {
    team,
    appBundleId,
    suffix: 'NotificationService',
    label: 'Notification Service',
  });
}

const USAGE =
  'Usage: ios-exported-entitlements.mjs ENTITLEMENTS_JSON TEAM BUNDLE_ID [--live-activity APS_ENVIRONMENT | --agent-activity-extension | --notification-service-extension]';

/**
 * The CLI's verdict for argv (after the script path); throws on refusal.
 * With an extension mode, BUNDLE_ID is the containing app's.
 *
 * @param {string[]} args
 * @param {(path: string, encoding: 'utf8') => string} [read]
 */
export function exportedEntitlementsCli(
  args,
  read = (path, encoding) => readFileSync(path, encoding),
) {
  const [path, team, bundleId, mode, apsEnvironment, ...rest] = args;
  if (!path || !team || !bundleId || rest.length) throw new Error(USAGE);
  const entitlements = JSON.parse(read(path, 'utf8'));
  if (mode === undefined)
    return inspectExportedIosEntitlements(entitlements, { team, bundleId });
  if (mode === '--live-activity' && apsEnvironment)
    return inspectExportedIosEntitlements(entitlements, {
      team,
      bundleId,
      liveActivity: true,
      apsEnvironment,
    });
  if (apsEnvironment === undefined) {
    if (mode === '--agent-activity-extension')
      return inspectExportedIosAgentActivityEntitlements(entitlements, {
        team,
        appBundleId: bundleId,
      });
    if (mode === '--notification-service-extension')
      return inspectExportedIosNotificationServiceEntitlements(entitlements, {
        team,
        appBundleId: bundleId,
      });
  }
  throw new Error(USAGE);
}

if (invokedDirectly(import.meta.url)) {
  process.stdout.write(
    `${JSON.stringify(exportedEntitlementsCli(process.argv.slice(2)), null, 2)}\n`,
  );
}
