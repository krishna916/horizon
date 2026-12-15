import { Buffer } from 'node:buffer';
import { expect, test, type Page } from '@playwright/test';
import {
  createAnimatedPreviewGif,
  createDeepMarkdownSource,
  createEmbeddedMermaidStressMarkdown,
  createLargePreviewPng,
  createLongMarkdownTokenSource,
  createMarkdownNodeStressSource,
  createMarkdownPreviewSecurityFixture,
  createMaximumMarkdownSource,
  createMermaidEdgesSource,
  createOversizedMermaidSource,
} from '../support/preview-files';
import {
  expectMermaidDiagramVisiblySized,
  installMermaidDimensionProbe,
} from '../support/mermaid-preview-assertions';

const appOrigin = `http://localhost:${process.env.PLAYWRIGHT_PORT ?? '5174'}`;
const harnessPath =
  process.env.MERMAID_SANDBOX_HARNESS_PATH ?? '/e2e/fixtures/attachment-preview-harness.html';
const harnessUrl = new URL(harnessPath, appOrigin).href;
const integratedHarnessPath =
  process.env.ATTACHMENT_PREVIEW_HARNESS_PATH ?? '/e2e/fixtures/production/integrated-preview.html';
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

interface IntegratedPreviewHarnessApi {
  setMarkdown(source: string): void;
  setMermaid(source: string): void;
  setImage(base64: string, mimeType: string, format: 'PNG' | 'GIF', filename: string): void;
  open(): void;
  close(): void;
}

declare global {
  interface Window {
    __horizonAttachmentPreviewHarness?: IntegratedPreviewHarnessApi;
  }
}

interface MermaidStartupDiagnostics {
  errors: string[];
  policyViolations: Array<{ directive: string; blockedURI: string }>;
  messages: Array<{ type: unknown; reason: unknown; sourceIsParent: boolean }>;
  caughtErrorConstructors: string[];
}

