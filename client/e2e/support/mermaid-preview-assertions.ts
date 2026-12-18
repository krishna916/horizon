import { expect, type Locator, type Page } from '@playwright/test';

interface RenderedDimensions {
  readonly width: number;
  readonly height: number;
}

interface StageMeasurement {
  readonly stageClientWidth: number;
  readonly stageClientHeight: number;
  readonly stageRectWidth: number;
  readonly stageRectHeight: number;
  readonly stageWidth: string;
  readonly stagePosition: string;
  readonly stageVisibility: string;
  readonly stageContain: string;
  readonly svgRectWidth: number;
  readonly svgRectHeight: number;
  readonly bboxX: number;
  readonly bboxY: number;
  readonly bboxWidth: number;
  readonly bboxHeight: number;
}

declare global {
  interface Window {
    __issue80MermaidRenderedDimensions?: RenderedDimensions[];
    __issue80MermaidStageMeasurements?: StageMeasurement[];
  }
}

export async function installMermaidDimensionProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const dimensions: RenderedDimensions[] = [];
    window.__issue80MermaidRenderedDimensions = dimensions;
    const stageMeasurements: StageMeasurement[] = [];
    window.__issue80MermaidStageMeasurements = stageMeasurements;

    const originalGetBBox = SVGSVGElement.prototype.getBBox;
    Object.defineProperty(SVGSVGElement.prototype, 'getBBox', {
      configurable: true,
      value: function instrumentedGetBBox(
        this: SVGSVGElement,
        ...args: Parameters<typeof originalGetBBox>
      ) {
        const bounds = originalGetBBox.apply(this, args);
        const stage = this.closest<HTMLElement>('[aria-hidden="true"]');
        if (stage) {
          const stageStyle = getComputedStyle(stage);
          if (stageStyle.position === 'absolute' && stageStyle.left === '-10000px') {
            const stageRect = stage.getBoundingClientRect();
            const svgRect = this.getBoundingClientRect();
            stageMeasurements.push({
              stageClientWidth: stage.clientWidth,
              stageClientHeight: stage.clientHeight,
              stageRectWidth: stageRect.width,
              stageRectHeight: stageRect.height,
              stageWidth: stageStyle.width,
              stagePosition: stageStyle.position,
              stageVisibility: stageStyle.visibility,
              stageContain: stageStyle.contain,
              svgRectWidth: svgRect.width,
              svgRectHeight: svgRect.height,
              bboxX: bounds.x,
              bboxY: bounds.y,
              bboxWidth: bounds.width,
              bboxHeight: bounds.height,
            });
          }
        }
        return bounds;
      },
    });

    window.addEventListener('message', (event: MessageEvent<unknown>) => {
      const mermaidFrame = Array.from(
        document.querySelectorAll<HTMLIFrameElement>('iframe[title="Mermaid diagram preview"]')
      ).some((iframe) => iframe.contentWindow === event.source);
      if (!mermaidFrame) return;
      if (typeof event.data !== 'object' || event.data === null) return;
      const message = event.data as Record<string, unknown>;
      if (
        message.type === 'rendered' &&
        typeof message.width === 'number' &&
        Number.isFinite(message.width) &&
        typeof message.height === 'number' &&
        Number.isFinite(message.height)
      ) {
        dimensions.push({ width: message.width, height: message.height });
      }
    });
  });
}

