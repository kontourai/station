/**
 * The "Ask to add" dialog loads on demand: only a person who is not the
 * operator opens it, so it stays out of the Apps chunk the operator loads.
 */
export const loadAskToAddPluginModal = () => import('./AskToAddPluginModal');
