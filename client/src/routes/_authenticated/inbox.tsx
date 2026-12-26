import { createFileRoute } from '@tanstack/react-router';
import { useRef } from 'react';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';

export const Route = createFileRoute('/_authenticated/inbox')({
  component: InboxPlaceholder,
});

function InboxPlaceholder() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/inbox', () => headingRef.current);

  return (
    <div className="p-8">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-2xl font-semibold mb-4 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Inbox
      </h2>
      <p className="text-muted-foreground">Inbox review (Placeholder)</p>
    </div>
  );
}
