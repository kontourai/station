import { tsImport } from 'tsx/esm/api';

const { checkUiMessages } = await tsImport(
  './check-ui-messages.ts',
  import.meta.url,
);
checkUiMessages();
