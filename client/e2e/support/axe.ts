import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { AxeBuilder } from '@axe-core/playwright';
import type { FrameLocator, Locator, Page } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const INTERACTIVE_CONTROL_SELECTOR =
  'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=option], [role=tab], [role=checkbox], [role=radio], [role=switch], [contenteditable=true], [tabindex]:not([tabindex="-1"])';
const require = createRequire(import.meta.url);
const AXE_CORE_SOURCE = readFileSync(
  createRequire(require.resolve('@axe-core/playwright')).resolve('axe-core/axe.min.js'),
  'utf8'
);

export interface AxeExclusion {
  readonly selector: string;
  readonly rules: readonly string[];
  readonly issue: number;
}

export interface AxeCheckOptions {
  readonly step: string;
  readonly exclusions?: readonly AxeExclusion[];
}

type AxeTargetSegment = string | readonly string[];

interface InteractionAxeNode {
  readonly target: readonly AxeTargetSegment[];
  readonly html: string;
  readonly impact?: string | null;
  readonly failureSummary?: string | null;
}

interface InteractionAxeViolation {
  readonly id: string;
  readonly impact?: string | null;
  readonly help: string;
  readonly nodes: readonly InteractionAxeNode[];
}

interface InteractionControl {
  readonly index: number;
  readonly previousScanValue: string | null;
  readonly description: string;
}

interface AxeRuntime {
  run(
    context: unknown,
    options: unknown
  ): Promise<{ readonly violations: readonly InteractionAxeViolation[] }>;
}

function targetSegmentSelector(segment: AxeTargetSegment): string {
  return typeof segment === 'string' ? segment : segment.join(' >>> ');
}

function resolveAxeTarget(page: Page, target: readonly AxeTargetSegment[]): Locator | null {
  if (target.length === 0) return null;

  let scope: Page | FrameLocator = page;
  for (const frameSegment of target.slice(0, -1)) {
    scope = scope.frameLocator(targetSegmentSelector(frameSegment));
  }

  const elementSegment = target.at(-1);
  return elementSegment === undefined ? null : scope.locator(targetSegmentSelector(elementSegment));
}

async function axeNodeMatches(
  page: Page,
  target: readonly AxeTargetSegment[],
  nodeHtml: string,
  selector: string
): Promise<boolean> {
  try {
    const targetLocator = resolveAxeTarget(page, target);
    if (!targetLocator) return false;

    const count = await targetLocator.count();
    if (count === 0) return false;

    let nodeLocator = targetLocator;
    if (count > 1) {
      const matchingIndexes = await targetLocator.evaluateAll(
        (elements, reportedHtml) =>
          elements.flatMap((element, index) =>
            element instanceof Element && element.outerHTML === reportedHtml ? [index] : []
          ),
        nodeHtml
      );
      if (matchingIndexes.length !== 1) return false;
      nodeLocator = targetLocator.nth(matchingIndexes[0]!);
    }

    return await nodeLocator.evaluate(
      (element, authorSelector) => element instanceof Element && element.matches(authorSelector),
      selector
    );
  } catch {
    return false;
  }
}

function describeTarget(target: readonly AxeTargetSegment[]): string {
  return target.map(targetSegmentSelector).join(' -> ');
}

async function waitForCssTransitions(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const transitions = document
      .getAnimations()
      .filter(
        (animation): animation is CSSTransition =>
          typeof CSSTransition !== 'undefined' && animation instanceof CSSTransition
      );
    await Promise.all(transitions.map((transition) => transition.finished.catch(() => undefined)));
  });
}

async function movePointerAwayFromControls(page: Page): Promise<void> {
  const point = await page.evaluate((controlSelector) => {
    const columns = 12;
    const rows = 10;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const x = Math.floor(((column + 0.5) * window.innerWidth) / columns);
        const y = Math.floor(((row + 0.5) * window.innerHeight) / rows);
        const target = document.elementFromPoint(x, y);
        if (!target) continue;
        const controls = document.querySelectorAll(controlSelector);
        const insideControl = [...controls].some(
          (control) => control === target || control.contains(target)
        );
        if (!insideControl) return { x, y };
      }
    }
    return null;
  }, INTERACTIVE_CONTROL_SELECTOR);

  if (!point) throw new Error('Could not move the pointer outside every interactive control.');
  await page.mouse.move(point.x, point.y);
}

async function injectAxeCoreIfNeeded(page: Page): Promise<void> {
  const hasAxe = await page.evaluate(() => Boolean((window as Window & { axe?: AxeRuntime }).axe));
  if (!hasAxe) await page.addScriptTag({ content: AXE_CORE_SOURCE });
}

async function scanControlContrast(
  page: Page,
  selector: string
): Promise<readonly InteractionAxeViolation[]> {
  return page.evaluate(async (controlSelector) => {
    const axe = (window as Window & { axe?: AxeRuntime }).axe;
    if (!axe) throw new Error('axe-core was not injected into the page.');

    const { violations } = await axe.run(
      { include: [[controlSelector]] },
      { runOnly: { type: 'rule', values: ['color-contrast'] }, resultTypes: ['violations'] }
    );
    return violations;
  }, selector);
}

