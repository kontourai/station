import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  type RenderHookOptions,
  type RenderOptions,
  render,
  renderHook,
} from '@testing-library/react';
import type { ComponentType, ReactNode } from 'react';
import { KeyboardShortcutsProvider } from '../../contexts/KeyboardShortcutsContext';

type Wrapper = ComponentType<{ children: ReactNode }>;

/**
 * What the app has around every chat list: a query cache, for the chats saved
 * as files, and the shortcuts, for the hint in the search field. A test's own
 * wrapper goes inside, so its own cache is the one the list reads.
 */
let client: QueryClient;

/** The search inside messages has answered: nothing there. */
export const nothingInMessages = (query: string) =>
  client.setQueryData(['message-search', query], { matches: [] });

function around(Inner?: Wrapper): Wrapper {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }) => (
    <QueryClientProvider client={client}>
      <KeyboardShortcutsProvider>
        {Inner ? <Inner>{children}</Inner> : children}
      </KeyboardShortcutsProvider>
    </QueryClientProvider>
  );
}

export const renderChatList = (
  ui: ReactNode,
  { wrapper, ...options }: Omit<RenderOptions, 'queries'> = {},
) => render(ui, { ...options, wrapper: around(wrapper as Wrapper) });

export const renderChatListHook = <Result, Props>(
  hook: (props: Props) => Result,
  { wrapper, ...options }: Omit<RenderHookOptions<Props>, 'queries'> = {},
) => renderHook(hook, { ...options, wrapper: around(wrapper as Wrapper) });
