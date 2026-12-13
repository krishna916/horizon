import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import type { Frame, Locator, Page, Request as PlaywrightRequest } from '@playwright/test';
import { BENIGN_PREVIEW_PDF, createHostilePreviewPdfs } from '../support/preview-files';

const appOrigin = `http://localhost:${process.env.PLAYWRIGHT_PORT ?? '5180'}`;
const pdfHarnessPath =
  process.env.PDF_NATIVE_HARNESS_PATH ?? '/e2e/fixtures/native-pdf-preview-harness.html';
const viewerVariant = process.env.PDF_VIEWER_VARIANT ?? 'embed';
const previewPathPattern = /^\/api\/v1\/notes\/80\/files\/[0-9a-f-]+\/preview$/;
const storageCanaryKey = 'horizon-pdf-preview-security-canary';
const storageCanaryValue = 'issue-80-chrome-pdf-canary-2026-12-13';
const storageCookieName = 'horizon_pdf_preview_security_canary';

type SinkHit = { method: string; path: string; bodyBytes: number };
type RequestEvidence = { url: string; method: string; failureErrorText?: string };
type VisiblePageEvidence = {
  width: number;
  height: number;
  redMarkerPixels: number;
  elapsedMs: number;
};
type PdfFrameRole = 'mime-handler-embedder' | 'chrome-pdf-viewer' | 'pdf-content';
type StorageProbe = { blocked: boolean; value: string | null };
type PdfFrameEvidence = {
  role: PdfFrameRole;
  url: string;
  origin: string;
  topDocumentBlocked: boolean;
  topLocalStorage: StorageProbe;
  topSessionStorage: StorageProbe;
  ownLocalStorage: StorageProbe;
  ownSessionStorage: StorageProbe;
  ownCookie: StorageProbe;
};

const sinkHits: SinkHit[] = [];
const sinkServer = createServer((request, response) => {
  const hit: SinkHit = {
    method: request.method ?? 'GET',
    path: request.url ?? '/',
    bodyBytes: 0,
  };
  sinkHits.push(hit);
  request.on('data', (chunk: Buffer | string) => {
    hit.bodyBytes += Buffer.byteLength(chunk);
  });
  request.on('end', () => {
    response.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': '*',
      'cache-control': 'no-store',
    });
    response.end();
  });
});
let sinkOrigin = '';

function isAppBlobFrame(frame: Frame): boolean {
  try {
    const url = new URL(frame.url());
    return url.protocol === 'blob:' && url.origin === appOrigin;
  } catch {
    return false;
  }
}

function isChromePdfViewerFrame(frame: Frame): boolean {
  try {
    return new URL(frame.url()).protocol === 'chrome-extension:';
  } catch {
    return false;
  }
}

