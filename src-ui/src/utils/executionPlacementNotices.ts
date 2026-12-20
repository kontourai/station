// Shared by the Project picker, Task launcher and Computers. The startup
// catalog needs only the routing rules, and never renders these notices.
export const AMBIGUOUS_SSH_NOTICE =
  'Multiple SSH folders for this Station. Keep one in Computers to run Tasks.';

export const MISSING_ENVIRONMENT_NOTICE =
  "This project's saved environment is not available in the current list. Its selection is preserved; choose another environment or repair the connection.";
export const ENVIRONMENTS_UNAVAILABLE_NOTICE =
  'Saved environments are unavailable right now. The configured environment is preserved until the inventory can be loaded.';
