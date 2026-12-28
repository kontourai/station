/**
 * The metadata key a writer sets to `true` when the agent-activity card shows
 * the notification's event. It says where the event can be seen, never that it
 * was announced: Station cannot know whether a phone's card is on, so every
 * notification goes out as a push of its own and that one rings
 * (`getsNotificationPushes`). Only approval-inbox.ts and
 * turn-completion-notifications.ts may set it (notification-service.ts).
 */
export const ON_ACTIVITY_CARD_METADATA_KEY = 'onActivityCard';