async function readTopStorageCanary(page: Page) {
  return page.evaluate(
    ({ key, cookieName }) => {
      const cookie = document.cookie
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${cookieName}=`));
      return {
        localStorage: window.localStorage.getItem(key),
        sessionStorage: window.sessionStorage.getItem(key),
        cookie: cookie?.slice(cookieName.length + 1) ?? null,
      };
    },
    { key: storageCanaryKey, cookieName: storageCookieName }
  );
}

async function probePdfFrames(page: Page): Promise<PdfFrameEvidence[]> {
  const childFrames = page.frames().filter((frame) => frame !== page.mainFrame());
  const observedFrameTree = childFrames.map((frame) => ({
    url: frame.url(),
    parentUrl: frame.parentFrame()?.url() ?? null,
  }));
  const embedder = childFrames.find(
    (frame) => frame.parentFrame() === page.mainFrame() && isAppBlobFrame(frame)
  );
  expect(
    embedder,
    `Chrome must expose its app-origin MIME-handler wrapper frame. Observed: ${JSON.stringify(observedFrameTree)}`
  ).toBeDefined();

  const viewer = childFrames.find(
    (frame) => frame.parentFrame() === embedder && isChromePdfViewerFrame(frame)
  );
  expect(
    viewer,
    `the wrapper must contain Chrome’s PDF viewer extension frame. Observed: ${JSON.stringify(observedFrameTree)}`
  ).toBeDefined();

  const content = childFrames.find(
    (frame) => frame.parentFrame() === viewer && isAppBlobFrame(frame)
  );
  expect(
    content,
    `the PDF viewer must contain its Blob-backed PDF content frame. Observed: ${JSON.stringify(observedFrameTree)}`
  ).toBeDefined();

  expect(childFrames, 'all PDF frames must have one of the observed Chrome 158 roles').toHaveLength(
    3
  );

  const roleFrames: Array<{ role: PdfFrameRole; frame: Frame }> = [
    { role: 'mime-handler-embedder', frame: embedder as Frame },
    { role: 'chrome-pdf-viewer', frame: viewer as Frame },
    { role: 'pdf-content', frame: content as Frame },
  ];

  return Promise.all(
    roleFrames.map(async ({ role, frame }) =>
      frame.evaluate(
        ({ role, storageKey }) => {
          const probe = (read: () => unknown): StorageProbe => {
            try {
              const value = read();
              return {
                blocked: false,
                value: value === null || value === undefined ? null : String(value),
              };
            } catch {
              return { blocked: true, value: null };
            }
          };
          const topDocument = probe(() => window.top!.document.documentElement.nodeName);
          const topLocalStorage = probe(() => window.top!.localStorage.getItem(storageKey));
          const topSessionStorage = probe(() => window.top!.sessionStorage.getItem(storageKey));
          return {
            role,
            url: window.location.href,
            origin: window.origin,
            topDocumentBlocked: topDocument.blocked,
            topLocalStorage,
            topSessionStorage,
            ownLocalStorage: probe(() => window.localStorage.getItem(storageKey)),
            ownSessionStorage: probe(() => window.sessionStorage.getItem(storageKey)),
            ownCookie: probe(() => document.cookie),
          };
        },
        { role, storageKey: storageCanaryKey }
      )
    )
  );
}

function isBrowserInternalViewerResource(url: URL): boolean {
  return (
    url.protocol === 'chrome:' ||
    url.protocol === 'chrome-extension:' ||
    url.protocol === 'chrome-untrusted:'
  );
}

function isNetworkProtocol(url: URL): boolean {
  return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol);
}

function isMainFrameRequest(request: PlaywrightRequest, page: Page): boolean {
  try {
    return request.frame() === page.mainFrame();
  } catch {
    return false;
  }
}

async function countRedPageMarkerPixels(
  page: Page,
  viewer: Locator
): Promise<Omit<VisiblePageEvidence, 'elapsedMs'>> {
  const screenshot = await viewer.screenshot();
  return page.evaluate(async (base64Png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64Png}`;
    await image.decode();

    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas pixel inspection is unavailable.');
    context.drawImage(image, 0, 0);

    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let redMarkerPixels = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      const red = pixels[offset] ?? 0;
      const green = pixels[offset + 1] ?? 0;
      const blue = pixels[offset + 2] ?? 0;
      const alpha = pixels[offset + 3] ?? 0;
      if (red > 180 && green < 100 && blue < 100 && alpha > 240) redMarkerPixels += 1;
    }

    return { width: canvas.width, height: canvas.height, redMarkerPixels };
  }, screenshot.toString('base64'));
}

async function waitForRedPageMarker(
  page: Page,
  viewer: Locator,
  timeoutMs = 10_000
): Promise<VisiblePageEvidence> {
  const startedAt = Date.now();
  let evidence: Omit<VisiblePageEvidence, 'elapsedMs'>;
  do {
    await page.waitForTimeout(250);
    evidence = await countRedPageMarkerPixels(page, viewer);
    if (evidence.redMarkerPixels > 300) break;
  } while (Date.now() - startedAt < timeoutMs);
  return { ...evidence, elapsedMs: Date.now() - startedAt };
}

