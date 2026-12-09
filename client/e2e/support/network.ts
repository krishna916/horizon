import type { Page, Route } from '@playwright/test';

/** Holds the first matching request until released, then lets it reach the real server. */
export async function holdRequest(
  page: Page,
  urlPattern: string | RegExp
): Promise<{ released: () => void; seen: Promise<void> }> {
  let firstRequestSeen = false;
  let resolveRelease!: () => void;
  let resolveSeen!: () => void;
  const releaseGate = new Promise<void>((resolve) => {
    resolveRelease = resolve;
  });
  const seen = new Promise<void>((resolve) => {
    resolveSeen = resolve;
  });

  const handler = async (route: Route) => {
    if (firstRequestSeen) {
      await route.continue();
      return;
    }

    firstRequestSeen = true;
    await page.unroute(urlPattern, handler);
    resolveSeen();
    await releaseGate;
    // The app may cancel the held request (e.g. a newer session change) or the page may close;
    // either way there is nothing left to forward.
    await route.continue().catch(() => undefined);
  };

  await page.route(urlPattern, handler);
  return { released: resolveRelease, seen };
}
