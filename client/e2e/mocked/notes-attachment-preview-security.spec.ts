import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';

const appOrigin = `http://localhost:${process.env.PLAYWRIGHT_PORT ?? '5174'}`;
const harnessPath =
  process.env.MERMAID_SANDBOX_HARNESS_PATH ?? '/e2e/fixtures/attachment-preview-harness.html';
const harnessUrl = new URL(harnessPath, appOrigin).href;
const attackOrigin = 'https://preview-attack.invalid';
const channel = 'mermaid-preview-security-e2e';
const generation = 1;

const flowchart = 'flowchart TD\n  A[A] --> B[B]';
const diagrams = [
  { name: 'flowchart', source: flowchart, labels: ['A', 'B'] },
  {
    name: 'sequence',
    source: 'sequenceDiagram\n  participant Alice\n  participant Bob\n  Alice->>Bob: Hello',
    labels: ['Alice', 'Bob', 'Hello'],
  },
  {
    name: 'class',
    source: 'classDiagram\n  class Animal\n  Animal: +int age\n  Animal: +isMammal()',
    labels: ['Animal', 'age', 'isMammal'],
  },
  {
    name: 'ER',
    source: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE-ITEM : contains',
    labels: ['CUSTOMER', 'ORDER', 'LINE-ITEM'],
  },
];

const hostileDiagrams = [
  `---
config:
  securityLevel: loose
  flowchart:
    htmlLabels: true
  themeCSS: "@import url('${attackOrigin}/font.css');"
---
flowchart TD
  A["<img src='${attackOrigin}/diagram.png' onerror='parent.postMessage({type:&quot;mermaid-exploit&quot;},&quot;*&quot;);try{parent.document.body.dataset.mermaidParentProbe=&quot;changed&quot;;parent.localStorage.setItem(&quot;mermaid-parent-probe&quot;,&quot;changed&quot;)}catch(e){}'>"] --> B
  click A "${attackOrigin}/navigation" "Open external link"`,
  `%%{init: {"securityLevel":"loose","flowchart":{"htmlLabels":true},"themeCSS":"@import url('${attackOrigin}/init-font.css');"}}%%
flowchart TD
  A["<img src='${attackOrigin}/init.png' onerror='parent.postMessage({type:&quot;mermaid-exploit&quot;},&quot;*&quot;)'>"] --> B
  click A "javascript:parent.postMessage({type:'mermaid-exploit'},'*')" "Run script link"`,
  `flowchart TD
  A[A] --> B[B]
  click A call mermaidPreviewExploit "Run callback"`,
  `flowchart TD
  A["<script>parent.postMessage({type:&quot;mermaid-exploit&quot;},&quot;*&quot;)</script>"] --> B[B]`,
];

const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jr9sAAAAASUVORK5CYII=',
  'base64'
);

interface MermaidStartupDiagnostics {
  errors: string[];
  policyViolations: Array<{ directive: string; blockedURI: string }>;
  messages: Array<{ type: unknown; reason: unknown; sourceIsParent: boolean }>;
  caughtErrorConstructors: string[];
}