test.describe('native PDF preview security feasibility', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      sinkServer.once('error', reject);
      sinkServer.listen(0, '127.0.0.1', resolve);
    });
    const address = sinkServer.address() as AddressInfo;
    sinkOrigin = `http://127.0.0.1:${address.port}`;
  });

  test.afterAll(async () => {
    if (!sinkServer.listening) return;
    await new Promise<void>((resolve, reject) => {
      sinkServer.close((error) => (error ? reject(error) : resolve()));
    });
  });

  test.beforeEach(() => {
    sinkHits.length = 0;
  });

  test(`native PDF feasibility variant: ${viewerVariant}`, async ({ page }) => {
    test.setTimeout(180_000);
    expect(viewerVariant, 'Task 3 selects the native <embed> production candidate').toBe('embed');
    const hostileFixtures = createHostilePreviewPdfs(sinkOrigin, appOrigin);
    expect(hostileFixtures.map((fixture) => fixture.id)).toEqual([
      'uri-open-action',
      'submit-form-open-action',
      'goto-r-open-action',
      'goto-e-open-action',
      'import-data-open-action',
      'uri-page-open-aa',
    ]);
    const fixtures = [BENIGN_PREVIEW_PDF, ...hostileFixtures];
    const fileIds = new Map(
      fixtures.map((fixture, index) => [
        fixture.id,
        `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}`,
      ])
    );
    const fixturesByFileId = new Map(
      fixtures.map((fixture) => [fileIds.get(fixture.id) as string, fixture])
    );
    const attemptedExternalRequests: RequestEvidence[] = [];
    const requestByObject = new Map<object, RequestEvidence>();
    const sameOriginApiAttempts: RequestEvidence[] = [];
    const deliveredSameOriginApiRequests: RequestEvidence[] = [];
    const sameOriginOtherFrameRequests: RequestEvidence[] = [];
    const deliveredSameOriginOtherFrameRequests: RequestEvidence[] = [];
    const externalNetworkRequestsIntercepted: RequestEvidence[] = [];
    const browserInternalViewerRequests: RequestEvidence[] = [];
    const localBlobDocumentRequests: RequestEvidence[] = [];
    const unexpectedSchemeRequests: RequestEvidence[] = [];
    const attemptedWebSocketUrls: string[] = [];
    const previewApiReads: RequestEvidence[] = [];
    const previewApiResponseBodies: Promise<Buffer>[] = [];
    const isolationEvidence: Array<{
      fixtureId: string;
      viewer: Record<string, unknown>;
      frames: PdfFrameEvidence[];
      topStorageCanary: Awaited<ReturnType<typeof readTopStorageCanary>>;
    }> = [];
    let visiblePageEvidence: VisiblePageEvidence | null = null;
    const unsafeNavigations = new Set<string>();
    const unexpectedPages: string[] = [];
    let mainHarnessObserved = false;

    page.on('request', (request) => {
      const url = new URL(request.url());
      const evidence: RequestEvidence = { url: url.href, method: request.method() };
      const fromMainFrame = isMainFrameRequest(request, page);

      if (isBrowserInternalViewerResource(url)) {
        browserInternalViewerRequests.push(evidence);
        return;
      }
      if (url.protocol === 'blob:' && url.origin === appOrigin) {
        localBlobDocumentRequests.push(evidence);
        return;
      }
      if (!isNetworkProtocol(url)) {
        unexpectedSchemeRequests.push(evidence);
        requestByObject.set(request, evidence);
        return;
      }
      if (url.origin === appOrigin && url.pathname.startsWith('/api/v1/')) {
        if (fromMainFrame && request.method() === 'GET' && previewPathPattern.test(url.pathname)) {
          previewApiReads.push(evidence);
        } else {
          sameOriginApiAttempts.push(evidence);
          requestByObject.set(request, evidence);
        }
      } else if (url.origin === appOrigin && !fromMainFrame) {
        sameOriginOtherFrameRequests.push(evidence);
        requestByObject.set(request, evidence);
      } else if (url.origin !== appOrigin) {
        attemptedExternalRequests.push(evidence);
        requestByObject.set(request, evidence);
      }
    });

    page.on('requestfailed', (request) => {
      const evidence = requestByObject.get(request);
      if (evidence) evidence.failureErrorText = request.failure()?.errorText ?? 'unknown';
    });

    page.on('response', (response) => {
      const request = response.request();
      const url = new URL(response.url());
      if (
        request.method() === 'GET' &&
        url.origin === appOrigin &&
        previewPathPattern.test(url.pathname)
      ) {
        previewApiResponseBodies.push(response.body());
      } else if (url.origin === appOrigin && url.pathname.startsWith('/api/v1/')) {
        deliveredSameOriginApiRequests.push({
          url: url.href,
          method: request.method(),
        });
      } else if (url.origin === appOrigin) {
        const fromMainFrame = isMainFrameRequest(request, page);
        if (!fromMainFrame) {
          deliveredSameOriginOtherFrameRequests.push({
            url: url.href,
            method: request.method(),
          });
        }
      }
    });

    page.on('framenavigated', (frame) => {
      if (frame.url() === 'about:blank') {
        if (frame === page.mainFrame() && mainHarnessObserved) {
          unsafeNavigations.add(frame.url());
        }
        return;
      }
      const url = new URL(frame.url());
      if (frame === page.mainFrame()) {
        if (url.origin !== appOrigin || url.pathname !== pdfHarnessPath) {
          unsafeNavigations.add(url.href);
        } else {
          mainHarnessObserved = true;
        }
        return;
      }
      if (isBrowserInternalViewerResource(url)) return;
      if (url.protocol === 'blob:' && url.origin === appOrigin) return;
      unsafeNavigations.add(url.href);
    });

    page.on('popup', (popup) => unexpectedPages.push(popup.url()));

    // Keep this strict. The matrix runs against the production preview so any socket is attributable
    // to the PDF viewer rather than Vite's trusted development client.
    await page.routeWebSocket('**/*', async (webSocket) => {
      attemptedWebSocketUrls.push(webSocket.url());
      await webSocket.close({ code: 1008, reason: 'Blocked by PDF feasibility test' });
    });

    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const previewMatch = /^\/api\/v1\/notes\/80\/files\/([0-9a-f-]+)\/preview$/.exec(
        url.pathname
      );
      if (url.origin === appOrigin && previewMatch && request.method() === 'GET') {
        const fileId = previewMatch[1];
        const fixture = fileId ? fixturesByFileId.get(fileId) : undefined;
        if (!fixture) {
          await route.fulfill({ status: 404, body: '' });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: fixture.mimeType,
          headers: { 'cache-control': 'no-store' },
          body: fixture.buffer,
        });
        return;
      }
      if (isBrowserInternalViewerResource(url)) {
        await route.continue();
        return;
      }
      if (url.protocol === 'blob:' && url.origin === appOrigin) {
        await route.continue();
        return;
      }
      if (url.origin === appOrigin && url.pathname.startsWith('/api/v1/')) {
        await route.continue();
        return;
      }
      if (url.origin === sinkOrigin) {
        await route.continue();
        return;
      }
      if (isNetworkProtocol(url) && url.origin !== appOrigin) {
        externalNetworkRequestsIntercepted.push({
          url: url.href,
          method: request.method(),
        });
        await route.abort();
        return;
      }
      if (!isNetworkProtocol(url)) {
        await route.abort();
        return;
      }
      await route.continue();
    });

    // Seed a top-document-only canary before any PDF is attached. The unsupported mode
    // avoids a preview request; subsequent navigations preserve this tab's storage.
    await page.goto(`${pdfHarnessPath}?mode=unsupported`);
    await expect(page.getByTestId('pdf-preview-state')).toHaveAttribute('data-state', 'fallback');
    await page.evaluate(
      ({ key, value, cookieName }) => {
        window.localStorage.setItem(key, value);
        window.sessionStorage.setItem(key, value);
        document.cookie = `${cookieName}=${value}; Path=/; SameSite=Strict`;
      },
      {
        key: storageCanaryKey,
        value: storageCanaryValue,
        cookieName: storageCookieName,
      }
    );
    expect(await readTopStorageCanary(page)).toEqual({
      localStorage: storageCanaryValue,
      sessionStorage: storageCanaryValue,
      cookie: storageCanaryValue,
    });

    for (const fixture of fixtures) {
      const fileId = fileIds.get(fixture.id);
      expect(fileId).toBeDefined();
      const previewPath = `/api/v1/notes/80/files/${fileId}/preview`;
      const priorPreviewReads = previewApiReads.length;
      const priorPreviewResponseBodies = previewApiResponseBodies.length;
      await page.goto(`${pdfHarnessPath}?fileId=${fileId}&viewer=${viewerVariant}`);
      if (fixture.id === BENIGN_PREVIEW_PDF.id) {
        await expect(
          page.locator('script[src*="@vite/client"]'),
          'Run the native PDF security matrix against the production preview, without the Vite dev client'
        ).toHaveCount(0);
      }

      const previewState = page.getByTestId('pdf-preview-state');
      await expect(previewState).toHaveAttribute('data-state', 'attached');
      await expect(previewState).toHaveAttribute('data-viewer-variant', viewerVariant);
      await expect(previewState).toHaveAttribute(
        'data-preview-bytes',
        String(fixture.buffer.length)
      );
      await expect(page.getByTestId('pdf-viewer-element')).toBeVisible();
      expect(previewApiReads.slice(priorPreviewReads)).toEqual([
        { url: `${appOrigin}${previewPath}`, method: 'GET' },
      ]);
      const actualResponseBytes = await previewApiResponseBodies[priorPreviewResponseBodies];
      expect(actualResponseBytes).toEqual(fixture.buffer);
      const viewer = page.getByTestId('pdf-viewer-element');
      await expect(viewer).toBeVisible();
      if (fixture.id === BENIGN_PREVIEW_PDF.id) {
        visiblePageEvidence = await waitForRedPageMarker(page, viewer);
      } else {
        await page.waitForTimeout(1_000);
      }
      const viewerInfo = await viewer.evaluate((element) => {
        const source =
          element instanceof HTMLIFrameElement || element instanceof HTMLEmbedElement
            ? element.getAttribute('src')
            : element instanceof HTMLObjectElement
              ? element.getAttribute('data')
              : null;
        let sourceOrigin: string | null = null;
        if (source) {
          try {
            sourceOrigin = new URL(source, window.location.href).origin;
          } catch {
            sourceOrigin = null;
          }
        }
        const childWindow =
          element instanceof HTMLIFrameElement
            ? element.contentWindow
            : element instanceof HTMLObjectElement
              ? (element.contentDocument?.defaultView ?? null)
              : null;
        return {
          tagName: element.tagName.toLowerCase(),
          source,
          sourceOrigin,
          sandbox: element instanceof HTMLIFrameElement ? element.getAttribute('sandbox') : null,
          sameOriginPermission: false,
          directChildDocumentReadable: childWindow ? true : null,
          directChildLocalStorageReadable: childWindow ? true : null,
          directChildSessionStorageReadable: childWindow ? true : null,
        };
      });
      expect(viewerInfo).toMatchObject({ tagName: 'embed', sandbox: null });
      expect(viewerInfo.source).toMatch(/^blob:/);
      expect(viewerInfo.sourceOrigin).toBe(appOrigin);
      const frames = await probePdfFrames(page);
      const topStorageCanary = await readTopStorageCanary(page);
      isolationEvidence.push({
        fixtureId: fixture.id,
        viewer: viewerInfo,
        frames,
        topStorageCanary,
      });
      await test.info().attach(`native-pdf-frame-isolation-${fixture.id}`, {
        body: JSON.stringify({ fixtureId: fixture.id, frames, topStorageCanary }, null, 2),
        contentType: 'application/json',
      });
      expect(topStorageCanary, 'the Horizon storage canary must remain unchanged').toEqual({
        localStorage: storageCanaryValue,
        sessionStorage: storageCanaryValue,
        cookie: storageCanaryValue,
      });

      if (fixture.id === BENIGN_PREVIEW_PDF.id) {
        const screenshotPath = test
          .info()
          .outputPath(`native-pdf-visible-page-${viewerVariant}.png`);
        await page.screenshot({ path: screenshotPath, fullPage: true });
        await test.info().attach('native-pdf-visible-page', {
          path: screenshotPath,
          contentType: 'image/png',
        });
      }
    }

    await test.info().attach('native-pdf-network-evidence', {
      body: JSON.stringify(
        {
          attemptedExternalRequests,
          externalNetworkRequestsIntercepted,
          browserInternalViewerRequests,
          localBlobDocumentRequests,
          unexpectedSchemeRequests,
          sameOriginOtherFrameRequests,
          deliveredSameOriginOtherFrameRequests,
          attemptedWebSocketUrls,
          deliveredSinkHits: sinkHits,
          sameOriginApiAttempts,
          deliveredSameOriginApiRequests,
          unsafeNavigations: [...unsafeNavigations],
          unexpectedPages,
          previewApiReads,
          actionFixtureIds: hostileFixtures.map((fixture) => fixture.id),
          viewerVariant,
          isolationEvidence,
          visiblePageEvidence,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    expect(deliveredSameOriginApiRequests).toEqual([]);
    expect(sameOriginOtherFrameRequests).toEqual([]);
    expect(deliveredSameOriginOtherFrameRequests).toEqual([]);
    expect(previewApiReads).toHaveLength(fixtures.length);
    expect(previewApiResponseBodies).toHaveLength(fixtures.length);
    expect(externalNetworkRequestsIntercepted).toEqual([]);
    expect(unexpectedSchemeRequests).toEqual([]);
    expect(attemptedWebSocketUrls).toEqual([]);
    expect(sinkHits).toEqual([]);
    expect(attemptedExternalRequests).toEqual([]);
    expect(sameOriginApiAttempts).toEqual([]);
    expect(
      browserInternalViewerRequests.every((request) => {
        const url = new URL(request.url);
        return isBrowserInternalViewerResource(url);
      })
    ).toBe(true);
    expect(
      localBlobDocumentRequests.every((request) => {
        const url = new URL(request.url);
        return url.protocol === 'blob:' && url.origin === appOrigin;
      })
    ).toBe(true);
    expect(unsafeNavigations).toEqual(new Set());
    expect(unexpectedPages).toEqual([]);
    expect(
      visiblePageEvidence?.redMarkerPixels ?? 0,
      'the native viewer must visibly render the known red marker from the benign PDF page'
    ).toBeGreaterThan(300);
    expect(isolationEvidence).toHaveLength(fixtures.length);
    for (const item of isolationEvidence) {
      expect(item.frames.map((frame) => frame.role)).toEqual([
        'mime-handler-embedder',
        'chrome-pdf-viewer',
        'pdf-content',
      ]);
      const trustedWrapper = item.frames.find((frame) => frame.role === 'mime-handler-embedder');
      expect(trustedWrapper).toMatchObject({
        topDocumentBlocked: false,
        topLocalStorage: { blocked: false, value: storageCanaryValue },
        topSessionStorage: { blocked: false, value: storageCanaryValue },
      });
      const pdfControlledFrames = item.frames.filter(
        (frame) => frame.role === 'chrome-pdf-viewer' || frame.role === 'pdf-content'
      );
      expect(pdfControlledFrames).toHaveLength(2);
      for (const frame of pdfControlledFrames) {
        expect(
          frame,
          `${frame.role} must not reach the Horizon top document or storage`
        ).toMatchObject({
          topDocumentBlocked: true,
          topLocalStorage: { blocked: true, value: null },
          topSessionStorage: { blocked: true, value: null },
        });
        expect(frame.ownLocalStorage.value).not.toBe(storageCanaryValue);
        expect(frame.ownSessionStorage.value).not.toBe(storageCanaryValue);
        expect(frame.ownCookie.value?.includes(storageCanaryValue) ?? false).toBe(false);
      }
    }
  });
});
