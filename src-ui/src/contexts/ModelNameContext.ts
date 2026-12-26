import { createContext, useContext } from 'react';
import { modelIdentityLabel } from '../utils/modelCapabilities';

/**
 * What to call a model id on the screen this wraps. The chat gives the name
 * from its own list of models, the one its bar and its message box read, so a
 * line under an answer says what they say. Without a list around it, the
 * readable id.
 */
export const ModelNameContext = createContext<
  (modelId: string | null | undefined) => string
>((modelId) => modelIdentityLabel(modelId));

export const useModelName = () => useContext(ModelNameContext);