export async function expectMermaidNodeLabels(
  svg: Locator,
  expectedLabels: readonly string[],
  timeout = 30_000
): Promise<string[][]> {
  await expect(svg).toBeVisible({ timeout });
  const nodeLabels = await svg.evaluate((root) =>
    Array.from(root.querySelectorAll<SVGGElement>('.node'))
      .map((node) => {
        const lines = Array.from(node.querySelectorAll('text')).flatMap((text) => {
          const rowTspans = Array.from(text.children).filter(
            (child) => child.localName === 'tspan'
          );
          return rowTspans.length > 0
            ? rowTspans.map((tspan) => tspan.textContent ?? '')
            : [text.textContent ?? ''];
        });
        const label = lines.join(' ').replace(/\s+/g, ' ').trim();
        return { label, lines };
      })
      .filter(({ label }) => label.length > 0)
  );
  const actualLabels = nodeLabels.map(({ label }) => label).sort();
  const sortedExpectedLabels = [...expectedLabels].sort();

  expect(
    actualLabels,
    `Mermaid node labels differed. Expected ${JSON.stringify(sortedExpectedLabels)}; tspans=${JSON.stringify(nodeLabels.map(({ lines }) => lines))}`
  ).toEqual(sortedExpectedLabels);
  return nodeLabels.map(({ lines }) => lines);
}