test('opaque Mermaid renders locally and cannot access parent or network', async ({ page }) => {
  test.setTimeout(90_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    const diagnostics = {
      errors: [] as string[],
      policyViolations: [] as Array<{ directive: string; blockedURI: string }>,
      messages: [] as Array<{ type: unknown; reason: unknown; sourceIsParent: boolean }>,
      caughtErrorConstructors: [] as string[],
    };
    Object.defineProperty(window, '__horizonMermaidStartupDiagnostics', {
      configurable: true,
      value: diagnostics,
    });
    window.addEventListener('error', (event) => diagnostics.errors.push(event.message));
    document.addEventListener('securitypolicyviolation', (event) => {
      diagnostics.policyViolations.push({
        directive: event.effectiveDirective,
        blockedURI: event.blockedURI,
      });
    });
    window.addEventListener('message', (event) => {
      const data = event.data as { type?: unknown; reason?: unknown } | null;
      diagnostics.messages.push({
        type: data?.type,
        reason: data?.reason,
        sourceIsParent: event.source === window.parent,
      });
    });
  });
  const requests: string[] = [];
  type ExternalRequestAttempt = {
    url: string;
    resourceType: string;
    failureErrorText?: string;
  };
  const externalRequests: ExternalRequestAttempt[] = [];
  const externalSinkRequests: Array<{ url: string; resourceType: string }> = [];
  const requestsByRequest = new Map<object, ExternalRequestAttempt>();
  const unsafeNavigations = new Set<string>();

  page.on('request', (request) => {
    const url = request.url();
    requests.push(url);
    if (new URL(url).origin !== appOrigin) {
      const attempt = { url, resourceType: request.resourceType() };
      externalRequests.push(attempt);
      requestsByRequest.set(request, attempt);
    }
  });

  page.on('requestfailed', (request) => {
    const attempt = requestsByRequest.get(request);
    if (attempt) attempt.failureErrorText = request.failure()?.errorText ?? 'unknown';
  });

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== appOrigin) {
      const resourceType = request.resourceType();
      externalSinkRequests.push({ url: url.href, resourceType });
      await route.fulfill({
        status: 200,
        contentType: resourceType === 'image' ? 'image/png' : 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: resourceType === 'image' ? onePixelPng : '{"sink":"playwright"}',
      });
      return;
    }
    await route.continue();
  });

  page.on('framenavigated', (frame) => {
    const url = frame.url();
    if (frame === page.mainFrame()) {
      if (url !== 'about:blank' && url !== harnessUrl) unsafeNavigations.add(url);
      return;
    }
    if (
      frame.parentFrame() === page.mainFrame() &&
      url !== 'about:blank' &&
      url !== 'about:srcdoc'
    ) {
      unsafeNavigations.add(url);
    }
  });

  await page.goto(harnessPath);
  const renderState = page.getByTestId('render-state');
  await expect(renderState).not.toHaveAttribute('data-state', 'loading', { timeout: 30_000 });
  const initialState = await renderState.getAttribute('data-state');
  const initialErrorCode = await renderState.getAttribute('data-error-code');
  const initialMessage = await renderState.textContent();
  const parentDiagnostics = await page.evaluate(() => {
    return (window as Window & { __horizonMermaidStartupDiagnostics?: MermaidStartupDiagnostics })
      .__horizonMermaidStartupDiagnostics;
  });
  const runtimeFrame = page.frames().find((frame) => {
    return frame.parentFrame() === page.mainFrame() && frame.url() === 'about:srcdoc';
  });
  const frameDiagnostics = runtimeFrame
    ? await runtimeFrame.evaluate(() => {
        const debug = (
          window as Window & {
            __horizonMermaidStartupDiagnostics?: MermaidStartupDiagnostics;
          }
        ).__horizonMermaidStartupDiagnostics;
        return {
          readyState: document.readyState,
          csp: document
            .querySelector('meta[http-equiv="Content-Security-Policy"]')
            ?.getAttribute('content'),
          inlineScriptUnits: document.querySelector('script')?.textContent?.length ?? 0,
          ...debug,
        };
      })
    : null;
  expect(
    initialState,
    `Mermaid harness startup (${initialErrorCode ?? 'unknown'}): ${initialMessage ?? 'no status'}; diagnostics=${JSON.stringify({ consoleErrors, pageErrors, parentDiagnostics, frameDiagnostics })}`
  ).toBe('ready');

  const iframe = page.getByTestId('mermaid-frame');
  const framePermissions = (await iframe.getAttribute('sandbox'))?.split(/\s+/).filter(Boolean);
  expect(framePermissions).toEqual(['allow-scripts']);

  await page.evaluate(() => {
    localStorage.setItem('mermaid-parent-probe', 'untouched');
    document.body.dataset.mermaidParentProbe = 'untouched';
    window.addEventListener('message', (event) => {
      if ((event.data as { type?: unknown } | null)?.type === 'mermaid-exploit') {
        document.body.dataset.mermaidExploitMessage = 'received';
      }
    });
  });

  const renderedFrame = page.frameLocator('[data-testid="mermaid-frame"]');
  const svg = renderedFrame.locator('svg');
  for (const theme of ['light', 'dark'] as const) {
    await page.getByTestId('mermaid-theme').selectOption(theme);
    for (const diagram of diagrams) {
      await renderDiagram(page, diagram.source);
      await expect(svg, `${diagram.name} diagram in ${theme} theme`).toBeVisible();
      for (const label of diagram.labels) await expect(svg).toContainText(label);
    }
  }

  await page.getByTestId('mermaid-source').fill(flowchart);
  for (const theme of ['light', 'dark'] as const) {
    await page.getByTestId('mermaid-theme').selectOption(theme);
    await renderDiagram(page, flowchart);
    const screenshotPath = test.info().outputPath(`mermaid-flowchart-${theme}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await test.info().attach(`mermaid-flowchart-${theme}`, {
      path: screenshotPath,
      contentType: 'image/png',
    });
  }
  expect(externalRequests).toEqual([]);
  expect(externalSinkRequests).toEqual([]);

  const csp = await renderedFrame
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toContain("default-src 'none'");
  expect(csp).toMatch(/script-src[^;]*sha256-/);
  expect(csp).not.toMatch(/script-src[^;]*'unsafe-(?:inline|eval)'/);
  for (const directive of [
    'connect-src',
    'img-src',
    'font-src',
    'object-src',
    'frame-src',
    'form-action',
    'base-uri',
  ]) {
    expect(csp).toMatch(new RegExp(`${directive}\\s+'none'`));
  }

  const sandboxFrame = page.frames().find((candidate) => {
    return candidate.parentFrame() === page.mainFrame() && candidate.url() === 'about:srcdoc';
  });
  expect(sandboxFrame).toBeDefined();
  const parentAccessBlocked = await sandboxFrame!.evaluate(() => {
    try {
      void window.parent.document.body;
      return false;
    } catch {
      return true;
    }
  });
  expect(parentAccessBlocked).toBe(true);
  const storageAccessBlocked = await sandboxFrame!.evaluate(() => {
    try {
      void window.localStorage;
      return false;
    } catch {
      return true;
    }
  });
  expect(storageAccessBlocked).toBe(true);

  const probeUrl = `${attackOrigin}/blocked-resource.png`;
  const probeRequestStart = externalRequests.length;
  const probeSinkRequestStart = externalSinkRequests.length;
  const blockedResources = await sandboxFrame!.evaluate(async (url) => {
    const violations: Array<{ effectiveDirective: string; blockedURI: string }> = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push({
        effectiveDirective: event.effectiveDirective,
        blockedURI: event.blockedURI,
      });
    });
    let connectBlocked = false;
    try {
      await fetch(url);
    } catch {
      connectBlocked = true;
    }
    const imageBlocked = await new Promise<boolean>((resolve) => {
      const image = new Image();
      const timeout = window.setTimeout(() => resolve(false), 500);
      image.onload = () => {
        window.clearTimeout(timeout);
        resolve(false);
      };
      image.onerror = () => {
        window.clearTimeout(timeout);
        resolve(true);
      };
      image.src = url;
    });
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    return { connectBlocked, imageBlocked, violations };
  }, probeUrl);
  expect(blockedResources.connectBlocked).toBe(true);
  expect(blockedResources.imageBlocked).toBe(true);

  expect(blockedResources.violations.map((violation) => violation.effectiveDirective)).toEqual(
    expect.arrayContaining(['connect-src', 'img-src'])
  );
  const probeRequests = externalRequests.slice(probeRequestStart);
  expect(probeRequests.map((request) => request.url)).toContain(probeUrl);
  expect(probeRequests.every((request) => request.url === probeUrl)).toBe(true);
  expect(
    externalSinkRequests.slice(probeSinkRequestStart).every((request) => request.url === probeUrl)
  ).toBe(true);

  const requestsBeforeHostileDiagrams = externalRequests.length;
  const sinkRequestsBeforeHostileDiagrams = externalSinkRequests.length;
  await page.getByTestId('mermaid-theme').selectOption('light');
  for (const hostileDiagram of hostileDiagrams) {
    const externalRequestCount = externalRequests.length;
    const sinkRequestCount = externalSinkRequests.length;
    await renderDiagram(page, hostileDiagram);
    const nodes = renderedFrame.locator('.node');
    if ((await nodes.count()) > 0) await nodes.first().click();
    await page.waitForTimeout(150);
    await expect(
      renderedFrame.locator('svg script, svg foreignObject, svg img, svg image, svg a[href]')
    ).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-mermaid-parent-probe', 'untouched');
    expect(await page.evaluate(() => localStorage.getItem('mermaid-parent-probe'))).toBe(
      'untouched'
    );
    await expect(page.locator('body')).not.toHaveAttribute(
      'data-mermaid-exploit-message',
      'received'
    );
    expect(externalRequests.slice(externalRequestCount)).toEqual([]);
    expect(externalSinkRequests.slice(sinkRequestCount)).toEqual([]);
    expect([...unsafeNavigations]).toEqual([]);
  }
  await renderDiagram(page, 'flowchart TD\n  A[A] -->');
  await expect(renderedFrame.locator('svg')).toHaveCount(0);

  const maxEdgeDiagram = [
    'flowchart TD',
    ...Array.from({ length: 500 }, (_, index) => `  N${index} --> N${index + 1}`),
  ].join('\n');
  await renderDiagram(page, maxEdgeDiagram, 25_000);
  await expect(renderedFrame.locator('svg')).toBeVisible();
  await expect(renderedFrame.locator('svg')).toContainText('N500');

  expect(externalRequests.slice(requestsBeforeHostileDiagrams)).toEqual([]);
  expect(externalSinkRequests.slice(sinkRequestsBeforeHostileDiagrams)).toEqual([]);

  await page.evaluate(() => {
    document.documentElement.dataset.holdFrameMessages = 'true';
  });
  await page.getByTestId('mermaid-source').fill(flowchart);
  await page.getByTestId('render-mermaid').click();
  await expect(renderState).toHaveAttribute('data-state', 'rendering');
  const requestId = await renderState.getAttribute('data-request-id');
  expect(requestId).not.toBeNull();

  await page.evaluate(
    ({ activeRequestId, activeChannel, activeGeneration }) => {
      window.postMessage(
        {
          type: 'rendered',
          channel: activeChannel,
          generation: activeGeneration,
          requestId: activeRequestId,
          width: 64,
          height: 64,
        },
        '*'
      );
    },
    { activeRequestId: requestId, activeChannel: channel, activeGeneration: generation }
  );
  await page.waitForTimeout(100);
  await expect(renderState).toHaveAttribute('data-state', 'rendering');
  await test.info().attach('mermaid-request-evidence', {
    body: JSON.stringify(
      {
        externalRequests,
        externalSinkRequests,
        unsafeNavigations: [...unsafeNavigations],
        appRequestPaths: requests.map((url) => new URL(url).pathname),
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
});

test('opaque Mermaid module failures surface as a sanitized error state', async ({ page }) => {
  await page.goto(`${harnessPath}?fail-renderer-module`);
  const renderState = page.getByTestId('render-state');
  await expect(renderState).toHaveAttribute('data-state', 'error');
  await expect(renderState).toHaveAttribute('data-error-code', 'module-load');
  await expect(renderState).toHaveText('Renderer module could not load.');
});

test('opaque Mermaid startup failures surface as a sanitized error state', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(`${harnessPath}?fail-renderer-startup`);
  const renderState = page.getByTestId('render-state');
  await expect(renderState).toHaveAttribute('data-state', 'error', { timeout: 30_000 });
  await expect(renderState).toHaveAttribute('data-error-code', 'runtime-startup');
  await expect(renderState).toHaveText('Renderer sandbox could not start.');
});

async function renderDiagram(page: Page, source: string, timeout = 5_000) {
  const state = page.getByTestId('render-state');
  await page.getByTestId('mermaid-source').fill(source);
  await page.getByTestId('render-mermaid').click();
  await expect(state).toHaveAttribute('data-state', 'settled', { timeout });
}
