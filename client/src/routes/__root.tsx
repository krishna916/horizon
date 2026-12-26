import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import { PageFocusProvider } from '@/lib/PageFocusProvider';

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  component: RootLayout,
});

function RootLayout() {
  return (
    <PageFocusProvider>
      <Outlet />
    </PageFocusProvider>
  );
}