test('semicolon-restricted Mermaid fails locally while valid semicolon syntax renders', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await installMermaidDimensionProbe(page);
  await page.goto(integratedHarnessUrl);

  const initialDialog = page.getByRole('dialog', { name: 'preview.md' });
  await expect(
    initialDialog.getByTestId('markdown-mermaid-slot-0').locator('[data-state="ready"]')
  ).toBeVisible({ timeout: 30_000 });

  const diagramRequests: string[] = [];
  page.on('request', (request) => diagramRequests.push(request.url()));

  await page.evaluate((source) => {
    const harness = window.__horizonAttachmentPreviewHarness;
    if (!harness) throw new Error('The integrated preview harness is not ready.');
    harness.setMermaid(source);
  }, 'flowchart TD; A --> B; style A fill:#f00;');

  const dialog = page.getByRole('dialog', { name: 'diagram.mmd' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('could not be previewed');
  await expect(dialog.getByRole('button', { name: 'Download original' })).toBeVisible();
  await expect(dialog.getByTitle('Mermaid diagram preview')).toHaveCount(0);
  await expect(dialog.locator('[data-preview-scroll-container] svg')).toHaveCount(0);
  await expect(
    dialog.locator('[data-preview-scroll-container] style, [data-preview-scroll-container] [style]')
  ).toHaveCount(0);
  expect(diagramRequests).toEqual([]);

  await page.evaluate((source) => {
    const harness = window.__horizonAttachmentPreviewHarness;
    if (!harness) throw new Error('The integrated preview harness is not ready.');
    harness.setMermaid(source);
  }, 'graph TD; A-->B; B-->C;');

  const frame = dialog.getByTitle('Mermaid diagram preview');
  const svg = dialog.frameLocator('[title="Mermaid diagram preview"]').locator('svg');
  await expect(dialog.getByText('Mermaid diagram ready.')).toBeVisible({ timeout: 30_000 });
  await expect(svg).toContainText('A');
  await expect(svg).toContainText('B');
  await expect(svg).toContainText('C');
  await expectMermaidDiagramVisiblySized(page, frame, svg, 'light');
  expect(diagramRequests).toEqual([]);
});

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

test(
  'integrated read-only Markdown keeps active content inert around the real Mermaid sandbox',
  { tag: ['@AC-80.3', '@AC-80.5', '@AC-80.9'] },
  async ({ page }) => {
    test.setTimeout(120_000);
    const externalRequests: string[] = [];
    const notesApiRequests: string[] = [];
    const unsafeNavigations: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== appOrigin) externalRequests.push(url.href);
      if (url.origin === appOrigin && url.pathname.startsWith('/api/v1/notes')) {
        notesApiRequests.push(url.href);
      }
    });
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        if (frame.url() !== integratedHarnessUrl) unsafeNavigations.push(frame.url());
      } else if (!['about:blank', 'about:srcdoc'].includes(frame.url())) {
        unsafeNavigations.push(frame.url());
      }
    });
    await page.route('**/*', async (route) => {
      const requestUrl = new URL(route.request().url());
      if (requestUrl.origin !== appOrigin) {
        await route.fulfill({ status: 200, body: 'blocked external sink' });
        return;
      }
      await route.continue();
    });

    await installMermaidDimensionProbe(page);
    await page.goto(integratedHarnessPath);
    const dialog = page.getByRole('dialog', { name: 'preview.md' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { level: 1, name: 'Safe preview' })).toBeVisible();
    await expect(dialog.getByRole('table')).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: 'Task item' })).toBeDisabled();
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await expect(dialog.locator('[contenteditable="true"]')).toHaveCount(0);
    const validFrame = dialog.getByTitle('Mermaid diagram preview');
    const frameSvg = dialog.frameLocator('[title="Mermaid diagram preview"]').locator('svg');
    for (const theme of ['dark', 'light'] as const) {
      await page.getByLabel('Theme').selectOption(theme);
      await expect(
        dialog.locator('[data-testid="markdown-mermaid-slot-0"] [data-state="ready"]')
      ).toBeVisible({ timeout: 60_000 });
      await expect(frameSvg).toContainText('Start');
      await expect(frameSvg).toContainText('Finish');
      await expectMermaidDiagramVisiblySized(page, validFrame, frameSvg, theme);
    }
    await expect(frameSvg).toContainText('Start');
    await expect(frameSvg).toContainText('Finish');
    await expect(validFrame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(validFrame).not.toHaveAttribute('sandbox', /allow-same-origin/);
    await expect(dialog.locator('svg')).toHaveCount(2);
    await expect(
      dialog.getByRole('button', { name: 'Close' }).locator('svg[aria-hidden="true"]')
    ).toHaveCount(1);
    await expect(
      dialog.getByRole('button', { name: 'Download original' }).locator('svg[aria-hidden="true"]')
    ).toHaveCount(1);
    await expect(dialog.locator('[data-markdown-preview] svg')).toHaveCount(0);

    await page.evaluate(() => {
      localStorage.setItem('attachment-preview-canary', 'untouched');
      sessionStorage.setItem('attachment-preview-canary', 'untouched');
      document.cookie = 'attachment-preview-canary=untouched; path=/; SameSite=Strict';
      document.body.dataset.attachmentPreviewCanary = 'untouched';
      window.addEventListener('message', (event) => {
        if ((event.data as { type?: unknown } | null)?.type === 'preview-exploit') {
          document.body.dataset.attachmentPreviewExploit = 'received';
        }
      });
    });
    const opaqueFrame = page
      .frames()
      .find((frame) => frame.parentFrame() === page.mainFrame() && frame.url() === 'about:srcdoc');
    expect(opaqueFrame).toBeDefined();
    const isolation = await opaqueFrame!.evaluate(() => {
      const blocked = (read: () => unknown) => {
        try {
          read();
          return false;
        } catch {
          return true;
        }
      };
      let cookieAccessDenied = false;
      let parentCookieVisible = false;
      try {
        parentCookieVisible = document.cookie.includes('attachment-preview-canary=untouched');
      } catch {
        cookieAccessDenied = true;
      }
      return {
        parentDocumentBlocked: blocked(() => window.parent.document.body),
        localStorageBlocked: blocked(() =>
          window.localStorage.getItem('attachment-preview-canary')
        ),
        sessionStorageBlocked: blocked(() =>
          window.sessionStorage.getItem('attachment-preview-canary')
        ),
        cookieAccessDenied,
        parentCookieVisible,
      };
    });
    expect(isolation).toEqual({
      parentDocumentBlocked: true,
      localStorageBlocked: true,
      sessionStorageBlocked: true,
      cookieAccessDenied: true,
      parentCookieVisible: false,
    });

    const hostileMarkdown = createMarkdownPreviewSecurityFixture(attackOrigin);
    await setIntegratedMarkdown(page, hostileMarkdown);
    const hostileDialog = page.getByRole('dialog', { name: 'preview.md' });
    await expect(
      hostileDialog.getByRole('heading', { name: 'After hostile content' })
    ).toBeVisible();
    const hostileSlot = hostileDialog.getByTestId('markdown-mermaid-slot-0');
    await expect(hostileSlot.getByRole('alert')).toContainText(/could not be previewed/i);
    await expect(hostileSlot.getByRole('button', { name: /retry/i })).toHaveCount(0);
    expect(await hostileSlot.locator('iframe').count()).toBe(0);
    expect(
      await hostileDialog
        .locator(
          '[data-markdown-preview] script, [data-markdown-preview] form, [data-markdown-preview] [onerror]'
        )
        .count()
    ).toBe(0);
    expect(
      await hostileDialog
        .locator('[data-markdown-preview] img, [data-markdown-preview] [src]')
        .count()
    ).toBe(0);
    await expect(hostileDialog.getByRole('img', { name: 'external tracking image' })).toBeVisible();
    await expect(hostileDialog.getByRole('img', { name: 'relative tracking image' })).toBeVisible();
    await expect(hostileDialog.getByRole('img', { name: 'inline tracking image' })).toBeVisible();
    await expect(hostileDialog.getByText('obfuscated')).toBeVisible();
    await expect(hostileDialog.getByRole('link', { name: 'obfuscated' })).toHaveCount(0);
    const fragment = hostileDialog.getByRole('link', { name: 'same-page fragment' });
    await expect(fragment).toHaveAttribute('href', '#integrated-preview-probe');
    const initialUrl = page.url();
    await fragment.click();
    expect(page.url()).toBe(initialUrl);
    const externalLink = hostileDialog.getByRole('link', { name: 'external reference' });
    await expect(externalLink).toHaveAttribute('target', '_blank');
    await expect(externalLink).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(externalLink).toHaveAttribute('href', `${attackOrigin}/reference`);
    await page.waitForTimeout(150);
    expect(
      await page.evaluate(
        () => (window as Window & { __markdownAttack?: boolean }).__markdownAttack
      )
    ).toBe(undefined);
    expect(await page.evaluate(() => localStorage.getItem('attachment-preview-canary'))).toBe(
      'untouched'
    );
    expect(await page.evaluate(() => sessionStorage.getItem('attachment-preview-canary'))).toBe(
      'untouched'
    );
    expect(await page.evaluate(() => document.cookie)).toContain(
      'attachment-preview-canary=untouched'
    );
    await expect(page.locator('body')).toHaveAttribute(
      'data-attachment-preview-canary',
      'untouched'
    );
    await expect(page.locator('body')).not.toHaveAttribute('data-attachment-preview-exploit');
    expect(externalRequests).toEqual([]);
    expect(notesApiRequests).toEqual([]);
    expect(unsafeNavigations).toEqual([]);

    await page.evaluate(() => {
      window.__horizonAttachmentPreviewHarness?.setMermaid(
        'flowchart TD\n  Standalone[Standalone] --> Complete[Complete]'
      );
    });
    const standaloneDialog = page.getByRole('dialog', { name: 'diagram.mmd' });
    await expect(standaloneDialog.getByTitle('Mermaid diagram preview')).toHaveAttribute(
      'sandbox',
      'allow-scripts'
    );
    const standaloneSvg = standaloneDialog
      .frameLocator('[title="Mermaid diagram preview"]')
      .locator('svg');
    await expect(standaloneSvg).toContainText('Standalone');
    await expect(standaloneSvg).toContainText('Complete');
    await expect(standaloneDialog.getByRole('button', { name: 'Copy source' })).toBeVisible();
    expect(externalRequests).toEqual([]);
    expect(notesApiRequests).toEqual([]);
    expect(unsafeNavigations).toEqual([]);
  }
);

