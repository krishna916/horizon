import type { ComponentProps, ReactNode } from 'react';

interface TaskPanelShellProps {
  readonly children: ReactNode;
  readonly ariaLabel?: string;
  readonly onFocusCapture?: ComponentProps<'section'>['onFocusCapture'];
}

export function TaskPanelShell({
  children,
  ariaLabel = 'Task details',
  onFocusCapture,
}: TaskPanelShellProps) {
  return (
    <section
      aria-label={ariaLabel}
      className="flex h-full min-h-0 flex-col overflow-hidden border-l border-border bg-background"
      onFocusCapture={onFocusCapture}
    >
      {children}
    </section>
  );
}
