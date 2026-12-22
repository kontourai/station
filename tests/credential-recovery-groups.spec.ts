import {
  AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  type AuthorityObservation,
} from '@kontourai/station-contracts/authority-observation';
import { expect, type Page, test } from '@playwright/test';
import { E2E_STATION_COMPATIBILITY } from './helpers/current-station-contract';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const CANARY_SECRET = 'credential-canary-never-render';

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

type RecoveryState = {
  profiles: Array<{ ref: string; label?: string }>;
  group: { profileRefs: string[]; enrolledProfileRefs: string[] };
  policy: { automatic: boolean };
  application: {
    capability: 'restart_resume' | 'unsupported';
    activeProfileRef?: string;
    pendingProfileRef?: string;
    outcome?: 'adopted' | 'rolled_back';
  };
};

async function seedCredentialRecoveryRoutes(
  page: Page,
  options: { capability?: 'restart_resume' | 'unsupported' } = {},
) {
  // This spec owns credential recovery, not first-run engine selection. Keep
  // the independently tested onboarding overlay from intercepting controls.
  await page.addInitScript(() => {
    window.localStorage.setItem('station:onboarding-setup-dismissed', '1');
  });
  const recovery: RecoveryState = {
    profiles: [{ ref: 'backup-profile', label: 'Backup profile' }],
    group: { profileRefs: ['backup-profile'], enrolledProfileRefs: [] },
    policy: { automatic: false },
    application: {
      capability: options.capability ?? 'restart_resume',
      activeProfileRef: 'primary-profile',
      pendingProfileRef: 'pending-profile',
    },
  };
  let applyCount = 0;
  const runtime = {
    id: 'claude',
    kind: 'agent',
    type: 'claude',
    name: 'Claude Code',
    enabled: true,
    status: 'ready',
    description: 'Mocked Claude Code engine.',
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: {
      executionClass: 'connected',
      providerLabel: 'Claude Code',
      // Credential profiles must remain visible even when this older base
      // app-home toggle is off.
      useAppHome: false,
    },
    setup: { state: 'ready', detected: true, configured: false },
  };

  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill(
      json({
        schemaVersion: 1,
        environmentId: ENVIRONMENT_ID,
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        compatibility: E2E_STATION_COMPATIBILITY,
      }),
    ),
  );
  await page.route('**/events', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const { pathname: path } = url;
    const method = route.request().method();
    const credentialRecoveryPrefix =
      '/api/connections/agent/claude/credential-recovery';

    if (path === '/api/auth/status') {
      await route.fulfill(json({ authenticated: true, user: null }));
      return;
    }
    if (path === '/api/system/identity') {
      await route.fulfill(
        json({
          environmentId: ENVIRONMENT_ID,
          instanceId: 'credential-recovery-fixture',
          bootId: 'credential-recovery-boot',
          sha: '1111111111111111111111111111111111111111',
        }),
      );
      return;
    }
    if (path === '/api/system/status') {
      await route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: {},
          },
          capabilities: { chat: { ready: true, source: 'mock' } },
        }),
      );
      return;
    }
    if (path === '/api/system/capabilities') {
      await route.fulfill(
        json({ runtime: 'mock', voice: { stt: [], tts: [] }, scheduler: true }),
      );
      return;
    }
    if (path === '/api/branding') {
      await route.fulfill(json({ success: true, data: {} }));
      return;
    }
    if (path === '/api/connections/agents') {
      await route.fulfill(json({ success: true, data: [runtime] }));
      return;
    }
    if (path === '/api/connections/claude') {
      await route.fulfill(json({ success: true, data: runtime }));
      return;
    }
    if (path === '/api/connections/agent/claude/app-home') {
      await route.fulfill(
        json({
          success: true,
          data: {
            exists: false,
            authState: 'unknown',
            keychainAuthPossible: false,
          },
        }),
      );
      return;
    }
    if (path === credentialRecoveryPrefix && method === 'GET') {
      await route.fulfill(json({ success: true, data: recovery }));
      return;
    }
    if (path === `${credentialRecoveryPrefix}/profiles` && method === 'POST') {
      const body = route.request().postDataJSON() as {
        ref: string;
        label?: string;
      };
      const existing = recovery.profiles.find(
        (profile) => profile.ref === body.ref,
      );
      if (existing) {
        existing.label = body.label;
      } else {
        recovery.profiles.push({ ref: body.ref, label: body.label });
        recovery.group.profileRefs.push(body.ref);
      }
      await route.fulfill(json({ success: true, data: recovery }));
      return;
    }
    const enrollment = path.match(
      /^\/api\/connections\/agent\/claude\/credential-recovery\/profiles\/([^/]+)\/enrollment$/,
    );
    if (enrollment && method === 'PUT') {
      const ref = decodeURIComponent(enrollment[1]);
      const body = route.request().postDataJSON() as { enrolled: boolean };
      recovery.group.enrolledProfileRefs = body.enrolled
        ? [...new Set([...recovery.group.enrolledProfileRefs, ref])]
        : recovery.group.enrolledProfileRefs.filter((entry) => entry !== ref);
      await route.fulfill(json({ success: true, data: recovery }));
      return;
    }
    if (path === `${credentialRecoveryPrefix}/policy` && method === 'PUT') {
      const body = route.request().postDataJSON() as { automatic: boolean };
      recovery.policy.automatic = body.automatic;
      await route.fulfill(json({ success: true, data: recovery }));
      return;
    }
    const profileAction = path.match(
      /^\/api\/connections\/agent\/claude\/credential-recovery\/profiles\/([^/]+)\/(import|apply)$/,
    );
    if (profileAction && method === 'POST') {
      const [, encodedRef, action] = profileAction;
      const ref = decodeURIComponent(encodedRef);
      if (action === 'import') {
        const body = route.request().postDataJSON() as {
          includeCredentials: boolean;
        };
        expect(body.includeCredentials).toBe(false);
        await route.fulfill(
          json({
            success: true,
            data: {
              outcome: 'completed',
              copied: ['settings.json', 'commands.json'],
              skipped: [{ path: CANARY_SECRET, reason: 'excluded' }],
              provenanceUpdated: true,
            },
          }),
        );
        return;
      }
      const body = route.request().postDataJSON() as { confirmed: boolean };
      expect(body.confirmed).toBe(true);
      applyCount += 1;
      recovery.application = {
        capability: recovery.application.capability,
        activeProfileRef: applyCount === 1 ? ref : 'primary-profile',
        outcome: applyCount === 1 ? 'adopted' : 'rolled_back',
      };
      await route.fulfill(json({ success: true, data: recovery.application }));
      return;
    }
    if (path === '/api/connections' && method === 'GET') {
      await route.fulfill(json({ success: true, data: [runtime] }));
      return;
    }
    // Every credential entry row mounts its own `CredentialProfileEnrolment`
    // (`views/AgentConnectionView.tsx:1278-1285`), inside the Advanced
    // `<details>` whose children React renders even while collapsed. The SDK
    // hands the route's payload straight through
    // (`packages/sdk/src/query-domains/workspaceConnections.ts:878-892`,
    // `result.data ?? {}` cast, no validation), so the catch-all's `[]` became
    // `{}`, passed the `error || !data` guard, and `data.command.command`
    // (`views/CredentialProfileEnrolment.tsx:73`) threw — taking the whole
    // route into its error boundary, which is why the Advanced disclosure could
    // not be found. Shape from `src-server/routes/connections/app-home.ts`;
    // `profileDir` is stripped client-side and is deliberately not modelled.
    const enrolmentStatus = path.match(
      /^\/api\/connections\/agent\/[^/]+\/enrolment\/[^/]+$/,
    );
    if (enrolmentStatus && method === 'GET') {
      await route.fulfill(
        json({
          success: true,
          data: {
            authState: 'unauthenticated',
            detail: 'Not logged in',
            command: {
              command: 'claude',
              args: ['auth', 'login'],
              env: { CLAUDE_CONFIG_DIR: '/managed/app-home' },
              description: 'Sign in to Claude for this credential entry.',
            },
          },
        }),
      );
      return;
    }
    // The engine page's account card and Activity read three more things before
    // anything under Advanced is reachable. The catch-all's `[]` failed each of
    // them: the SDK parses the authority read closed, so the page said it could
    // not check access and never mounted the account controls, and a rollup
    // with no `rows` threw inside the Activity card. The caller here is the
    // Station operator, whose bearer is verified (`kind: 'operator'` carries no
    // other field), so account and activity management are both open.
    if (path === '/api/auth/authority' && method === 'GET') {
      await route.fulfill(
        json({
          schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
          environmentId: ENVIRONMENT_ID,
          principal: { kind: 'human', id: 'human:local:operator' },
          grant: { kind: 'operator' },
        } satisfies AuthorityObservation),
      );
      return;
    }
    // The account inventory (`engineAccountsSchema`, strict): the one default
    // account, signed in, with the sign-in method the engine reports.
    if (path === '/api/connections/agent/claude/accounts' && method === 'GET') {
      await route.fulfill(
        json({
          success: true,
          data: {
            engine: 'claude',
            activeProfileRef: null,
            allowed: { signIn: true },
            accounts: [
              {
                ref: null,
                label: 'Default account',
                authState: 'authenticated',
                login: 'browser-code',
                signInAllowed: true,
              },
            ],
          },
        }),
      );
      return;
    }
    // Its allowance (`engineAccountUsageSchema`): one reported window, no
    // history yet.
    if (
      path === '/api/connections/agent/claude/account-usage' &&
      method === 'GET'
    ) {
      await route.fulfill(
        json({
          success: true,
          data: {
            status: 'ok',
            fetchedAt: '2026-12-05T10:00:00.000Z',
            planLabel: 'Team',
            windows: [{ id: 'weekly', label: 'Weekly', usedPercent: 27 }],
            exhausted: false,
          },
        }),
      );
      return;
    }
    // The engine's activity rollup: a complete window in which nothing ran, so
    // Activity says so. `rows` and `coverage` are what the card reads.
    if (path === '/api/analytics/usage-rollup' && method === 'GET') {
      const window = { from: '2026-11-29', to: '2026-12-05' };
      await route.fulfill(
        json({
          success: true,
          data: {
            window,
            coverage: [{ stationId: 'fixture', state: 'complete', window }],
            receipts: [],
            rows: [],
          },
        }),
      );
      return;
    }
    // The shell's own reads keep their real shapes; an empty array for
    // attention crashes every page before this section renders.
    if (await fulfillStationShellRead(route)) return;
    await route.fulfill(json({ success: true, data: [] }));
  });
  return { recovery };
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'narrow', width: 390, height: 844 },
]) {
  test(`credential profile management is manual-first at ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const fixture = await seedCredentialRecoveryRoutes(page);
    await page.goto('/customize/engines/claude');

    // archive#1359 moved implementation-level engine controls behind the detail
    // view's Advanced disclosure. Credential profiles remain available there;
    // open the intentional disclosure rather than treating the new default
    // presentation as a missing recovery surface.
    // The shared disclosure toggle, closed until it is pressed.
    const advanced = page.getByRole('button', {
      name: 'Advanced',
      exact: true,
    });
    await expect(advanced).toHaveAttribute('aria-expanded', 'false');
    await advanced.click();
    await expect(advanced).toHaveAttribute('aria-expanded', 'true');

    await expect(page.getByRole('heading', { name: 'Accounts' })).toBeVisible();
    await expect(
      page.getByRole('checkbox', {
        name: /Run sessions in a Station-managed app home/,
      }),
    ).not.toBeChecked();
    await expect(
      page.getByText('Pending verification: pending-profile'),
    ).toBeVisible();
    await expect(
      page.getByRole('checkbox', {
        name: /Switch to a backup account when this one hits/,
      }),
    ).not.toBeChecked();
    // Finish the pre-existing staged attempt before exercising a new manual
    // application. The product deliberately disables competing applications
    // while a candidate is pending.
    delete fixture.recovery.application.pendingProfileRef;
    await page.reload();
    // Closed again after a reload: it opens when it is pressed.
    await expect(advanced).toHaveAttribute('aria-expanded', 'false');
    await advanced.click();
    await expect(page.getByRole('heading', { name: 'Accounts' })).toBeVisible();

    await page
      .getByRole('textbox', { name: 'Account reference' })
      .fill('new-profile');
    await page
      .getByRole('textbox', { name: 'Account label' })
      .fill('New profile');
    // The account card above also offers Add account; this is the recovery
    // section's own form, so name the section.
    await page
      .locator('.credential-recovery')
      .getByRole('button', { name: 'Add account' })
      .click();
    await expect(page.getByText('New profile', { exact: true })).toBeVisible();

    const backup = page.locator('.credential-recovery__profile', {
      hasText: 'Backup profile',
    });
    await backup
      .getByRole('textbox', { name: 'Label for backup-profile' })
      .fill('Renamed backup');
    await backup.getByRole('button', { name: 'Save label' }).click();
    await expect(
      page.getByText('Renamed backup', { exact: true }),
    ).toBeVisible();
    const renamedBackup = page.locator('.credential-recovery__profile', {
      hasText: 'Renamed backup',
    });
    const enrollmentCheckbox = renamedBackup.getByRole('checkbox', {
      name: 'Use as backup',
    });
    // This is a mutation-controlled input: the checked state is committed
    // only after the server projection returns. The press is an ordinary one
    // on the checkbox itself, not on its label's text.
    await enrollmentCheckbox.click();
    await expect(enrollmentCheckbox).toBeChecked();

    await page
      .getByRole('button', { name: 'Import into Renamed backup' })
      .click();
    const importResult = page.getByRole('status', {
      name: 'Import result',
    });
    await expect(importResult).toContainText(
      'Import finished: 2 items copied, 1 item skipped.',
    );
    await expect(importResult).toContainText(
      'This account is marked as imported.',
    );
    await expect(page.getByText(CANARY_SECRET)).toHaveCount(0);
    await expect(page.getByText('settings.json')).toHaveCount(0);

    await renamedBackup
      .getByRole('button', { name: 'Switch to this account' })
      .click();
    await expect(
      page.getByText(
        /One engine turn checks this account first and may be billed/,
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Check and switch' }).click();
    await expect(page.getByText('Switched accounts.')).toBeVisible();

    // A later failure must name rollback, never report success.
    await renamedBackup
      .getByRole('button', { name: 'Switch to this account' })
      .click();
    await page.getByRole('button', { name: 'Check and switch' }).click();
    await expect(
      page.locator('.credential-recovery__outcome[role="alert"]'),
    ).toContainText('Account not changed. The switch was undone.');
  });
}

test('unsupported credential profile capability fails closed', async ({
  page,
}) => {
  await seedCredentialRecoveryRoutes(page, { capability: 'unsupported' });
  await page.goto('/customize/engines/claude');

  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  const recovery = page.locator('.credential-recovery');

  await expect(
    recovery.getByText('Not supported', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('checkbox', {
      name: /Switch to a backup account when this one hits/,
    }),
  ).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Switch to this account' }),
  ).toBeDisabled();
});