test(
  'closing an integrated Markdown preview disposes its active frame and cancels queued diagrams',
  { tag: ['@AC-80.10', '@AC-80.14'] },
  async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto(integratedHarnessPath);
    await expect(page.getByRole('dialog')).toBeVisible();
    await setIntegratedMarkdown(page, createEmbeddedMermaidStressMarkdown());
    await expect(page.locator('[data-testid="markdown-mermaid-slot-0"] iframe')).toBeAttached({
      timeout: 30_000,
    });
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('iframe[title="Mermaid diagram preview"]')).toHaveCount(0);
    await page.waitForTimeout(250);
    expect(page.frames().filter((frame) => frame.url() === 'about:srcdoc')).toHaveLength(0);
  }
);

test(
  'integrated preview contains maximum Markdown, diagram and image workloads with measurable cleanup',
  { tag: ['@AC-80.10', '@AC-80.14'] },
  async ({ page }) => {
    test.setTimeout(240_000);
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    await page.goto(integratedHarnessPath);
    await expect(page.getByRole('dialog')).toBeVisible();
    const observations: Array<Record<string, number | string | null>> = [];

    const twentyStarted = Date.now();
    await setIntegratedMarkdown(page, createEmbeddedMermaidStressMarkdown());
    const readySlots = page.locator('[data-testid^="markdown-mermaid-slot-"] [data-state="ready"]');
    await expect(readySlots).toHaveCount(20, { timeout: 150_000 });
    const twentyRenderedMs = Date.now() - twentyStarted;
    const framesBeforeClose = page.frames().length;
    const memoryBeforeClose = await page.evaluate(
      () =>
        (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
          ?.usedJSHeapSize ?? null
    );
    observations.push({ twentyRenderedMs, framesBeforeClose, memoryBeforeClose });
    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('iframe[title="Mermaid diagram preview"]')).toHaveCount(0);
    const framesAfterClose = page.frames().filter((frame) => frame.url() === 'about:srcdoc').length;
    expect(framesAfterClose).toBe(0);
    observations.push({ framesAfterClose });

    const maximumMarkdown = createMaximumMarkdownSource();
    const maximumStarted = Date.now();
    await setIntegratedMarkdown(page, maximumMarkdown);
    await expect(page.getByRole('heading', { name: 'Maximum size Markdown source' })).toBeVisible();
    observations.push({
      maximumMarkdownBytes: Buffer.byteLength(maximumMarkdown),
      maximumMarkdownMs: Date.now() - maximumStarted,
    });

    const longToken = createLongMarkdownTokenSource();
    const longTokenStarted = Date.now();
    await setIntegratedMarkdown(page, longToken);
    const longTokenCode = page.locator('[data-markdown-preview] code');
    const expectedLongToken = 'x'.repeat(80_000);
    await expect
      .poll(async () => {
        const text = await longTokenCode.textContent();
        return {
          codeUnits: text?.length ?? 0,
          payloadMatches: text?.slice(0, expectedLongToken.length) === expectedLongToken,
          suffix: text?.slice(expectedLongToken.length) ?? null,
        };
      })
      .toEqual({ codeUnits: 80_001, payloadMatches: true, suffix: '\n' });
    observations.push({ longTokenMs: Date.now() - longTokenStarted, longTokenUnits: 80_000 });

    const nodeStress = createMarkdownNodeStressSource();
    const nodeStressStarted = Date.now();
    await setIntegratedMarkdown(page, nodeStress);
    await expect(page.locator('[data-markdown-preview] li')).toHaveCount(6_665);
    observations.push({ nodeStressMs: Date.now() - nodeStressStarted, markdownListItems: 6_665 });

    const consoleErrorsBeforeDeepMarkdown = consoleErrors.length;
    await setIntegratedMarkdown(page, createDeepMarkdownSource());
    await expect(page.getByRole('alert')).toContainText(/could not be previewed/i);
    expect(await page.locator('[data-markdown-preview] blockquote').count()).toBe(0);
    await expect(page.getByRole('button', { name: /retry/i })).toHaveCount(0);
    expect(consoleErrors.slice(consoleErrorsBeforeDeepMarkdown)).toEqual([]);
    expect(pageErrors).toEqual([]);

    const edgeLimitSource = createMermaidEdgesSource(501);
    await setIntegratedMarkdown(page, `\`\`\`mermaid\n${edgeLimitSource}\n\`\`\``);
    await expect(page.getByTestId('markdown-mermaid-slot-0').getByRole('alert')).toContainText(
      /could not be previewed/i,
      { timeout: 30_000 }
    );
    expect(await page.locator('[data-testid="markdown-mermaid-slot-0"] iframe').count()).toBe(0);

    await setIntegratedMarkdown(page, `\`\`\`mermaid\n${createOversizedMermaidSource()}\n\`\`\``);
    await expect(page.getByTestId('markdown-mermaid-slot-0').getByRole('alert')).toContainText(
      /could not be previewed/i
    );
    expect(await page.locator('[data-testid="markdown-mermaid-slot-0"] iframe').count()).toBe(0);

    const largePng = createLargePreviewPng();
    expect(largePng.buffer.byteLength).toBeLessThan(20_971_520);
    const pngStarted = Date.now();
    await setIntegratedImage(page, largePng);
    const largeImage = page.getByRole('img', { name: largePng.name });
    await expect(largeImage).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => largeImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(512);
    await largeImage.scrollIntoViewIfNeeded();
    const staticImageScreenshot = await largeImage.screenshot({ animations: 'allow' });
    await page.waitForTimeout(350);
    expect(await largeImage.screenshot({ animations: 'allow' })).toEqual(staticImageScreenshot);
    observations.push({
      largePngBytes: largePng.buffer.byteLength,
      largePngMs: Date.now() - pngStarted,
    });

    const animatedGif = createAnimatedPreviewGif();
    await setIntegratedImage(page, animatedGif);
    const gifImage = page.getByRole('img', { name: animatedGif.name });
    await expect(gifImage).toBeVisible();
    await expect
      .poll(() => gifImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(64);
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
    await gifImage.scrollIntoViewIfNeeded();
    await gifImage.evaluate((image: HTMLImageElement) => image.decode());
    // Canvas drawImage() uses an animated image's default or first frame; sample its visible paint.
    const initialGifScreenshot = await gifImage.screenshot({ animations: 'allow' });
    await expect
      .poll(
        async () =>
          !(await gifImage.screenshot({ animations: 'allow' })).equals(initialGifScreenshot),
        { timeout: 10_000, intervals: [100, 200, 400] }
      )
      .toBe(true);
    observations.push({
      animatedGifBytes: animatedGif.buffer.byteLength,
      animatedGifFramesObserved: 2,
    });

    await page.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('iframe[title="Mermaid diagram preview"]')).toHaveCount(0);
    const report = {
      browser: await page.evaluate(() => navigator.userAgent),
      measurements: observations,
      framesAfterFinalClose: page.frames().filter((frame) => frame.url() === 'about:srcdoc').length,
    };
    await test.info().attach('attachment-preview-stress-observations', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json',
    });
    expect(report.framesAfterFinalClose).toBe(0);
  }
);

