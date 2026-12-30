import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript-api';
import { describe, expect, test } from 'vitest';

const SOURCE_ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Exact inventory of production localStorage that deliberately remains outside
 * the device-settings envelope. These are runtime/session memories, caches,
 * credentials, or ephemeral layout state — not user-editable settings.
 */
const ALLOWED_RAW_LOCAL_STORAGE_KEYS = [
  'debug', // Development-only logger bootstrap flag, not a product preference.
  'station.transcriptTrace.overlay', // Opt-in transcript layout tracer's debug overlay toggle (only read while the `app:transcript-layout` debug namespace is on); developer tooling, not a product preference.
  'lastProject', // Navigation restore pointer to the last visited project.
  'lastProjectLayout', // Navigation restore pointer to the last visited layout.
  'station-locations-v1', // Navigation restore memory: where this device last was on each saved Station (route, last Project and layout, dock Project), keyed by saved connection id and bounded to 20 (contexts/navigation-store.ts, #6116). Not a setting.
  'recentAgents', // Derived MRU used for picker ordering, not a setting.
  'station.room.recent-emoji', // Derived MRU of this viewer's reaction picks (bounded to 8) for the room reaction picker's ordering; not a setting.
  'station.switcher.recent', // Derived MRU of saved Station ids for switcher ordering (bounded to 20), not a setting.
  'station-device-settings-v1', // The versioned device-settings envelope itself.
  'station.turnAttention.settled', // Bounded (500) memory of turns whose finish already toasted, so a reload does not re-toast them (#4396); notification bookkeeping, not a setting.
  'station-attached-session-continuations-v1', // Exact Attached Session continuation evidence.
  'station.staged-handoff-recovery.v1', // Authority-partitioned pointers to exact staged Send attempts. Payloads remain in IndexedDB.
  'station-browser-relay-account-scope-event-v1', // Transient cross-tab relay account-scope signal; written and removed, never a setting or credential.
  'station-outbound-unlocked-renderers', // Cross-window runtime signal: boot ids of renderers whose outbox liveness lock could not be taken, so other windows read them as unknown rather than gone (lib/outboundQueueLease.ts). Bounded to 32 ids; never a setting or credential.
  'station.chatDock.snap', // Ephemeral dock geometry/snap state.
  'station.dockFirstRunSeen', // One-time affordance marker.
  // archive#3122's `station.home.variant` used to sit here. It was written by
  // one deletable module and read by nothing else, exactly so that retiring
  // the variant experiment would take no DEVICE_SETTINGS_REGISTRY entry with
  // it — and that is what happened: Home is one surface again and the key is
  // gone from the source, so it is gone from here too rather than left as an
  // allowance for a writer that no longer exists.
  'station.newChat.lastModelByBinding', // Derived per-agent last-choice memory.
  'station.newChat.lastAgentByContext', // Derived authority-and-project last-choice memory; not a device setting.
  'station.workMap.lastGroupByContext', // Last grouping in the 32 most recently changed Station and Project views.
  'station-starter-work-operations-v1', // Exact Starter Work retry-operation evidence.
  'station-layout-tabs', // Per-layout navigation memory.
  'station:chat-drafts:v1', // Draft message content, not a setting.
  'station:chats-list-hidden:v1', // ChatsSplit remembers only whether the wide list is hidden. Showing it removes the marker. No chat IDs or content.
  'station:unfinished-clean-up:v1', // What a page that was left too early leaves for the next one to finish (lib/clearAfterRefusal.ts): addresses and Station ids only, dropped once that is done. Not a setting, never sent.
  'station:pane-relations:v1', // Pane relationships side record (docs/design/pane-relationships.md): which pane opened which related pane, its target and Keep. Navigation/display state beside the arrangement, written only under an exclusive Web Lock; never a setting, a grant or a credential.
  'station:played-notification-sounds', // The last 20 notification ids whose sound this browser already played, so several open tabs do not play one twice (lib/notification-sounds.ts). Ids only, never sent, not a setting; the person's sound choices are saved elsewhere.
  'theme', // Read-only first-paint compatibility path; migrated and deleted by the envelope.
  'station-accent-color', // Read-only first-paint compatibility path; migrated and deleted by the envelope.
  'station-branding-name-v1', // The App's last name for first paint; shown as text, replaced by the server's answer.
  'station-branding-theme-v1', // Validated branding cache for first paint; re-validated on read. Server data, not a device setting.
  'station-appearance-v1', // The mode and color theme this device last rendered and whether the account supplied them, so startup-theme.js can paint a signed-in person's appearance before first paint. A render cache, not a setting: nothing edits it and the account's answer replaces it (lib/appearance-cache.ts).
  'station-custom-appearance-v1', // The person's custom appearance text the server last accepted, so main.tsx can paint it before first render. Re-parsed and re-sanitized on read, and the server's answer replaces it. Server data, not a device setting (lib/custom-appearance/controller.ts).
  'station.settled-heights.v1', // Bounded (48) presentation memory of the pixel height a data-shaped section last settled at, so its loading state holds that height on the next launch (lib/settled-height.ts). Section id to whole pixels; no content, not a setting, never sent.
  'station-task-proposals-accepted', // Last 200 accepted proposal ids per device, scoped by authority. Only reserves the compact card while links load.
  'station-task-proposals-not-now', // Which offered Tasks this device answered with "Not now" (bounded to 200 chat and turn ids), so the card stays folded after a reload (lib/task-proposal-answer.ts). No content, not a setting, never sent.
  'station-startup-mark', // The channel mark the native host last reported, so startup-theme.js can paint the splash before the report arrives. Host identity, not a setting.
] as const;

