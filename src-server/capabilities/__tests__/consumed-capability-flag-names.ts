/**
 * The handshake flags `consumed-capability-flags.test.ts` pins to their
 * routes. That suite asserts its table rows are exactly this list, and
 * `client-capability-gates.scan.test.ts` fails when a client in packages/sdk
 * or src-ui gates on a flag missing from it. Shared here because a test file
 * may not export.
 */
export const TABLED_CAPABILITY_FLAGS: readonly string[] = Object.freeze([
  'peerChatTunnelV1',
  'personalAppOrder',
  'delegationLocalConversationV1',
  'delegationAttemptSettlement',
  'childWorkSteering',
  'connectionRoutes',
  'conversationStationHandoff',
  'conversationStationCheckpoint',
  'coordinatorSession',
  'eventStreamResume',
  'followUpAttachments',
  'newChatDefault',
  'pluginAgentEngines',
  'pluginPaneAppRemoval',
  'pluginPaneApps',
  'pluginLayoutApps',
  'pluginRegistryAgentEngines',
  'privateMemoryReview',
  'privateOperationalOutcomes',
  'projectSchedules',
  'pullRequestFeedback',
  'projectLibrary',
  'projectAgentInstructions',
  'projectViewPreferences',
  'projectRoomLive',
  'projectRoomCoordinator',
  'agentStewardship',
  'cliSessionGroups',
  'projectRoomMessageActions',
  'readMarkers',
  'remoteSessionHistory',
  'scheduledConversationTarget',
  'schedulerJobDisplayName',
  'sessionEventWindow',
  'sessionInventoryInputRead',
  'sessionPersonReads',
  'taskResume',
  'troubleshootPrepare',
  'usageConnectionFilters',
  'webPushNotifications',
]);
