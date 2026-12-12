export const SAFE_MODE_PATH = '/safe-mode';

// A fresh document always starts closed, including before authentication.
let browserBundlesAdmitted = false;
let browserBundlesEverAdmitted = false;

export function shellAdmitsPluginBundles(): boolean {
  return browserBundlesAdmitted;
}

export function setShellPluginAdmission(admitted: boolean): void {
  browserBundlesAdmitted = admitted;
  browserBundlesEverAdmitted ||= admitted;
}

export function shellNeedsCleanRecoveryDocument(): boolean {
  return browserBundlesEverAdmitted;
}

export const loadBuiltinHome = () => import('../views/HomeView');
export const loadBuiltinChat = () => import('../components/chat-dock/ChatDock');
