/**
 * Who may change Station-wide plugin code and its configuration.
 *
 * Every plugin installed today is a Station plugin: one installation, its
 * settings, overrides and grants are shared by everyone on this Station, and
 * its screen code loads in-process in the operator's own window. So the
 * verbs that change what plugin code runs, or how it is configured, belong
 * to the operator alone:
 *
 * - preview, install, recover, update (legacy, rollout and registry) and
 *   uninstall (local and registry);
 * - settings, including secret fields, and contribution overrides;
 * - granting and withdrawing plugin permissions;
 * - Turn off and Turn on.
 *
 * The one predicate is "the operator in person, or one of the operator's
 * own devices, and never an agent": {@link isOperatorInPersonNotAgent},
 * which reads only what the auth boundary bound to the request. A person's
 * paired device, an Admin's device holding `coding:exec`, another Station's
 * delegation grant and Station's internal token are all refused.
 *
 * Refusal happens BEFORE any lookup, so the answer is the same for an
 * installed, a hidden and an absent plugin: it says nothing about which
 * plugins exist.
 *
 * Agents keep their proposal path: a refused agent caller gets the existing
 * {@link PLUGIN_PERSON_APPROVAL_REQUIRED} body, which tells it to propose
 * instead. A refused person gets {@link PLUGIN_OPERATOR_REQUIRED}, and asks
 * the operator through the same proposal route.
 *
 * TODO(authority principals): converge on the shared principal helper
 * (`isOperatorPrincipal` / `authorize(request, action, resource)`) once the
 * principal-resolution lane lands it on main. Until then this is the local
 * use of the existing coding-authority predicate.
 */
import type { Context, MiddlewareHandler } from 'hono';
import {
  isOperatorInPersonNotAgent,
  requestMayBeAnAgent,
} from '../../security/coding-authority.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../services/identity/principal-resolver.js';
import {
  forgetPluginInstallAttribution,
  recordPluginInstallAttribution,
} from '../../services/plugins/plugin-install-attribution.js';
import type { Logger } from '../../utils/logger.js';
import { errorMessage } from '../schemas/schemas.js';
import {
  isNonPersonCaller,
  PLUGIN_PERSON_APPROVAL_REQUIRED,
  refuseInternalControlCaller,
} from './plugin-person-approval.js';

/** The refusal code a person who is not the operator receives. */
export const PLUGIN_OPERATOR_REQUIRED = 'plugin-operator-required';

/**
 * Whether this request is the Station operator in person, or one of their
 * own devices, and not an agent. The single check for Station plugin
 * lifecycle and configuration.
 */
export function isStationPluginOperator(request: Request): boolean {
  return !isNonPersonCaller(request) && isOperatorInPersonNotAgent(request);
}

/**
 * The 403 for a caller that is not the Station operator, or null when the
 * request may proceed. Reads nothing but the request's bound principal.
 */
export function refuseUnlessStationPluginOperator(
  c: Context,
  what: string,
  refusal?: { persisted: false },
): Response | null {
  const nonPerson = refuseInternalControlCaller(c, what, refusal);
  if (nonPerson) return nonPerson;
  if (requestMayBeAnAgent(c.req.raw)) {
    return c.json(
      {
        success: false as const,
        ...refusal,
        code: PLUGIN_PERSON_APPROVAL_REQUIRED,
        error: `A person must approve this in Station: Station's agent tools cannot ${what}. They can propose it instead (propose_plugin_install, update_plugin or remove_plugin).`,
      },
      403,
    );
  }
  if (isOperatorInPersonNotAgent(c.req.raw)) return null;
  return c.json(
    {
      success: false as const,
      ...refusal,
      code: PLUGIN_OPERATOR_REQUIRED,
      error: `Only this Station's operator can ${what}. Ask them to add or change it from Apps.`,
    },
    403,
  );
}

/**
 * Route middleware form. Register it before body validation and before any
 * handler that reads the plugin inventory.
 */
export function stationPluginOperatorOnly(
  what: string,
  refusal?: { persisted: false },
): MiddlewareHandler {
  return async (c, next) => {
    const refused = refuseUnlessStationPluginOperator(c, what, refusal);
    if (refused) return refused;
    await next();
  };
}

/**
 * Record who installed what a successful install, update or recovery put in
 * place, with the Station scope (authority model v2 §4.3). The installer is
 * the principal the operator check admitted, so it is the operator.
 * TODO(authority principals): take the resolved principal from the shared
 * resolver once it lands, rather than deriving it from the operator check.
 *
 * A failure to write the record never fails the install it describes: the
 * record is display and audit data, not authority.
 */
export async function attributeStationPluginInstall(
  request: Request,
  projectHomeDir: string,
  value: {
    success?: unknown;
    plugin?: { name?: unknown };
    dependencies?: ReadonlyArray<{ id: string; status: string }>;
  },
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  if (value.success !== true || !isStationPluginOperator(request)) return;
  const names = [
    ...(typeof value.plugin?.name === 'string' ? [value.plugin.name] : []),
    ...(value.dependencies ?? [])
      .filter((dependency) => dependency.status === 'installed')
      .map((dependency) => dependency.id),
  ];
  try {
    await recordPluginInstallAttribution(
      projectHomeDir,
      names,
      LOCAL_OPERATOR_PRINCIPAL_ID,
    );
  } catch (error) {
    logger.warn('Plugin install attribution was not recorded', {
      error: errorMessage(error),
    });
  }
}

/** Forget a removed plugin's attribution; never fails the removal. */
export async function forgetStationPluginInstall(
  projectHomeDir: string,
  pluginName: string,
  logger: Pick<Logger, 'warn'>,
): Promise<void> {
  try {
    await forgetPluginInstallAttribution(projectHomeDir, pluginName);
  } catch (error) {
    logger.warn('Plugin install attribution was not cleared', {
      error: errorMessage(error),
    });
  }
}