export async function expectMermaidDiagramVisiblySized(
  page: Page,
  frame: Locator,
  svg: Locator,
  theme: 'light' | 'dark'
): Promise<void> {
  const frameMetrics = await frame.evaluate((element) => {
    const iframe = element as HTMLIFrameElement;
    const style = getComputedStyle(iframe);
    const rect = iframe.getBoundingClientRect();
    return {
      inlineWidth: iframe.style.width,
      inlineHeight: iframe.style.height,
      computedWidth: style.width,
      computedHeight: style.height,
      rectWidth: rect.width,
      rectHeight: rect.height,
      backgroundColor: style.backgroundColor,
    };
  });
  const svgMetrics = await svg.evaluate((element) => {
    const root = element as SVGSVGElement;
    const style = getComputedStyle(root);
    const rect = root.getBoundingClientRect();
    const viewBox = root.viewBox.baseVal;
    const nodeRects = Array.from(root.querySelectorAll<SVGGraphicsElement>('.node')).map((node) => {
      const nodeRect = node.getBoundingClientRect();
      return { width: nodeRect.width, height: nodeRect.height };
    });
    const htmlBackgroundColor = getComputedStyle(document.documentElement).backgroundColor;
    const bodyBackgroundColor = getComputedStyle(document.body).backgroundColor;
    const toRgba = (color: string): number[] | null => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    };

    return {
      viewBoxAttribute: root.getAttribute('viewBox'),
      viewBox: { width: viewBox.width, height: viewBox.height },
      widthAttribute: root.getAttribute('width'),
      heightAttribute: root.getAttribute('height'),
      styleAttribute: root.getAttribute('style'),
      computedWidth: style.width,
      computedHeight: style.height,
      maxWidth: style.maxWidth,
      rectWidth: rect.width,
      rectHeight: rect.height,
      nodeRects,
      htmlBackgroundColor,
      htmlBackgroundRgba: toRgba(htmlBackgroundColor),
      bodyBackgroundColor,
      bodyBackgroundRgba: toRgba(bodyBackgroundColor),
    };
  });
  const postedDimensions = await page.evaluate(
    () => window.__issue80MermaidRenderedDimensions?.at(-1) ?? null
  );
  const mermaidFrame = page.frames().find((candidate) => {
    return candidate.parentFrame() === page.mainFrame() && candidate.url() === 'about:srcdoc';
  });
  const stageMeasurements = mermaidFrame
    ? await mermaidFrame.evaluate(() => window.__issue80MermaidStageMeasurements ?? [])
    : [];
  const diagnostics = JSON.stringify(
    { theme, postedDimensions, frameMetrics, svgMetrics, stageMeasurements },
    null,
    2
  );
  const postedWidth = postedDimensions?.width ?? 0;
  const postedHeight = postedDimensions?.height ?? 0;
  const boundedViewBoxWidth = Math.max(1, Math.min(4096, Math.ceil(svgMetrics.viewBox.width)));
  const boundedViewBoxHeight = Math.max(1, Math.min(4096, Math.ceil(svgMetrics.viewBox.height)));

  expect(
    postedDimensions,
    `Mermaid render dimensions were not posted. ${diagnostics}`
  ).not.toBeNull();
  expect(
    stageMeasurements.length,
    `Mermaid staging measurements are missing. ${diagnostics}`
  ).toBeGreaterThan(0);
  expect(
    stageMeasurements.some(
      (measurement) =>
        measurement.stageClientWidth >= 120 &&
        measurement.bboxWidth >= 100 &&
        measurement.bboxHeight >= 40
    ),
    `Mermaid staging SVG did not receive a measurable layout box. ${diagnostics}`
  ).toBe(true);
  expect(
    stageMeasurements.every(
      (measurement) =>
        measurement.stageVisibility === 'hidden' &&
        !/(?:paint|size|strict|content)/.test(measurement.stageContain)
    ),
    `Mermaid staging must stay hidden without paint or size containment. ${diagnostics}`
  ).toBe(true);
  expect(postedWidth, `Posted width must match the SVG viewBox. ${diagnostics}`).toBe(
    boundedViewBoxWidth
  );
  expect(postedHeight, `Posted height must match the SVG viewBox. ${diagnostics}`).toBe(
    boundedViewBoxHeight
  );
  expect(
    frameMetrics.inlineHeight,
    `Iframe height must use the posted height. ${diagnostics}`
  ).toBe(`${postedHeight}px`);
  expect(
    frameMetrics.rectWidth,
    `Mermaid iframe is too narrow. ${diagnostics}`
  ).toBeGreaterThanOrEqual(120);
  expect(
    frameMetrics.rectHeight,
    `Mermaid iframe is too short. ${diagnostics}`
  ).toBeGreaterThanOrEqual(80);
  expect(svgMetrics.rectWidth, `Mermaid SVG is too narrow. ${diagnostics}`).toBeGreaterThanOrEqual(
    100
  );
  expect(svgMetrics.rectHeight, `Mermaid SVG is too short. ${diagnostics}`).toBeGreaterThanOrEqual(
    64
  );
  expect(
    svgMetrics.nodeRects.length,
    `Mermaid nodes are missing. ${diagnostics}`
  ).toBeGreaterThanOrEqual(2);
  expect(
    svgMetrics.nodeRects.every((node) => node.width >= 40 && node.height >= 20),
    `Mermaid nodes are not visibly sized. ${diagnostics}`
  ).toBe(true);
  expect(svgMetrics.maxWidth, `Mermaid SVG has a zero max-width. ${diagnostics}`).not.toBe('0px');

  const htmlBackground = svgMetrics.htmlBackgroundRgba;
  expect(
    htmlBackground,
    `Mermaid frame has no readable background color. ${diagnostics}`
  ).not.toBeNull();
  const backgroundRgb = htmlBackground?.slice(0, 3) ?? [0, 0, 0];
  const backgroundAlpha = htmlBackground?.[3] ?? 0;
  const bodyBackground = svgMetrics.bodyBackgroundRgba;
  expect(bodyBackground?.[3], `Mermaid frame body background is transparent. ${diagnostics}`).toBe(
    255
  );
  const backgroundLightness = Math.max(...backgroundRgb);
  expect(backgroundAlpha, `Mermaid frame background is transparent. ${diagnostics}`).toBe(255);
  if (theme === 'dark') {
    expect(
      backgroundLightness,
      `Dark Mermaid frame background is too light. ${diagnostics}`
    ).toBeLessThanOrEqual(80);
    expect(Math.max(...(bodyBackground?.slice(0, 3) ?? [255, 255, 255]))).toBeLessThanOrEqual(80);
  } else {
    expect(
      backgroundLightness,
      `Light Mermaid frame background is too dark. ${diagnostics}`
    ).toBeGreaterThanOrEqual(240);
    expect(Math.max(...(bodyBackground?.slice(0, 3) ?? [0, 0, 0]))).toBeGreaterThanOrEqual(240);
  }
}
