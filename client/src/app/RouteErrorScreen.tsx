import { useNavigate } from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

const ERROR_DESCRIPTION =
  "Something went wrong. Changes on this page that weren't saved yet may be lost.";

export function RouteErrorScreen({ error }: ErrorComponentProps) {
  const navigate = useNavigate();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const [renderAsMain, setRenderAsMain] = useState<boolean | null>(null);

  useLayoutEffect(() => {
    if (renderAsMain !== null) return;
    setRenderAsMain(containerRef.current?.closest('main') === null);
  }, [renderAsMain]);

  useLayoutEffect(() => {
    if (renderAsMain === null) return;
    const activeElement = document.activeElement;
    if (activeElement === document.body || activeElement === null || !activeElement.isConnected) {
      headingRef.current?.focus();
    }
  }, [renderAsMain]);

  useEffect(() => {
    console.error(error);
  }, [error]);

  const content = (
    <section
      aria-labelledby="route-error-heading"
      className="w-full max-w-2xl rounded-lg border border-border bg-background p-6 sm:p-8"
    >
      <div className="flex flex-col gap-5">
        <div className="space-y-3">
          <h1
            ref={headingRef}
            id="route-error-heading"
            tabIndex={-1}
            className="!m-0 !text-3xl !leading-tight !tracking-tight font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            This page couldn't load
          </h1>
          <p className="m-0 text-base leading-7 text-foreground">{ERROR_DESCRIPTION}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="button" onClick={() => window.location.reload()}>
            Reload page
          </Button>
          <Button type="button" variant="outline" onClick={() => void navigate({ to: '/' })}>
            Go to Home
          </Button>
        </div>
      </div>
    </section>
  );

  const containerClassName = renderAsMain
    ? 'flex min-h-dvh w-full items-center justify-center bg-background px-6 py-10 text-foreground'
    : 'flex w-full justify-center px-6 py-12 sm:py-16 text-foreground';

  if (renderAsMain) {
    return (
      <main
        ref={(element) => {
          containerRef.current = element;
        }}
        className={containerClassName}
      >
        {content}
      </main>
    );
  }

  return (
    <div
      ref={(element) => {
        containerRef.current = element;
      }}
      className={containerClassName}
    >
      {content}
    </div>
  );
}
