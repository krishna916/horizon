import { createFileRoute } from '@tanstack/react-router';
import { useRef } from 'react';
import { usePageFocusTarget } from '@/lib/usePageFocusTarget';

export const Route = createFileRoute('/_authenticated/settings')({
  component: SettingsPlaceholder,
});

function SettingsPlaceholder() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageFocusTarget('/settings', () => headingRef.current);

  return (
    <div className="p-8">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-2xl font-semibold mb-4 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Settings
      </h2>
      <p className="text-muted-foreground">Settings (Placeholder)</p>
    </div>
  );
}
