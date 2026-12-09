import type { Page, Route } from '@playwright/test';

function isGoneRoute(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already handled|Target page, context or browser has been closed/i.test(message);
}

/**
 * Holds every matching request until released, then lets each reach the real server.
 * Holding all of them (not just the first) matters when the app cancels and re-issues a request.
 */
export async function holdRequest(
  page: Page,
  urlPattern: string | RegExp
): Promise<{ released: () => void; seen: Promise<void> }> {
  let resolveRelease!: () => void;
  let resolveSeen!: () => void;
  const releaseGate = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const seen = new Promise<void>((resolve) => {
    resolveSeen = resolve;
  });

  const handler = async (route: Route) => {
    resolveSeen();
    await releaseGate;
    try {
      await route.continue();
    } catch (error) {
      // The app may cancel a held request, or the page may close, before release.
      if (!isGoneRoute(error)) throw error;
    }
  };

  await page.route(urlPattern, handler);
  return {
    released: () => {
      resolveRelease();
      void page.unroute(urlPattern, handler).catch(() => undefined);
    },
    seen,
  };
}

/**
 * Resolves once every request the page dispatched before this call has been reported, by
 * completing a later side-effect-free request. Use before asserting that no write was sent.
 */
export async function settleRequests(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await fetch('/', { cache: 'no-store' });
  });
}
