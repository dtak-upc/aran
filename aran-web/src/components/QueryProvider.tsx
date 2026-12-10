import { useEffect, type ReactNode } from 'react';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { queryClient as appClient, wireCacheInvalidation, type ChannelLike } from '@/services/queryClient';

/**
 * The query cache for everything below it (UI Tier C7), with its invalidation wired: writes this
 * tab announces, jobs that end, and both of those from other tabs of this browser
 * (`services/queryClient.ts`). The app mounts it once around the router; a test mounts it with a
 * client of its own and, where jsdom has no BroadcastChannel, `channel={null}`.
 */
export function QueryProvider({
  client = appClient,
  channel,
  children,
}: {
  client?: QueryClient;
  channel?: ChannelLike | null;
  children: ReactNode;
}) {
  useEffect(() => wireCacheInvalidation(client, { channel }), [client, channel]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
