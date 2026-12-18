import { Button } from '@/components/ui/button';
import type { ReactNode } from 'react';

type MermaidPreviewStatusContentProps =
  | {
      readonly status: 'waiting' | 'loading' | 'ready';
      readonly message: string;
      readonly children?: ReactNode;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
      readonly onRetry?: () => void;
    };

export function MermaidPreviewStatusContent(props: MermaidPreviewStatusContentProps) {
  if (props.status === 'failed') {
    const retryable = props.onRetry !== undefined;

    return (
      <div
        role={retryable ? 'status' : 'alert'}
        aria-live={retryable ? 'polite' : 'assertive'}
        data-state="failed"
        className="mx-auto flex min-h-64 max-w-xl flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <p className="text-sm leading-6 text-muted-foreground">{props.message}</p>
        {retryable && (
          <Button type="button" variant="outline" onClick={props.onRetry}>
            Retry preview
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-state={props.status}
      className="relative flex min-h-64 flex-col gap-3"
    >
      <p className="text-sm text-muted-foreground">{props.message}</p>
      {props.children}
    </div>
  );
}

type MermaidPreviewStatusRegionProps = MermaidPreviewStatusContentProps;

export function MermaidPreviewStatusRegion(props: MermaidPreviewStatusRegionProps) {
  return (
    <section className="flex min-h-64 flex-col gap-4">
      <MermaidPreviewStatusContent {...props} />
    </section>
  );
}
