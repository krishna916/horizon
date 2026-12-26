import { createFileRoute } from '@tanstack/react-router';
import { useRef } from 'react';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';

export const Route = createFileRoute('/_authenticated/today')({
  component: TodayPlaceholder,
});

function TodayPlaceholder() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/today', () => headingRef.current);

  return (
    <div className="p-8">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-2xl font-semibold mb-4 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Today
      </h2>
      <p className="text-muted-foreground">Today Workspace (Placeholder)</p>
    </div>
  );
}