export async function expectNoAxeViolations(page: Page, options: AxeCheckOptions): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const remainingViolations = [];
  for (const violation of violations) {
    const nodes = [];
    for (const node of violation.nodes) {
      let excluded = false;
      for (const exclusion of options.exclusions ?? []) {
        if (
          exclusion.rules.includes(violation.id) &&
          (await axeNodeMatches(page, node.target, node.html, exclusion.selector))
        ) {
          excluded = true;
          break;
        }
      }
      if (!excluded) nodes.push(node);
    }
    if (nodes.length > 0) remainingViolations.push({ violation, nodes });
  }

  if (remainingViolations.length === 0) return;

  const lines = [`axe violations after ${options.step}:`];
  for (const { violation, nodes } of remainingViolations) {
    for (const node of nodes) {
      lines.push(
        `- ${violation.id} (${node.impact ?? violation.impact ?? 'unknown'}) at ${describeTarget(node.target)}:`,
        `  element: ${node.html}`,
        `  ${node.failureSummary?.trim() || violation.help}`
      );
    }
  }

  throw new Error(lines.join('\n'));
}

export async function expectNoInteractionContrastViolations(
  page: Page,
  options: AxeCheckOptions
): Promise<void> {
  const previousFocus = await page.evaluateHandle(() => document.activeElement);
  let controls: readonly InteractionControl[] = [];
  const findings: {
    readonly interaction: 'hover' | 'focus';
    readonly description: string;
    readonly violation: InteractionAxeViolation;
    readonly node: InteractionAxeNode;
  }[] = [];

  try {
    await injectAxeCoreIfNeeded(page);
    controls = await page.evaluate((controlSelector) => {
      const elements = [...document.querySelectorAll(controlSelector)].filter((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          getComputedStyle(element).visibility !== 'hidden' &&
          !element.matches(':disabled') &&
          !element.closest('[inert], [aria-hidden="true"]')
        );
      });

      return elements.map((element, index) => {
        const previousScanValue = element.getAttribute('data-contrast-scan');
        element.setAttribute('data-contrast-scan', String(index));

        const labelledByText = (element.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '')
          .filter(Boolean)
          .join(' ');
        const labelsText =
          element instanceof HTMLInputElement ||
          element instanceof HTMLSelectElement ||
          element instanceof HTMLTextAreaElement ||
          element instanceof HTMLButtonElement
            ? [...(element.labels ?? [])]
                .map((label) => label.textContent?.replace(/\s+/g, ' ').trim() ?? '')
                .filter(Boolean)
                .join(' ')
            : '';
        const valueText =
          element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
            ? element.value.trim()
            : '';
        const name =
          element.getAttribute('aria-label')?.replace(/\s+/g, ' ').trim() ||
          labelledByText ||
          labelsText ||
          valueText ||
          element.textContent?.replace(/\s+/g, ' ').trim() ||
          element.getAttribute('title')?.replace(/\s+/g, ' ').trim() ||
          element.getAttribute('placeholder')?.replace(/\s+/g, ' ').trim() ||
          '';
        const id = element.id.trim();
        const tag = element.tagName.toLowerCase();

        return {
          index,
          previousScanValue,
          description: `${tag}${id ? `#${id}` : ''}${name ? ` "${name}"` : ''}`,
        };
      });
    }, INTERACTIVE_CONTROL_SELECTOR);

    const collectFindings = async (
      control: InteractionControl,
      interaction: 'hover' | 'focus'
    ): Promise<void> => {
      const selector = `[data-contrast-scan="${control.index}"]`;
      const violations = await scanControlContrast(page, selector);
      for (const violation of violations) {
        for (const node of violation.nodes) {
          let excluded = false;
          for (const exclusion of options.exclusions ?? []) {
            if (
              exclusion.rules.includes(violation.id) &&
              (await axeNodeMatches(page, node.target, node.html, exclusion.selector))
            ) {
              excluded = true;
              break;
            }
          }
          if (!excluded)
            findings.push({ interaction, description: control.description, violation, node });
        }
      }
    };

    for (const control of controls) {
      const selector = `[data-contrast-scan="${control.index}"]`;
      const locator = page.locator(selector);
      await locator.scrollIntoViewIfNeeded();
      const canHover = await locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        );
        return target !== null && (target === element || element.contains(target));
      });
      if (canHover) await locator.hover();
      await waitForCssTransitions(page);
      await collectFindings(control, 'hover');
    }

    await movePointerAwayFromControls(page);
    for (const control of controls) {
      const selector = `[data-contrast-scan="${control.index}"]`;
      const locator = page.locator(selector);
      await locator.scrollIntoViewIfNeeded();
      await page.keyboard.down('Shift');
      let becameFocused = false;
      try {
        becameFocused = await locator.evaluate((element) => {
          if (!(element instanceof HTMLElement)) return false;
          element.focus();
          return document.activeElement === element;
        });
      } finally {
        await page.keyboard.up('Shift');
      }
      if (!becameFocused) continue;
      await waitForCssTransitions(page);
      await collectFindings(control, 'focus');
    }
  } finally {
    try {
      if (controls.length > 0) {
        await page.evaluate((taggedControls) => {
          for (const control of taggedControls) {
            const element = document.querySelector(`[data-contrast-scan="${control.index}"]`);
            if (!element) continue;
            if (control.previousScanValue === null) {
              element.removeAttribute('data-contrast-scan');
            } else {
              element.setAttribute('data-contrast-scan', control.previousScanValue);
            }
          }
        }, controls);
      }
    } finally {
      try {
        await previousFocus.evaluate((element) => {
          if (element instanceof HTMLElement && element.isConnected) {
            element.focus({ preventScroll: true });
          }
        });
      } finally {
        await previousFocus.dispose();
      }
    }
  }

  if (findings.length === 0) return;

  const lines = [`axe violations after ${options.step}:`];
  for (const { interaction, description, violation, node } of findings) {
    lines.push(
      `- ${violation.id} (${node.impact ?? violation.impact ?? 'unknown'}) at ${interaction} ${description} -> ${describeTarget(node.target)}:`,
      `  element: ${node.html}`,
      `  ${node.failureSummary?.trim() || violation.help}`
    );
  }

  throw new Error(lines.join('\n'));
}
