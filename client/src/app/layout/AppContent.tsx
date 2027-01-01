import type { ReactNode } from 'react';

interface AppContentProps {
  children: ReactNode;
}

export function AppContent({ children }: AppContentProps) {
  return (
    <main className="relative min-h-0 min-w-0 flex-1 overflow-y-auto bg-background">
      {children}
    </main>
  );
}