// Known accepted limitation ( 2, accepted-with-rationale): this is
// a syntax gate against ACCIDENTAL drift, not adversarial evasion — an aliased
// receiver (`const s = window.localStorage; s.setItem(...)`) escapes it. The
// allowlisted modules therefore export only semantic-id helpers that derive
// their storage keys internally, so the allowlist cannot be laundered through
// a re-exported raw-key writer.
const ALLOWED_COMPUTED_KEY_FILES = new Set([
  'utils/retired-activity-storage.ts', // Module-private prefix; removes only legacy Activity keys, with no caller-supplied keys.
  'lib/kept-text.ts', // What is typed on Home, a Project page or in New chat, until its chat has started: one record per window and place, named by the signed-in person's namespace. Content of the person's own, never a setting or credential; the module derives the key itself.
  'lib/text-is-kept.ts', // Reads the records of lib/kept-text.ts under their own prefix, to tell whether a text is kept; no caller-supplied keys, writes nothing.
  'lib/project-onboarding-recovery.ts', // Exact Project creation/import recovery pointers derive keys from Station authority and Project/request identities; no public raw-key writer.
  'components/chat-dock/conversationContextBoundaryUiState.ts', // Boundary UI state is scoped by conversation id; `key` is module-private and every export takes the semantic id, never a raw key.
  'components/BrandingThemeBridge.tsx', // One private helper writes the App's look and name under the two station-branding keys above; nothing else can name a key.
  'components/SplitPaneLayout.tsx', // Pane geometry is scoped by the caller-provided pane id.
  'components/split-pane-metrics.ts', // Shared pane restoration reads the same pane-id-scoped geometry key.
  'components/notifications/for-you-seen.ts', // Up to when this device has shown "For you", for the bell's dot: one time under a module-private prefix for each Station address and person, no content. Every write replaces the last, so it grows only with the Stations and people used here. Exports take notifications, never a raw key. Not a setting and never sent.
  'components/updates/usePostUpdateChangelog.ts', // Last observed installed app version (module-private `station.release-notes.last-version`), optionally suffixed by the connected server identity; presentation bookkeeping only, and the hook accepts a server identity, never a raw key.
  'core/remotePluginBundleConsent.ts', // Consent is scoped by the normalized remote plugin origin.
  'platform/native/deliveryFeed.ts', // The alert cursor is scoped by the feed's scope key; the prefix is module-private and only the default deps read or write it.
  'utils/activity-snooze-store.ts', // Authority-partitioned snooze map; storageKey is private and exported operations accept work-item identity and namespace, never a raw key.
  'utils/pending-chat-pins.ts', // Pins not yet confirmed by the Station, partitioned by verified authority. No caller-supplied storage keys.
  'utils/pending-chat-snoozes.ts', // Pending chat actions partitioned by verified authority. No caller-supplied storage keys.
  'pages/inbox/remembered-project.ts', // The Inbox's last Project filter; one slug under a module-private, authority-scoped key.
  'utils/inbox-pin-store.ts', // Bounded, authority-partitioned pins with private storage keys.
  'views/home/home-card-sizes.ts', // How many rows and which charts each part of Home had last time, so the first paint keeps their room; seven counts under 1000, two known chart names and when it last looked, no content. One entry per Station address opened here, never removed. The prefix is module-private and every export takes the Station's address, never a raw key. Not a setting and never sent.
  'views/home/home-viewer.ts', // Whose Home this device showed last, `Owner` or `Member`, so an invited person does not get the owner's page while the Station can't say who is looking. It only picks the page and grants nothing; any other value is ignored. The prefix is module-private and the export takes the Station's address, never a raw key. One word per Station address opened here, never removed, so it grows only with those addresses. Not a setting and never sent.
  'utils/home-card-dismissals.ts', // Which Home cards this device closed, kept per verified Station: the key is `[module-private prefix, authority namespace]` and never leaves the module, every export takes a semantic card id and namespace, and with no verified authority nothing is read or written. Bounded to five known card ids, not a setting and never sent to the server.
  'utils/inbox-dismissal-store.ts', // Authority-partitioned bounded dismissal map; storageKey is private and exported operations accept work-item identity and namespace, never a raw key.
  'views/settings/account-sharing-review-draft.ts', // Interrupted native sharing review: only the proposed choice and its expiry, keyed by Station address and operator namespace. Removed when the dialog finishes or the draft is taken; an expired draft is discarded on read. Not a setting, never a review URL or decision grant.
]);

function productionFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : productionFiles(full);
    }
    return /\.(?:ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

function literalConstants(sourceFile: ts.SourceFile): Map<string, string> {
  const constants = new Map<string, string>();
  sourceFile.forEachChild((node) => {
    if (!ts.isVariableStatement(node)) return;
    for (const declaration of node.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.initializer &&
        ts.isStringLiteralLike(declaration.initializer)
      ) {
        constants.set(declaration.name.text, declaration.initializer.text);
      }
    }
  });
  return constants;
}

function productionLiteralConstants(): Map<string, string> {
  const values = new Map<string, Set<string>>();
  for (const file of productionFiles(SOURCE_ROOT)) {
    const sourceFile = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    for (const [name, value] of literalConstants(sourceFile)) {
      const namedValues = values.get(name) ?? new Set<string>();
      namedValues.add(value);
      values.set(name, namedValues);
    }
  }
  return new Map(
    [...values]
      .filter(([, namedValues]) => namedValues.size === 1)
      .map(([name, namedValues]) => [name, [...namedValues][0]]),
  );
}

function rawLocalStorageUsage(): {
  keys: string[];
  unallowlistedComputedKeys: string[];
} {
  const keys = new Set<string>();
  const unallowlistedComputedKeys: string[] = [];
  const knownProductionConstants = productionLiteralConstants();
  for (const file of productionFiles(SOURCE_ROOT)) {
    if (
      path.relative(SOURCE_ROOT, file).split(path.sep).join('/') ===
      'lib/device-settings-store.ts'
    ) {
      continue;
    }
    const sourceFile = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const constants = literalConstants(sourceFile);
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ['getItem', 'setItem', 'removeItem'].includes(
          node.expression.name.text,
        ) &&
        /(?:^|\.)localStorage$/.test(
          node.expression.expression.getText(sourceFile),
        )
      ) {
        const key = node.arguments[0];
        if (ts.isStringLiteralLike(key)) keys.add(key.text);
        else if (ts.isIdentifier(key) && constants.has(key.text))
          keys.add(constants.get(key.text)!);
        else if (ts.isIdentifier(key) && knownProductionConstants.has(key.text))
          keys.add(knownProductionConstants.get(key.text)!);
        else {
          const relativeFile = path
            .relative(SOURCE_ROOT, file)
            .split(path.sep)
            .join('/');
          if (!ALLOWED_COMPUTED_KEY_FILES.has(relativeFile)) {
            const { line } = sourceFile.getLineAndCharacterOfPosition(
              key?.getStart(sourceFile) ?? node.getStart(sourceFile),
            );
            unallowlistedComputedKeys.push(
              `${relativeFile}:${line + 1} ${node.expression.name.text}(${key?.getText(sourceFile) ?? '<missing>'})`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return {
    keys: [...keys].sort(),
    unallowlistedComputedKeys: unallowlistedComputedKeys.sort(),
  };
}

describe('raw localStorage policy', () => {
  test('enumerates the exact allowed production keys outside device settings', () => {
    const usage = rawLocalStorageUsage();
    expect(usage.keys).toEqual([...ALLOWED_RAW_LOCAL_STORAGE_KEYS].sort());
    expect(
      usage.unallowlistedComputedKeys,
      'Computed localStorage keys must be confined to an explicitly allowlisted module',
    ).toEqual([]);
  });
});
