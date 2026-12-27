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

async function fallbackUnlessGone(route: Route): Promise<void> {
  try {
    await route.fallback();
  } catch (error) {
    if (!isGoneRoute(error)) throw error;
  }
}

/**
 * Holds matching requests until released, then lets each reach the real server. Holding all later
 * matches matters when the app cancels and re-issues a request.
 * `passThroughCount` lets the first matching requests reach the server before later ones are held.
 * `method` limits holding to one HTTP method; other methods are left to earlier routes.
 * `fallbackToNextRoute` lets a released request reach an earlier mocked route instead of the server.
 */
export async function holdRequest(
  page: Page,
  urlPattern: string | RegExp,
  passThroughCount = 0,
  method?: string,
  options: { readonly fallbackToNextRoute?: boolean } = {}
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
    if (method !== undefined && route.request().method() !== method) {
      await route.fallback();
      return;
    }
    if (passedThroughCount < passThroughCount) {
      passedThroughCount += 1;
      await continueUnlessGone(route);
      return;
    }
    resolveSeen();
    await releaseGate;
    if (options.fallbackToNextRoute) await fallbackUnlessGone(route);
    else await continueUnlessGone(route);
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

/**
 * Answers the first `times` matching requests of `method` with an HTTP 500, then lets the rest
 * reach the real server. With `hold`, each failure waits for `released()` before it is sent, so a
 * test can act while the request is outstanding.
 */
export async function failRequests(
  page: Page,
  urlPattern: string | RegExp,
  method: string,
  options: { readonly times?: number; readonly hold?: boolean } = {}
): Promise<{ released: () => void; failures: () => number; seen: Promise<void> }> {
  const times = options.times ?? 1;
  let failed = 0;
  let resolveRelease!: () => void;
  let resolveSeen!: () => void;
  const releaseGate = options.hold
    ? new Promise<void>((resolve) => {
        resolveRelease = resolve;
      })
    : Promise.resolve();
  if (!options.hold) resolveRelease = () => undefined;
  const seen = new Promise<void>((resolve) => {
    resolveSeen = resolve;
  });

  await page.route(urlPattern, async (route) => {
    if (route.request().method() !== method) {
      await route.fallback();
      return;
    }
    if (failed >= times) {
      await continueUnlessGone(route);
      return;
    }
    failed += 1;
    resolveSeen();
    await releaseGate;
    try {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Injected failure' }),
      });
    } catch (error) {
      if (!isGoneRoute(error)) throw error;
    }
  });
  return { released: resolveRelease, failures: () => failed, seen };
}
