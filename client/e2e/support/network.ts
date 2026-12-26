import type { Page, Route } from '@playwright/test';

function isGoneRoute(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /already handled|Target page, context or browser has been closed/i.test(message);
}

async function continueUnlessGone(route: Route): Promise<void> {
  try {
    await route.continue();
  } catch (error) {
    // The app may cancel a held request, or the page may close, before it is continued.
    if (!isGoneRoute(error)) throw error;
  }
}

/**
 * Holds matching requests until released, then lets each reach the real server. Holding all later
 * matches matters when the app cancels and re-issues a request.
 * `passThroughCount` lets the first matching requests reach the server before later ones are held.
 */
export async function holdRequest(
  page: Page,
  urlPattern: string | RegExp,
  passThroughCount = 0
): Promise<{ released: () => void; seen: Promise<void> }> {
  let resolveRelease!: () => void;
  let resolveSeen!: () => void;
  const releaseGate = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const seen = new Promise<void>((resolve) => {
    resolveSeen = resolve;
  });
  let passedThroughCount = 0;

  const handler = async (route: Route) => {
    if (passedThroughCount < passThroughCount) {
      passedThroughCount += 1;
      await continueUnlessGone(route);
      return;
    }
    resolveSeen();
    await releaseGate;
    await continueUnlessGone(route);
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