async function renderDiagram(page: Page, source: string, timeout = 5_000) {
  const state = page.getByTestId('render-state');
  await page.getByTestId('mermaid-source').fill(source);
  await page.getByTestId('render-mermaid').click();
  await expect(state).toHaveAttribute('data-state', 'settled', { timeout });
}

async function setIntegratedMarkdown(page: Page, source: string) {
  await page.waitForFunction(() => Boolean(window.__horizonAttachmentPreviewHarness));
  await page.evaluate((nextSource) => {
    const harness = window.__horizonAttachmentPreviewHarness;
    if (!harness) throw new Error('The integrated preview harness is not ready.');
    harness.setMarkdown(nextSource);
  }, source);
}

async function setIntegratedImage(
  page: Page,
  image: { buffer: Buffer; mimeType: string; name: string }
) {
  await page.waitForFunction(() => Boolean(window.__horizonAttachmentPreviewHarness));
  const format = image.mimeType === 'image/gif' ? ('GIF' as const) : ('PNG' as const);
  await page.evaluate(
    ({ base64, mimeType, format, filename }) => {
      const harness = window.__horizonAttachmentPreviewHarness;
      if (!harness) throw new Error('The integrated preview harness is not ready.');
      harness.setImage(base64, mimeType, format, filename);
    },
    {
      base64: image.buffer.toString('base64'),
      mimeType: image.mimeType,
      format,
      filename: image.name,
    }
  );
}

const integratedHarnessUrl = new URL(integratedHarnessPath, appOrigin).href;
