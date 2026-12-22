import { AxeBuilder } from '@axe-core/playwright';
import type { FrameLocator, Locator, Page } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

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
