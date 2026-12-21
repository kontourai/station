/** Default messages with stable IDs and named substitutions. */
export const enUSCatalog = {
  'settings.resetPreference': 'Reset {target} to default',
  'sidebar.home': '{product} home',
  'sidebar.account': 'Profile and settings: {initials}',
  'sidebar.attention': '{name}, needs attention',
  'sidebar.archived': 'Archived ({count})',
  'project.empty': 'A new, empty workspace on {station}',
  'project.folder': 'A folder already on {station}',
  'project.folderLabel': 'Folder on {station}',
  'chat.project': 'Project: {project}',
  'chat.removeFile': 'Remove {file}',
  'inbox.noResults': 'No chats match “{query}”',
  'inbox.noProjectResults': 'No chats match “{query}” in {project}',
  'palette.ask': 'Ask Station: “{query}”',
  'palette.askAbout': 'Ask Station about “{query}”',

  'project.options': 'description, runs on {station}',
  'project.cloneOptions': 'branch, subfolder, description, runs on {station}',
  'engine.use': 'Use {name}',
  'engine.add': 'Add {name}',
  'engine.signIn': 'Sign in to {name}',
  'engine.found': 'Station found {engines} on {host}.',
  'engine.signInNeeded': 'Engines waiting for sign-in: {count}.',
  'chat.sendTo': 'Send to {name}',
  'schedule.time': '{days} at {time}',
  'theme.light': 'Switch to light mode',
  'theme.dark': 'Switch to dark mode',
  'route.loading': 'Loading view',
  'route.pending.title': 'This view is taking longer to load.',
  'route.pending.connectionTitle': 'Check your Station connection.',
  'route.chunk.title': 'Couldn’t download this view.',
  'route.chunk.description':
    '{product} may have been updated since this tab opened. Reload to get the current version.',
  'route.chunk.action': 'Reload Station',
  'route.chunk.offlineTitle': 'This view isn’t saved on this device.',
  'route.chunk.offlineDescription':
    'You’re offline and haven’t opened this view since {product} last updated. Reload when you’re back online.',
  'route.authority.title': 'This view isn’t available to you.',
  'route.authority.description':
    'You don’t have access to this view. Check which connection you’re using.',
  'route.authority.reviewAction': 'Review connection',
  'route.generic.title': 'This view stopped working.',
  'route.generic.description':
    'Retry reloads only this view. Nothing else is affected.',
  'route.retryAction': 'Retry',
  'route.troubleshootAction': 'Troubleshoot',
  'route.moreActions': 'More actions for this view',
  // Citations: the floating button, the phone pill, and the label the
  // native selection menu shows (sent to the shell by the page).
  'citation.cite': 'Cite',
  'citation.pending': 'Citing…',
  'citation.selectedText': 'Selected text',
  'citation.citeSelection': 'Cite selection',
} as const;

export type MessageKey = keyof typeof enUSCatalog;
