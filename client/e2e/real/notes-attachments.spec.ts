import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Locator, Page, TestInfo } from '@playwright/test';
import type { createApi, NoteDetail } from '../support/api';
import { CSV_FILE, TEXT_FILE } from '../support/files';
import { expect, test } from '../support/fixtures';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';
import {
  instantNanoseconds,
  requireNote,
  textDocument,
  uniqueTitle,
} from '../support/note-file-helpers';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fileInput(fixture: { name: string; mimeType: string; buffer: Buffer }) {
  return { name: fixture.name, mimeType: fixture.mimeType, buffer: fixture.buffer };
}

const MOBILE_GEOMETRY_FILENAME =
  'issue-100-long-filename-for-mobile-notes-attachment-layout-regression.txt';
const MOBILE_GEOMETRY_FILE = { ...TEXT_FILE, name: MOBILE_GEOMETRY_FILENAME };
type NotesApi = ReturnType<typeof createApi>;

interface GeometryNote {
  readonly noteId: number;
  readonly filename: string;
  readonly pickerOpened: boolean;
  readonly pickerFocused: boolean;
}

async function openNoteWithLongAttachment(api: NotesApi, page: Page): Promise<GeometryNote> {
  const title = uniqueTitle('Issue 100 responsive geometry baseline');
  const created = await api.createNote({
    title,
    content: textDocument('Synthetic content for the Issue 100 responsive geometry baseline.'),
  });
  await page.goto(`/notes/${created.id}`);
  await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
  await expectUiInvariants(page, {
    step: 'after opening the attachment geometry Note',
    allowBodyFocus: true,
  });

  const attachButton = page.getByRole('button', { name: 'Attach files', exact: true });
  await attachButton.scrollIntoViewIfNeeded();
  await attachButton.focus();
  const pickerFocused = await attachButton.evaluate(
    (element) => document.activeElement === element
  );
  const chooserPromise = page.waitForEvent('filechooser', { timeout: 1_500 }).catch(() => null);
  try {
    await attachButton.click({ timeout: 1_500 });
  } catch {
    // The measurement below records whether the visible picker was reachable.
  }
  const chooser = await chooserPromise;
  if (chooser) {
    await chooser.setFiles(fileInput(MOBILE_GEOMETRY_FILE));
  } else {
    // Keep the filename row available for measurement even if the visible picker is unreachable.
    await api.uploadAttachment(created.id, MOBILE_GEOMETRY_FILE, created.version);
    await page.reload();
  }

  await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: `Preview ${MOBILE_GEOMETRY_FILENAME}`, exact: true })
  ).toBeVisible();
  await expectUiInvariants(page, {
    step: 'after attaching the geometry fixture',
    allowBodyFocus: true,
  });
  return {
    noteId: created.id,
    filename: MOBILE_GEOMETRY_FILENAME,
    pickerOpened: chooser !== null,
    pickerFocused,
  };
}

async function measureControl(label: string, locator: Locator) {
  const present = (await locator.count()) > 0;
  if (!present) {
    return {
      label,
      present,
      visible: false,
      enabled: false,
      focused: false,
      focusError: 'Control was not found.',
      bounds: null,
      withinMain: false,
      withinViewport: false,
      clippingAncestors: [],
      accessibleName: '',
    };
  }

  const visible = await locator.isVisible();
  const enabled = await locator.isEnabled().catch(() => false);
  let focusError: string | null = null;
  if (visible && enabled) {
    try {
      await locator.focus({ timeout: 1_000 });
      await locator.scrollIntoViewIfNeeded({ timeout: 1_000 });
    } catch (error) {
      focusError = error instanceof Error ? error.message : String(error);
    }
  }

  const geometry = await locator
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const mainRect = element.closest('main')?.getBoundingClientRect() ?? null;
      const clippingAncestors: string[] = [];
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const overflowX = getComputedStyle(ancestor).overflowX;
        if (overflowX !== 'hidden' && overflowX !== 'clip') continue;
        const ancestorRect = ancestor.getBoundingClientRect();
        if (rect.left < ancestorRect.left - 0.5 || rect.right > ancestorRect.right + 0.5) {
          clippingAncestors.push(
            `${ancestor.tagName.toLowerCase()}${ancestor.id ? `#${ancestor.id}` : ''}`
          );
        }
      }
      const bounds = {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
      return {
        bounds,
        withinMain:
          mainRect !== null &&
          rect.left >= mainRect.left - 0.5 &&
          rect.right <= mainRect.right + 0.5,
        withinViewport: rect.left >= -0.5 && rect.right <= window.innerWidth + 0.5,
        clippingAncestors,
        accessibleName:
          element.getAttribute('aria-label') ??
          element.getAttribute('title') ??
          element.textContent?.trim().replace(/\s+/g, ' ') ??
          '',
      };
    })
    .catch(() => null);
  const focused = await locator
    .evaluate((element) => document.activeElement === element)
    .catch(() => false);

  return {
    label,
    present,
    visible,
    enabled,
    focused,
    focusError,
    bounds: geometry?.bounds ?? null,
    withinMain: geometry?.withinMain ?? false,
    withinViewport: geometry?.withinViewport ?? false,
    clippingAncestors: geometry?.clippingAncestors ?? [],
    accessibleName: geometry?.accessibleName ?? '',
  };
}

async function measureResponsiveGeometry(
  page: Page,
  width: number,
  filename: string,
  height = 844
) {
  await page.setViewportSize({ width, height });
  const controls = [
    ['Note title', page.getByRole('textbox', { name: 'Note title', exact: true })],
    ['Note editor', page.locator('[contenteditable="true"]').first()],
    ['Back to Notes', page.getByRole('button', { name: 'Back to Notes', exact: true })],
    ['Bold toolbar command', page.getByRole('button', { name: 'Bold', exact: true })],
    ['Attach files picker', page.getByRole('button', { name: 'Attach files', exact: true })],
    ['Filename action', page.getByRole('button', { name: `Preview ${filename}`, exact: true })],
    ['Download action', page.getByRole('button', { name: `Download ${filename}`, exact: true })],
    ['Remove action', page.getByRole('button', { name: `Remove ${filename}`, exact: true })],
  ] as const;
  const controlMeasurements = [];
  for (const [label, locator] of controls) {
    controlMeasurements.push(await measureControl(label, locator));
  }

  const shell = await page.evaluate((longFilename) => {
    const rect = (element: Element | null) => {
      if (!element) return null;
      const bounds = element.getBoundingClientRect();
      return {
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
        width: bounds.width,
        height: bounds.height,
      };
    };
    const main = document.querySelector('main');
    const sidebar = document.querySelector('aside');
    const header = document.querySelector('header');
    const rootFontSize = getComputedStyle(document.documentElement).fontSize;
    const filenameButton = Array.from(main?.querySelectorAll('button') ?? []).find(
      (button) => button.getAttribute('aria-label') === `Preview ${longFilename}`
    );
    const filenameColumn = filenameButton?.parentElement ?? null;
    const clippedDescendants: Array<{
      label: string;
      bounds: ReturnType<typeof rect>;
      ancestors: string[];
    }> = [];

    for (const control of Array.from(
      main?.querySelectorAll(
        'a, button, input, textarea, [contenteditable="true"], [role="button"]'
      ) ?? []
    )) {
      const style = getComputedStyle(control);
      const controlRect = control.getBoundingClientRect();
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        controlRect.width === 0 ||
        controlRect.height === 0
      )
        continue;
      const ancestors: string[] = [];
      for (let ancestor = control.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const overflowX = getComputedStyle(ancestor).overflowX;
        if (overflowX !== 'hidden' && overflowX !== 'clip') continue;
        const ancestorRect = ancestor.getBoundingClientRect();
        if (
          controlRect.left < ancestorRect.left - 0.5 ||
          controlRect.right > ancestorRect.right + 0.5
        ) {
          ancestors.push(
            `${ancestor.tagName.toLowerCase()}${ancestor.id ? `#${ancestor.id}` : ''}`
          );
        }
      }
      if (ancestors.length > 0) {
        clippedDescendants.push({
          label:
            control.getAttribute('aria-label') ??
            control.getAttribute('title') ??
            control.textContent?.trim().replace(/\s+/g, ' ').slice(0, 100) ??
            control.tagName.toLowerCase(),
          bounds: rect(control),
          ancestors,
        });
      }
    }

    return {
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        visualViewportWidth: window.visualViewport?.width ?? null,
        visualViewportHeight: window.visualViewport?.height ?? null,
        devicePixelRatio: window.devicePixelRatio,
      },
      colorScheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      rootFontSize,
      remPx: Number.parseFloat(rootFontSize),
      document: {
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        scrollTop: document.scrollingElement?.scrollTop ?? 0,
      },
      main: main
        ? {
            clientWidth: main.clientWidth,
            scrollWidth: main.scrollWidth,
            clientHeight: main.clientHeight,
            scrollHeight: main.scrollHeight,
            scrollTop: main.scrollTop,
            bounds: rect(main),
          }
        : null,
      sidebar: rect(sidebar),
      header: rect(header),
      filenameColumn: filenameColumn
        ? {
            clientWidth: filenameColumn.clientWidth,
            scrollWidth: filenameColumn.scrollWidth,
            bounds: rect(filenameColumn),
            accessibleName: filenameButton?.getAttribute('aria-label') ?? '',
          }
        : null,
      clippedDescendants,
    };
  }, filename);

  return { requestedViewportWidth: width, ...shell, controls: controlMeasurements };
}

async function attachSanitizedScreenshot(
  page: Page,
  testInfo: TestInfo,
  ownerEmail: string,
  name: string
) {
  await testInfo.attach(name, {
    body: await page.screenshot({ mask: [page.getByText(ownerEmail, { exact: true })] }),
    contentType: 'image/png',
  });
}

test.describe('Issue 100 responsive geometry', () => {
  test.describe('390x844 touch-emulated Notes editor', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test(
      'keeps the 390px Notes editor and attachment actions usable',
      { tag: ['@AC-100.2'] },
      async ({ api, owner, page }, testInfo) => {
        await page.emulateMedia({ colorScheme: 'light' });
        const note = await openNoteWithLongAttachment(api, page);
        await expect(page.locator('html')).toHaveClass(/\blight\b/);
        const initialViewport = await page.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
        }));

        await page
          .getByRole('textbox', { name: 'Note title', exact: true })
          .scrollIntoViewIfNeeded();
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          'issue-100-after-note-editor-390x844'
        );
        await page
          .getByRole('button', { name: `Preview ${note.filename}`, exact: true })
          .scrollIntoViewIfNeeded();
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          'issue-100-after-note-files-390x844'
        );

        const geometry = await measureResponsiveGeometry(page, 390, note.filename);
        const evidence = {
          noteId: note.noteId,
          filename: note.filename,
          pickerOpened: note.pickerOpened,
          pickerFocused: note.pickerFocused,
          retryControlsApplicable: false,
          initialViewport,
          sample: geometry,
        };
        await testInfo.attach('issue-100-after-mobile-geometry.json', {
          body: JSON.stringify(evidence, null, 2),
          contentType: 'application/json',
        });

        expect(initialViewport).toEqual({ width: 390, height: 844 });
        expect(note.pickerOpened, 'the visible Attach files picker should open').toBe(true);
        expect(note.pickerFocused, 'the picker action can receive focus after local scroll').toBe(
          true
        );
        expect(geometry.document.scrollWidth).toBeLessThanOrEqual(390);
        expect(geometry.main?.scrollWidth).toBeLessThanOrEqual(geometry.main?.clientWidth ?? 0);
        expect(geometry.filenameColumn?.bounds?.width ?? 0).toBeGreaterThan(0);
        expect(geometry.filenameColumn?.accessibleName).toBe(`Preview ${note.filename}`);
        expect(geometry.clippedDescendants).toEqual([]);

        const mainBounds = geometry.main?.bounds;
        expect(mainBounds).not.toBeNull();
        for (const control of geometry.controls) {
          expect(control.present, `${control.label} is present`).toBe(true);
          expect(control.visible, `${control.label} is visible`).toBe(true);
          expect(control.enabled, `${control.label} is enabled`).toBe(true);
          expect(control.focused, `${control.label} is keyboard focusable`).toBe(true);
          expect(control.withinViewport, `${control.label} fits within the viewport`).toBe(true);
          expect(control.withinMain, `${control.label} fits within main`).toBe(true);
          expect(control.clippingAncestors, `${control.label} is not clipped`).toEqual([]);
          expect(control.bounds?.left).toBeGreaterThanOrEqual(mainBounds?.left ?? 0);
          expect(control.bounds?.right).toBeLessThanOrEqual(mainBounds?.right ?? 0);
        }
        await expectUiInvariants(page, {
          step: 'after measuring the mobile Notes layout',
          allowBodyFocus: true,
        });

        const removeButton = page.getByRole('button', {
          name: `Remove ${note.filename}`,
          exact: true,
        });
        await removeButton.click();
        const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
        await expect(dialog).toBeVisible();
        await expectUiInvariants(page, { step: 'after opening the attachment removal guard' });
        const modalGeometry = await dialog.evaluate((element) => {
          const bounds = (target: Element) => {
            const rect = target.getBoundingClientRect();
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            };
          };
          return {
            viewport: { width: window.innerWidth, height: window.innerHeight },
            dialog: bounds(element),
            controls: Array.from(element.querySelectorAll('button')).map((button) => ({
              name: button.textContent?.trim() ?? '',
              bounds: bounds(button),
            })),
          };
        });
        expect(modalGeometry.dialog.left).toBeGreaterThanOrEqual(0);
        expect(modalGeometry.dialog.right).toBeLessThanOrEqual(modalGeometry.viewport.width);
        expect(modalGeometry.dialog.top).toBeGreaterThanOrEqual(0);
        expect(modalGeometry.dialog.bottom).toBeLessThanOrEqual(modalGeometry.viewport.height);
        expect(modalGeometry.controls).toHaveLength(2);
        for (const control of modalGeometry.controls) {
          expect(
            control.bounds.left,
            `${control.name} stays inside the dialog`
          ).toBeGreaterThanOrEqual(modalGeometry.dialog.left);
          expect(
            control.bounds.right,
            `${control.name} stays inside the dialog`
          ).toBeLessThanOrEqual(modalGeometry.dialog.right);
          expect(
            control.bounds.top,
            `${control.name} stays inside the dialog`
          ).toBeGreaterThanOrEqual(modalGeometry.dialog.top);
          expect(
            control.bounds.bottom,
            `${control.name} stays inside the dialog`
          ).toBeLessThanOrEqual(modalGeometry.dialog.bottom);
        }
        await testInfo.attach('issue-100-mobile-removal-dialog-geometry.json', {
          body: JSON.stringify(modalGeometry, null, 2),
          contentType: 'application/json',
        });
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          'issue-100-mobile-removal-dialog-390x844'
        );
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).not.toBeVisible();
        await expect(removeButton).toBeEnabled();
        await expectUiInvariants(page, { step: 'after cancelling attachment removal' });
      }
    );

    test(
      'keeps Note header actions sticky and the rich-text link popover usable at 390px',
      { tag: ['@AC-100.2'] },
      async ({ api, owner, page }, testInfo) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const title = uniqueTitle('Issue 100 mobile sticky editor controls');
        const longBody = 'Mobile toolbar and editor content. '.repeat(70);
        const created = await api.createNote({
          title,
          content: textDocument(longBody),
        });
        await page.goto(`/notes/${created.id}`);

        const main = page.locator('main');
        const editor = page.locator('[contenteditable="true"]').first();
        const back = page.getByRole('button', { name: 'Back to Notes', exact: true });
        const saved = page.getByText('Saved', { exact: true });
        await expect(page.getByRole('textbox', { name: 'Note title', exact: true })).toHaveValue(
          title
        );
        await expect(editor).toContainText(longBody.slice(0, 60));
        await expect(saved).toBeVisible();
        await expect(
          page.getByRole('button', { name: `More actions for ${title}`, exact: true })
        ).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after opening the mobile attachment Note',
          allowBodyFocus: true,
        });

        const scrolled = await main.evaluate((element) => {
          const before = element.scrollTop;
          element.scrollTop = element.scrollHeight;
          return {
            before,
            after: element.scrollTop,
            clientHeight: element.clientHeight,
            scrollHeight: element.scrollHeight,
            documentScrollTop: document.scrollingElement?.scrollTop ?? 0,
          };
        });
        expect(scrolled.scrollHeight).toBeGreaterThan(scrolled.clientHeight);
        expect(scrolled.after).toBeGreaterThan(scrolled.before);
        await expect(back).toBeVisible();
        await expect(saved).toBeVisible();

        const stickyGeometry = await page.evaluate(() => {
          const mainElement = document.querySelector('main');
          const backButton = Array.from(mainElement?.querySelectorAll('button') ?? []).find(
            (button) => button.textContent?.trim() === 'Back to Notes'
          );
          const status = mainElement?.querySelector('[aria-live="polite"]') ?? null;
          if (!mainElement || !backButton || !status) return null;
          const rect = (element: Element) => {
            const bounds = element.getBoundingClientRect();
            return {
              left: bounds.left,
              right: bounds.right,
              top: bounds.top,
              bottom: bounds.bottom,
            };
          };
          return {
            main: rect(mainElement),
            back: rect(backButton),
            status: rect(status),
          };
        });
        expect(stickyGeometry).not.toBeNull();
        expect(stickyGeometry?.back.top).toBeGreaterThanOrEqual(
          (stickyGeometry?.main.top ?? 0) - 0.5
        );
        expect(stickyGeometry?.back.bottom).toBeLessThanOrEqual(
          (stickyGeometry?.main.top ?? 0) + 80
        );
        expect(stickyGeometry?.status.top).toBeGreaterThanOrEqual(
          (stickyGeometry?.main.top ?? 0) - 0.5
        );
        expect(stickyGeometry?.status.bottom).toBeLessThanOrEqual(
          (stickyGeometry?.main.top ?? 0) + 80
        );
        expect(stickyGeometry?.back.right).toBeLessThanOrEqual(stickyGeometry?.status.left ?? 0);

        await editor.scrollIntoViewIfNeeded();
        await editor.click();
        await pressAndExpectFocus(
          page,
          'Control+A',
          page.locator('[contenteditable="true"][aria-label="Note content editor"]')
        );
        await expectUiInvariants(page, { step: 'after selecting mobile Note content' });
        const bold = page.getByRole('button', { name: 'Bold', exact: true });
        await bold.click();
        await expect(bold).toBeEnabled();
        await expect(bold).toHaveAttribute('aria-pressed', 'true');
        await expectUiInvariants(page, { step: 'after applying Bold to the mobile Note content' });
        const formattingState = await editor.evaluate((element) => {
          const selection = document.getSelection();
          const strongText = Array.from(element.querySelectorAll('strong'))
            .map((node) => node.textContent ?? '')
            .join('');
          const boldButton = element.ownerDocument.querySelector<HTMLButtonElement>(
            'button[aria-label="Bold"]'
          );
          return {
            boldAriaPressed: boldButton?.getAttribute('aria-pressed') ?? null,
            activeElementInsideEditor: element.contains(document.activeElement),
            selectionTextLength: selection?.toString().length ?? 0,
            selectionStartsWith: selection?.toString().slice(0, 60) ?? '',
            selectionAnchorInsideEditor:
              selection?.anchorNode !== null &&
              selection?.anchorNode !== undefined &&
              element.contains(selection.anchorNode),
            selectionFocusInsideEditor:
              selection?.focusNode !== null &&
              selection?.focusNode !== undefined &&
              element.contains(selection.focusNode),
            strongTextStartsWith: strongText.slice(0, 60),
          };
        });
        await testInfo.attach('issue-100-mobile-toolbar-state-after-bold.json', {
          body: JSON.stringify(formattingState, null, 2),
          contentType: 'application/json',
        });
        expect(formattingState.strongTextStartsWith).toBe(longBody.slice(0, 60));
        await expect(editor.locator('strong')).toContainText(longBody.slice(0, 60));
        await page.getByRole('button', { name: 'Link', exact: true }).click();

        const linkDialog = page.getByRole('dialog', { name: 'Edit link' });
        const linkInput = linkDialog.getByRole('textbox', { name: 'Link URL' });
        await expect(linkDialog).toBeVisible();
        await expect(linkDialog).not.toHaveAttribute('aria-modal', 'true');
        await expect(linkInput).toBeFocused();
        await expectUiInvariants(page, { step: 'after opening the mobile link popover' });
        const routeBeforeDrawer = page.url();
        const contentBeforeDrawer = await editor.evaluate((element) => ({
          text: element.textContent ?? '',
          strongText: Array.from(element.querySelectorAll('strong'))
            .map((node) => node.textContent ?? '')
            .join(''),
        }));
        const navigationTrigger = page.getByRole('button', {
          name: 'Open navigation',
          exact: true,
        });
        await navigationTrigger.click();
        const navigationDrawer = page.getByRole('dialog', { name: 'Navigation', exact: true });
        await expect(navigationDrawer).toBeVisible();
        await expect
          .poll(() =>
            navigationDrawer.evaluate((element) => element.contains(document.activeElement))
          )
          .toBe(true);
        await expectUiInvariants(page, {
          step: 'after opening the navigation drawer over the link popover',
        });
        await navigationDrawer
          .getByRole('button', { name: 'Close navigation', exact: true })
          .click();
        await expect(navigationDrawer).toHaveCount(0);
        await expect(linkDialog).toBeVisible();
        await expect(navigationTrigger).toBeFocused();
        await expect(linkInput).not.toBeFocused();
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        expect(page.url()).toBe(routeBeforeDrawer);
        expect(
          await editor.evaluate((element) => ({
            text: element.textContent ?? '',
            strongText: Array.from(element.querySelectorAll('strong'))
              .map((node) => node.textContent ?? '')
              .join(''),
          }))
        ).toEqual(contentBeforeDrawer);
        await expectUiInvariants(page, {
          step: 'after closing the navigation drawer over the link popover',
        });

        await navigationTrigger.click();
        await expect(navigationDrawer).toBeVisible();
        await expect
          .poll(() =>
            navigationDrawer.evaluate((element) => element.contains(document.activeElement))
          )
          .toBe(true);
        await expectUiInvariants(page, {
          step: 'after reopening the navigation drawer over the link popover',
        });
        await pressAndExpectFocus(page, 'Escape', navigationTrigger);
        await expect(navigationDrawer).toHaveCount(0);
        await expect(linkDialog).toBeVisible();
        await expect(navigationTrigger).toBeFocused();
        await expect(linkInput).not.toBeFocused();
        await expect(page.getByRole('alertdialog')).toHaveCount(0);
        expect(page.url()).toBe(routeBeforeDrawer);
        expect(
          await editor.evaluate((element) => ({
            text: element.textContent ?? '',
            strongText: Array.from(element.querySelectorAll('strong'))
              .map((node) => node.textContent ?? '')
              .join(''),
          }))
        ).toEqual(contentBeforeDrawer);
        await expectUiInvariants(page, {
          step: 'after dismissing the navigation drawer over the link popover',
        });
        const popoverGeometry = await linkDialog.evaluate((element) => {
          const bounds = (target: Element) => {
            const rect = target.getBoundingClientRect();
            return {
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
            };
          };
          const mainElement = element.closest('main');
          const clippingAncestors: string[] = [];
          for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            const ancestorBounds = ancestor.getBoundingClientRect();
            const dialogBounds = element.getBoundingClientRect();
            const clipsX = ['auto', 'clip', 'hidden', 'scroll'].includes(style.overflowX);
            const clipsY = ['auto', 'clip', 'hidden', 'scroll'].includes(style.overflowY);
            if (
              (clipsX &&
                (dialogBounds.left < ancestorBounds.left - 0.5 ||
                  dialogBounds.right > ancestorBounds.right + 0.5)) ||
              (clipsY &&
                (dialogBounds.top < ancestorBounds.top - 0.5 ||
                  dialogBounds.bottom > ancestorBounds.bottom + 0.5))
            ) {
              clippingAncestors.push(ancestor.tagName.toLowerCase());
            }
          }
          return {
            viewport: { width: window.innerWidth, height: window.innerHeight },
            dialog: bounds(element),
            main: mainElement ? bounds(mainElement) : null,
            clippingAncestors,
          };
        });
        expect(popoverGeometry.dialog.left).toBeGreaterThanOrEqual(0);
        expect(popoverGeometry.dialog.right).toBeLessThanOrEqual(popoverGeometry.viewport.width);
        expect(popoverGeometry.dialog.top).toBeGreaterThanOrEqual(0);
        expect(popoverGeometry.dialog.bottom).toBeLessThanOrEqual(popoverGeometry.viewport.height);
        expect(popoverGeometry.main).not.toBeNull();
        expect(popoverGeometry.dialog.left).toBeGreaterThanOrEqual(popoverGeometry.main?.left ?? 0);
        expect(popoverGeometry.dialog.right).toBeLessThanOrEqual(popoverGeometry.main?.right ?? 0);
        expect(popoverGeometry.dialog.top).toBeGreaterThanOrEqual(popoverGeometry.main?.top ?? 0);
        expect(popoverGeometry.dialog.bottom).toBeLessThanOrEqual(
          popoverGeometry.main?.bottom ?? 0
        );
        expect(popoverGeometry.clippingAncestors).toEqual([]);
        await testInfo.attach('issue-100-mobile-link-popover-geometry.json', {
          body: JSON.stringify({ scrolled, stickyGeometry, popoverGeometry }, null, 2),
          contentType: 'application/json',
        });
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          'issue-100-mobile-link-popover-390x844'
        );

        await linkInput.fill('https://example.test/mobile');
        await linkDialog.getByRole('button', { name: 'Apply link', exact: true }).click();
        await expect(linkDialog).not.toBeVisible();
        await expect(editor.locator('a[href="https://example.test/mobile"]')).toBeVisible();
        await expectUiInvariants(page, { step: 'after applying the mobile Note link' });
      }
    );

    test(
      'keeps every Note formatting command reachable by Tab at 390px',
      { tag: ['@AC-100.2'] },
      async ({ api, page }) => {
        await page.emulateMedia({ colorScheme: 'light' });
        const title = uniqueTitle('Issue 100 mobile toolbar reachability');
        const created = await api.createNote({
          title,
          content: textDocument('Formatting command reachability at a touch viewport.'),
        });
        await page.goto(`/notes/${created.id}`);

        const toolbar = page.getByRole('toolbar', { name: 'Note content formatting', exact: true });
        const editor = page.locator('[contenteditable="true"]').first();
        const insertTable = toolbar.getByRole('button', { name: 'Insert table', exact: true });
        await expect(toolbar).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after opening the toolbar reachability Note',
          allowBodyFocus: true,
        });
        await insertTable.scrollIntoViewIfNeeded();
        await insertTable.click();
        await expect(editor.locator('table')).toBeVisible();
        await expectUiInvariants(page, { step: 'after inserting a Note table' });
        await editor.locator('table td, table th').first().click();
        await expectUiInvariants(page, { step: 'after focusing a cell in the Note table' });

        const commandNames = [
          'Bold',
          'Italic',
          'Heading 1',
          'Heading 2',
          'Heading 3',
          'Bullet list',
          'Numbered list',
          'Link',
          'Insert image',
          'Code block',
          'Blockquote',
          'Horizontal rule',
          'Insert table',
          'Add table row',
          'Add table column',
          'Delete table row',
          'Delete table column',
          'Delete table',
          'Attach file',
        ];
        const buttons = toolbar.getByRole('button');
        await expect(buttons).toHaveCount(commandNames.length);

        for (const name of commandNames) {
          const button = toolbar.getByRole('button', { name, exact: true });
          await button.scrollIntoViewIfNeeded();
          await expect(button, `${name} is visible and enabled`).toBeVisible();
          await expect(button, `${name} is enabled in the active table`).toBeEnabled();
          const geometry = await button.evaluate((element) => {
            const targetBounds = element.getBoundingClientRect();
            const toolbarBounds = element.closest('[role="toolbar"]')?.getBoundingClientRect();
            return {
              name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
              button: {
                left: targetBounds.left,
                right: targetBounds.right,
                top: targetBounds.top,
                bottom: targetBounds.bottom,
                width: targetBounds.width,
                height: targetBounds.height,
              },
              toolbar: toolbarBounds
                ? {
                    left: toolbarBounds.left,
                    right: toolbarBounds.right,
                    top: toolbarBounds.top,
                    bottom: toolbarBounds.bottom,
                  }
                : null,
              viewport: { width: window.innerWidth, height: window.innerHeight },
            };
          });
          expect(geometry.name, `${name} has an accessible name`).toBe(name);
          expect(geometry.button.width, `${name} has a non-zero width`).toBeGreaterThan(0);
          expect(geometry.button.height, `${name} has a non-zero height`).toBeGreaterThan(0);
          expect(geometry.button.left, `${name} stays in the viewport`).toBeGreaterThanOrEqual(0);
          expect(geometry.button.right, `${name} stays in the viewport`).toBeLessThanOrEqual(
            geometry.viewport.width
          );
          expect(geometry.button.top, `${name} stays in the viewport`).toBeGreaterThanOrEqual(0);
          expect(geometry.button.bottom, `${name} stays in the viewport`).toBeLessThanOrEqual(
            geometry.viewport.height
          );
          expect(geometry.toolbar, `${name} stays inside the toolbar`).not.toBeNull();
          expect(geometry.button.left, `${name} stays inside the toolbar`).toBeGreaterThanOrEqual(
            geometry.toolbar?.left ?? 0
          );
          expect(geometry.button.right, `${name} stays inside the toolbar`).toBeLessThanOrEqual(
            geometry.toolbar?.right ?? 0
          );
          expect(geometry.button.top, `${name} stays inside the toolbar`).toBeGreaterThanOrEqual(
            geometry.toolbar?.top ?? 0
          );
          expect(geometry.button.bottom, `${name} stays inside the toolbar`).toBeLessThanOrEqual(
            geometry.toolbar?.bottom ?? 0
          );
        }

        await editor.focus();
        // g4-exempt: reachability scan
        await page.keyboard.press('Shift+Tab');
        for (const name of [...commandNames].reverse()) {
          const button = toolbar.getByRole('button', { name, exact: true });
          await expect(button, `${name} is reachable by the toolbar Tab sequence`).toBeFocused();
          await expectUiInvariants(page, { step: `after reaching ${name} in the toolbar scan` });
          // g4-exempt: reachability scan
          await page.keyboard.press('Shift+Tab');
        }
      }
    );

    test(
      'keeps long Note card and list content within the 390px workspace',
      { tag: ['@AC-100.2'] },
      async ({ api, owner, page }, testInfo) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const title = `${uniqueTitle('Issue 100 mobile note')} ${'itinerary-detail-'.repeat(8)}`;
        const created = await api.createNote({
          title,
          content: textDocument('Long mobile note preview content. '.repeat(40)),
        });
        await page.goto('/notes');
        await expect(
          page.getByRole('heading', { name: 'Notes', exact: true, level: 1 })
        ).toBeVisible();
        await expectUiInvariants(page, {
          step: 'after opening the long-content Notes list',
          allowBodyFocus: true,
        });

        const samples = [];
        for (const view of ['Cards', 'List'] as const) {
          await page.getByRole('button', { name: view, exact: true }).click();
          const collectionName = view === 'Cards' ? 'Notes cards' : 'Notes list';
          const collection = page.getByRole('list', { name: collectionName });
          const noteLink = collection.getByRole('link', { name: new RegExp(title) });
          await expect(noteLink).toBeVisible();
          await expect(noteLink).toHaveAttribute('href', `/notes/${created.id}`);
          await expectUiInvariants(page, { step: `after selecting the ${view} Notes view` });
          const geometry = await noteLink.evaluate((element) => {
            const rect = (target: Element) => {
              const bounds = target.getBoundingClientRect();
              return {
                left: bounds.left,
                right: bounds.right,
                top: bounds.top,
                bottom: bounds.bottom,
              };
            };
            const mainElement = element.closest('main');
            const row = element.closest('[data-note-row]');
            return {
              viewportWidth: window.innerWidth,
              documentScrollWidth: document.documentElement.scrollWidth,
              mainClientWidth: mainElement?.clientWidth ?? 0,
              mainScrollWidth: mainElement?.scrollWidth ?? 0,
              main: mainElement ? rect(mainElement) : null,
              row: row ? rect(row) : null,
              link: rect(element),
              accessibleName:
                element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
            };
          });
          expect(geometry.viewportWidth).toBe(390);
          expect(geometry.documentScrollWidth).toBeLessThanOrEqual(390);
          expect(geometry.mainScrollWidth).toBeLessThanOrEqual(geometry.mainClientWidth);
          expect(geometry.main).not.toBeNull();
          expect(geometry.row).not.toBeNull();
          expect(geometry.row?.left).toBeGreaterThanOrEqual(geometry.main?.left ?? 0);
          expect(geometry.row?.right).toBeLessThanOrEqual(geometry.main?.right ?? 0);
          expect(geometry.link.left).toBeGreaterThanOrEqual(geometry.main?.left ?? 0);
          expect(geometry.link.right).toBeLessThanOrEqual(geometry.main?.right ?? 0);
          expect(geometry.accessibleName).toContain(title);
          samples.push({ view, ...geometry });
        }

        await testInfo.attach('issue-100-mobile-notes-card-list-geometry.json', {
          body: JSON.stringify({ title, samples }, null, 2),
          contentType: 'application/json',
        });
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          'issue-100-mobile-notes-list-390x844'
        );
      }
    );
  });

  test(
    'records desktop and tablet Notes geometry at 768, 1024, and 1440px',
    { tag: ['@AC-100.1'] },
    async ({ api, owner, page }, testInfo) => {
      await page.emulateMedia({ colorScheme: 'light' });
      const note = await openNoteWithLongAttachment(api, page);
      await expect(page.locator('html')).toHaveClass(/\blight\b/);
      const samples = [];
      for (const width of [768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page
          .getByRole('textbox', { name: 'Note title', exact: true })
          .scrollIntoViewIfNeeded();
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          `issue-100-after-note-editor-${width}x900`
        );
        await page
          .getByRole('button', { name: `Preview ${note.filename}`, exact: true })
          .scrollIntoViewIfNeeded();
        await attachSanitizedScreenshot(
          page,
          testInfo,
          owner.email,
          `issue-100-after-note-files-${width}x900`
        );
        samples.push(await measureResponsiveGeometry(page, width, note.filename, 900));
        await expectUiInvariants(page, {
          step: `after measuring the ${width}px Notes layout`,
          allowBodyFocus: true,
        });
      }
      for (const sample of samples) {
        expect(
          sample.document.scrollWidth,
          `${sample.requestedViewportWidth}px document fits the viewport`
        ).toBeLessThanOrEqual(sample.viewport.width);
        expect(
          sample.main?.scrollWidth,
          `${sample.requestedViewportWidth}px main content fits its scroll host`
        ).toBeLessThanOrEqual(sample.main?.clientWidth ?? 0);
        expect(
          sample.filenameColumn?.clientWidth ?? 0,
          `${sample.requestedViewportWidth}px filename column has usable width`
        ).toBeGreaterThan(0);
        expect(
          sample.clippedDescendants,
          `${sample.requestedViewportWidth}px has no clipped visible controls`
        ).toEqual([]);

        for (const control of sample.controls) {
          expect(
            control.present,
            `${sample.requestedViewportWidth}px ${control.label} is present`
          ).toBe(true);
          expect(
            control.visible,
            `${sample.requestedViewportWidth}px ${control.label} is visible`
          ).toBe(true);
          expect(
            control.enabled,
            `${sample.requestedViewportWidth}px ${control.label} is enabled`
          ).toBe(true);
          expect(
            control.focused,
            `${sample.requestedViewportWidth}px ${control.label} is focusable`
          ).toBe(true);
          expect(
            control.withinViewport,
            `${sample.requestedViewportWidth}px ${control.label} fits the viewport`
          ).toBe(true);
          expect(
            control.withinMain,
            `${sample.requestedViewportWidth}px ${control.label} fits main`
          ).toBe(true);
          expect(
            control.clippingAncestors,
            `${sample.requestedViewportWidth}px ${control.label} is not clipped`
          ).toEqual([]);
        }
      }
      await testInfo.attach('issue-100-after-desktop-tablet-geometry.json', {
        body: JSON.stringify(
          {
            filename: note.filename,
            pickerOpened: note.pickerOpened,
            samples,
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
    }
  );
});

test(
  'attaches two selected files and reloads them in attachedAt order',
  { tag: ['@AC-78.1'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Two attached files');
    const created = await api.createNote({ title });
    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expectUiInvariants(page, {
      step: 'after opening the Note for two attachments',
      allowBodyFocus: true,
    });

    await page
      .getByLabel('Choose note files')
      .setInputFiles([fileInput(TEXT_FILE), fileInput(CSV_FILE)]);
    await expect(page.getByRole('heading', { name: 'Files 2' })).toBeVisible();
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(2);
    await expectUiInvariants(page, {
      step: 'after attaching two files to the Note',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Files 2' })).toBeVisible();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(2);
    await expectUiInvariants(page, {
      step: 'after reloading the two attached files',
      allowBodyFocus: true,
    });

    const attachments = await api.listAttachments(created.id);
    expect(attachments.items.map((item) => item.originalFilename).sort()).toEqual(
      [TEXT_FILE.name, CSV_FILE.name].sort()
    );
    const ordered = [...attachments.items].sort((left, right) => {
      const leftTime = instantNanoseconds(left.attachedAt);
      const rightTime = instantNanoseconds(right.attachedAt);
      if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1;
      return left.fileId.localeCompare(right.fileId);
    });
    expect(attachments.items.map((item) => item.fileId)).toEqual(
      ordered.map((item) => item.fileId)
    );
    await expect(attachedFiles.getByRole('listitem')).toHaveText(
      attachments.items.map((item) => new RegExp(`^\\s*${escapeRegExp(item.originalFilename)}`))
    );
    expect((await requireNote(api, created.id)).attachmentCount).toBe(2);
  }
);

// Known defect #144 (GitHub issue #144): attachment-row removal can leave focus on body.
test.fail('moves focus off body after removing an attachment row', async ({ api, page }) => {
  const title = uniqueTitle('Attachment row focus');
  const created = await api.createNote({ title });
  await api.uploadAttachment(created.id, TEXT_FILE, created.version);

  await page.goto(`/notes/${created.id}`);
  const attachedFiles = page.getByRole('list', { name: 'Attached files' });
  await expect(attachedFiles.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: `Remove ${TEXT_FILE.name}`, exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
  await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.activeElement === document.body || document.activeElement === null
    )
  ).toBe(false);
});

// Known defect #144 (GitHub issue #144): disabling Download can leave focus on body.
test.fail(
  'moves focus off body after downloading an attachment from its row',
  async ({ api, page }) => {
    const created = await api.createNote({ title: uniqueTitle('Attachment download focus') });
    await api.uploadAttachment(created.id, TEXT_FILE, created.version);

    await page.goto(`/notes/${created.id}`);
    const downloadButton = page.getByRole('button', {
      name: `Download ${TEXT_FILE.name}`,
      exact: true,
    });
    await expect(downloadButton).toBeVisible();
    const downloadPromise = page.waitForEvent('download');
    await downloadButton.click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('The attachment download did not produce a file');
    expect(await readFile(downloadPath)).toEqual(TEXT_FILE.buffer);
    expect(
      await page.evaluate(
        () => document.activeElement === document.body || document.activeElement === null
      )
    ).toBe(false);
  }
);

test(
  'cancels attachment removal without a DELETE, then confirms one persisted removal',
  { tag: ['@AC-78.4'] },
  async ({ api, page }) => {
    const created = await api.createNote({ title: uniqueTitle('Confirmed attachment removal') });
    const attached = await api.uploadAttachment(created.id, TEXT_FILE, created.version);
    const deleteRequests: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'DELETE') {
        deleteRequests.push(new URL(request.url()).pathname);
      }
    });

    await page.goto(`/notes/${created.id}`);
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    const remove = page.getByRole('button', { name: `Remove ${TEXT_FILE.name}`, exact: true });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(1);
    await expectUiInvariants(page, {
      step: 'after opening the Note with one attached file',
      allowBodyFocus: true,
    });
    await remove.click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(dialog).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the attachment removal guard' });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await expect(remove).toBeVisible();
    await expectUiInvariants(page, { step: 'after cancelling attachment removal' });
    expect(deleteRequests).toEqual([]);
    expect((await api.listAttachments(created.id)).items.map((file) => file.fileId)).toEqual([
      attached.fileId,
    ]);

    await remove.click();
    await expect(dialog).toBeVisible();
    await expectUiInvariants(page, { step: 'after reopening the attachment removal guard' });
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
    // known defect #144: removing an attachment row can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after confirming attachment removal',
      allowBodyFocus: true,
    });
    expect(deleteRequests).toEqual([`/api/v1/notes/${created.id}/files/${attached.fileId}`]);

    const removed = await requireNote(api, created.id);
    expect(removed.version).toBe(attached.note.version + 1);
    expect(removed.attachmentCount).toBe(0);
    expect((await api.listAttachments(created.id)).items).toEqual([]);
    expect((await api.downloadAttachmentRaw(created.id, attached.fileId)).status()).toBe(404);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading the Note without attachments',
      allowBodyFocus: true,
    });
    const afterReload = await requireNote(api, created.id);
    expect(afterReload.version).toBe(removed.version);
    expect(afterReload.attachmentCount).toBe(0);
  }
);

test(
  'saves a pending Note title before confirming attachment removal',
  { tag: ['@AC-78.4'] },
  async ({ api, page }) => {
    const originalTitle = uniqueTitle('Save before attachment removal');
    const updatedTitle = `${originalTitle} edited`;
    const created = await api.createNote({ title: originalTitle });
    const attached = await api.uploadAttachment(created.id, TEXT_FILE, created.version);
    const notePath = `/api/v1/notes/${created.id}`;
    const attachmentPath = `${notePath}/files/${attached.fileId}`;
    const mutationOrder: string[] = [];
    let deleteExpectedVersion: string | undefined;

    await page.goto(`/notes/${created.id}`);
    const titleInput = page.getByRole('textbox', { name: 'Note title' });
    await expect(titleInput).toHaveValue(originalTitle);
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    const remove = page.getByRole('button', { name: `Remove ${TEXT_FILE.name}`, exact: true });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(1);
    await expectUiInvariants(page, {
      step: 'after opening the Note before removal and title edit',
      allowBodyFocus: true,
    });

    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() === 'PATCH' && pathname === notePath) {
        mutationOrder.push('PATCH request');
      }
      if (request.method() === 'DELETE' && pathname === attachmentPath) {
        mutationOrder.push('DELETE request');
        deleteExpectedVersion = request.headers()['x-expected-version'];
      }
    });
    page.on('response', (response) => {
      if (
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === notePath
      ) {
        mutationOrder.push('PATCH response');
      }
    });
    const patchResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && new URL(response.url()).pathname === notePath
    );

    await titleInput.fill(updatedTitle);
    await remove.click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(dialog).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after requesting removal while a title edit is pending',
    });
    const deleteResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'DELETE' &&
        new URL(response.url()).pathname === attachmentPath
    );
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();

    const patchResponse = await patchResponsePromise;
    expect(patchResponse.status()).toBe(200);
    const patchedNote = (await patchResponse.json()) as NoteDetail;
    expect(patchedNote.title).toBe(updatedTitle);
    expect(patchedNote.version).toBe(attached.note.version + 1);
    const patchResponseIndex = mutationOrder.indexOf('PATCH response');
    const deleteRequestIndex = mutationOrder.indexOf('DELETE request');
    expect(patchResponseIndex).toBeGreaterThanOrEqual(0);
    expect(deleteRequestIndex).toBeGreaterThan(patchResponseIndex);
    expect(deleteExpectedVersion).toBe(String(patchedNote.version));

    const deleteResponse = await deleteResponsePromise;
    expect(deleteResponse.status()).toBe(200);
    const removedNote = (await deleteResponse.json()) as NoteDetail;
    expect(removedNote.title).toBe(updatedTitle);
    expect(removedNote.attachmentCount).toBe(0);
    expect(removedNote.version).toBe(attached.note.version + 2);

    await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
    // known defect #144: removing an attachment row can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after saving the title and removing its attachment',
      allowBodyFocus: true,
    });
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    await expect(titleInput).toHaveValue(updatedTitle);
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading the saved Note without attachments',
      allowBodyFocus: true,
    });

    const persisted = await requireNote(api, created.id);
    expect(persisted.title).toBe(updatedTitle);
    expect(persisted.attachmentCount).toBe(0);
    expect(persisted.version).toBe(attached.note.version + 2);
    expect((await api.listAttachments(created.id)).items).toEqual([]);
  }
);

test(
  'shows attachment indicators in Cards and List and downloads the app-hosted original',
  { tag: ['@AC-78.5'] },
  async ({ api, baseURL, page }) => {
    if (!baseURL) throw new Error('The real e2e baseURL is required to check download origins');
    const appOrigin = new URL(baseURL).origin;
    const externalRequests: string[] = [];
    const downloadRequests: Array<{ origin: string; pathname: string }> = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== appOrigin) externalRequests.push(url.href);
      if (url.pathname.endsWith('/download')) {
        downloadRequests.push({ origin: url.origin, pathname: url.pathname });
      }
    });

    const title = uniqueTitle('Attachment indicators');
    const created = await api.createNote({ title });
    await page.goto(`/notes/${created.id}`);
    await page.getByLabel('Choose note files').setInputFiles(fileInput(TEXT_FILE));
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
    ).toHaveCount(1);
    await expectUiInvariants(page, {
      step: 'after attaching the indicator file to its Note',
      allowBodyFocus: true,
    });

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to Notes from the attachment detail',
      allowBodyFocus: true,
    });
    await page.reload();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expectUiInvariants(page, {
      step: 'after reloading the attachment Notes list',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const cards = page.getByRole('list', { name: 'Notes cards' });
    const cardLink = cards.getByRole('link', { name: title });
    await expect(cardLink.locator('[aria-label="1 attached files"]')).toBeVisible();
    await expectUiInvariants(page, { step: 'after selecting Cards for attachment indicators' });

    await page.getByRole('button', { name: 'List', exact: true }).click();
    const notesList = page.getByRole('list', { name: 'Notes list' });
    const listLink = notesList.getByRole('link', { name: title });
    await expect(listLink.locator('[aria-label="1 attached files"]')).toBeVisible();
    await expectUiInvariants(page, { step: 'after selecting List for attachment indicators' });
    expect((await requireNote(api, created.id)).attachmentCount).toBe(1);
    const attachedAfterIndicators = await api.listAttachments(created.id);
    expect(attachedAfterIndicators.items).toHaveLength(1);
    const attachedFileId = attachedAfterIndicators.items[0]?.fileId;
    if (!attachedFileId) throw new Error('The uploaded attachment did not have a file ID');

    await listLink.click();
    await expect(page).toHaveURL(new RegExp(`/notes/${created.id}$`));
    // known defect #144: the activated Note link unmounts after route change.
    await expectUiInvariants(page, {
      step: 'after reopening the Note from the attachment list',
      allowBodyFocus: true,
    });
    const downloadEvent = page.waitForEvent('download');
    await page.getByRole('button', { name: `Download ${TEXT_FILE.name}`, exact: true }).click();
    const download = await downloadEvent;
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('The attachment download did not produce a file');
    expect(await readFile(downloadPath)).toEqual(TEXT_FILE.buffer);
    // known defect #144: disabling Download can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after downloading the attached original',
      allowBodyFocus: true,
    });
    expect(downloadRequests).toEqual([
      {
        origin: appOrigin,
        pathname: `/api/v1/notes/${created.id}/files/${attachedFileId}/download`,
      },
    ]);

    await page.getByRole('button', { name: `Remove ${TEXT_FILE.name}`, exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(dialog).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the attachment removal guard' });
    await dialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    // known defect #144: removing an attachment row can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after removing the attachment from its Note',
      allowBodyFocus: true,
    });
    expect((await requireNote(api, created.id)).attachmentCount).toBe(0);

    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to Notes after attachment removal',
      allowBodyFocus: true,
    });
    await page.reload();
    const afterRemovalList = page.getByRole('list', { name: 'Notes list' });
    const afterRemovalLink = afterRemovalList.getByRole('link', { name: title });
    await expect(afterRemovalLink).toBeVisible();
    await expect(afterRemovalLink.locator('[aria-label="1 attached files"]')).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading the Notes list without the attachment indicator',
      allowBodyFocus: true,
    });
    await page.getByRole('button', { name: 'Cards', exact: true }).click();
    const afterRemovalCards = page.getByRole('list', { name: 'Notes cards' });
    await expect(
      afterRemovalCards
        .getByRole('link', { name: title })
        .locator('[aria-label="1 attached files"]')
    ).toHaveCount(0);
    await expectUiInvariants(page, { step: 'after checking the removed attachment in Cards view' });
    expect((await api.listAttachments(created.id)).items).toEqual([]);
    expect(externalRequests).toEqual([]);
  }
);

test(
  'keeps seeded Note content and tags when one selected file fails server validation',
  { tag: ['@AC-78.3'] },
  async ({ api, page }) => {
    const title = uniqueTitle('Partial attachment failure');
    const body = 'This text remains after one selected file is rejected.';
    const tagName = `Notes-${randomUUID().slice(0, 8)}`;
    const created = await api.createNote({
      title,
      content: textDocument(body),
      tags: [{ name: tagName }],
    });
    const spoofedFile = {
      name: 'spoofed-image.png',
      mimeType: 'image/png',
      buffer: Buffer.from('these are not PNG bytes', 'utf8'),
    };
    const transferStatuses: number[] = [];
    page.on('response', (response) => {
      const request = response.request();
      if (
        request.method() === 'PUT' &&
        new URL(response.url()).pathname.endsWith('/content') &&
        new URL(response.url()).pathname.includes('/files/')
      ) {
        transferStatuses.push(response.status());
      }
    });

    await page.goto(`/notes/${created.id}`);
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after opening the Note for partial attachment failure',
      allowBodyFocus: true,
    });
    await page.getByLabel('Choose note files').setInputFiles([fileInput(TEXT_FILE), spoofedFile]);

    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    await expect(attachedFiles.getByText(TEXT_FILE.name, { exact: true })).toBeVisible();
    const uploads = page.getByRole('list', { name: 'Uploads in progress' });
    const failedImage = uploads.getByRole('listitem').filter({ hasText: spoofedFile.name });
    await expect(failedImage).toBeVisible();
    await expect(failedImage.getByRole('alert')).toBeVisible();
    await expect
      .poll(() => [...transferStatuses].sort((left, right) => left - right))
      .toEqual([200, 400]);
    await expectUiInvariants(page, {
      step: 'after one selected attachment fails validation',
      allowBodyFocus: true,
    });

    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveValue(title);
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Uploads in progress' })).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading the partially uploaded Note',
      allowBodyFocus: true,
    });

    const persisted = await requireNote(api, created.id);
    expect(persisted.title).toBe(title);
    expect(persisted.content).toEqual(textDocument(body));
    expect(persisted.tags.map((tag) => tag.name)).toEqual([tagName]);
    expect(persisted.attachmentCount).toBe(1);
    const attachments = await api.listAttachments(created.id);
    expect(attachments.items.map((file) => file.originalFilename)).toEqual([TEXT_FILE.name]);
  }
);

test(
  'creates a file-first Note before the first attachment prepare request',
  { tag: ['@AC-78.3'] },
  async ({ api, page }) => {
    const noteFileRequests: Array<{
      method: string;
      pathname: string;
      body: unknown;
    }> = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (
        (request.method() === 'POST' && url.pathname === '/api/v1/notes') ||
        (request.method() === 'POST' && /\/api\/v1\/notes\/\d+\/files\/prepare$/.test(url.pathname))
      ) {
        let body: unknown;
        try {
          body = request.postDataJSON();
        } catch {
          body = undefined;
        }
        noteFileRequests.push({ method: request.method(), pathname: url.pathname, body });
      }
    });

    await page.goto('/notes/new');
    await expect(page.getByRole('button', { name: 'Attach file', exact: true })).toBeEnabled();
    await expectUiInvariants(page, {
      step: 'after opening a new Note for file-first attachment',
      allowBodyFocus: true,
    });
    await page.getByLabel('Choose note files').setInputFiles(fileInput(TEXT_FILE));

    await expect(page).toHaveURL(/\/notes\/\d+$/);
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after creating a file-first Note',
      allowBodyFocus: true,
    });
    const createIndex = noteFileRequests.findIndex(
      (request) => request.method === 'POST' && request.pathname === '/api/v1/notes'
    );
    const prepareIndex = noteFileRequests.findIndex((request) =>
      /\/api\/v1\/notes\/\d+\/files\/prepare$/.test(request.pathname)
    );
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(prepareIndex).toBeGreaterThan(createIndex);
    expect(noteFileRequests[createIndex]?.body).toMatchObject({ creationIntent: 'FILE_FIRST' });

    const match = /\/notes\/(\d+)$/.exec(new URL(page.url()).pathname);
    if (!match) throw new Error('The file-first Note route did not contain its new ID');
    const noteId = Number(match[1]);
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    const attachedFiles = page.getByRole('list', { name: 'Attached files' });
    await expect(attachedFiles.getByRole('listitem')).toHaveCount(1);
    await expect(attachedFiles.getByText(TEXT_FILE.name, { exact: true })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the file-first Note',
      allowBodyFocus: true,
    });

    expect((await requireNote(api, noteId)).attachmentCount).toBe(1);
    expect((await api.listAttachments(noteId)).items.map((file) => file.originalFilename)).toEqual([
      TEXT_FILE.name,
    ]);
  }
);

test(
  '390px first-file note preserves bytes and versioned detach',
  { tag: ['@AC-100.2', '@AC-100.3'] },
  async ({ api, page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = uniqueTitle('Issue 100 mobile first-file note');
    const body = 'The file-first editor remains the same mobile Note after promotion.';
    const requestSequence: Array<{
      method: string;
      pathname: string;
      body?: unknown;
      headers: Record<string, string>;
    }> = [];
    const deleteRequests: Array<{ pathname: string; expectedVersion?: string }> = [];

    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      const method = request.method();
      if (
        (method === 'POST' && pathname === '/api/v1/notes') ||
        (method === 'POST' && /\/api\/v1\/notes\/\d+\/files\/prepare$/.test(pathname)) ||
        (method === 'PUT' && /\/api\/v1\/notes\/\d+\/files\/[^/]+\/content$/.test(pathname))
      ) {
        let requestBody: unknown;
        if (method === 'POST') requestBody = request.postDataJSON();
        requestSequence.push({
          method,
          pathname,
          ...(requestBody === undefined ? {} : { body: requestBody }),
          headers: request.headers(),
        });
      }
      if (method === 'DELETE' && /\/api\/v1\/notes\/\d+\/files\/[^/]+$/.test(pathname)) {
        deleteRequests.push({
          pathname,
          expectedVersion: request.headers()['x-expected-version'],
        });
      }
    });

    await page.goto('/notes/new');
    const titleInput = page.getByRole('textbox', { name: 'Note title', exact: true });
    const contentEditor = page.getByLabel('Note content editor', { exact: true });
    await expect(titleInput).toHaveValue('');
    await expect(contentEditor).toHaveText('');
    await expectUiInvariants(page, {
      step: 'after opening the mobile file-first Note editor',
      allowBodyFocus: true,
    });
    const originalTitleInput = await titleInput.elementHandle();
    const originalContentEditor = await contentEditor.elementHandle();
    if (!originalTitleInput || !originalContentEditor) {
      throw new Error('The new Note editor controls were not available before file selection');
    }

    const picker = page.getByRole('button', { name: 'Attach file', exact: true });
    await expect(picker).toBeVisible();
    await expect(picker).toBeEnabled();
    const chooserPromise = page.waitForEvent('filechooser');
    await picker.click();
    const chooser = await chooserPromise;
    await chooser.setFiles(fileInput(MOBILE_GEOMETRY_FILE));

    await expect(page).toHaveURL(/\/notes\/\d+$/);
    const noteMatch = /\/notes\/(\d+)$/.exec(new URL(page.url()).pathname);
    if (!noteMatch) throw new Error('The promoted file-first Note route did not contain an ID');
    const noteId = Number(noteMatch[1]);
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expect(
      page.getByRole('button', {
        name: `Preview ${MOBILE_GEOMETRY_FILENAME}`,
        exact: true,
      })
    ).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after promoting the mobile file-first Note',
      allowBodyFocus: true,
    });

    expect(
      await originalTitleInput.evaluate((original) => {
        return original === document.querySelector('input[aria-label="Note title"]');
      })
    ).toBe(true);
    expect(
      await originalContentEditor.evaluate((original) => {
        return (
          original ===
          document.querySelector('[contenteditable="true"][aria-label="Note content editor"]')
        );
      })
    ).toBe(true);

    const createIndex = requestSequence.findIndex(
      ({ method, pathname }) => method === 'POST' && pathname === '/api/v1/notes'
    );
    const prepareIndex = requestSequence.findIndex(
      ({ method, pathname }) =>
        method === 'POST' && /\/api\/v1\/notes\/\d+\/files\/prepare$/.test(pathname)
    );
    const transferIndex = requestSequence.findIndex(
      ({ method, pathname }) =>
        method === 'PUT' && /\/api\/v1\/notes\/\d+\/files\/[^/]+\/content$/.test(pathname)
    );
    expect(
      requestSequence.filter(
        ({ method, pathname }) => method === 'POST' && pathname === '/api/v1/notes'
      )
    ).toHaveLength(1);
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(prepareIndex).toBeGreaterThan(createIndex);
    expect(transferIndex).toBeGreaterThan(prepareIndex);
    expect(requestSequence[createIndex]?.body).toMatchObject({ creationIntent: 'FILE_FIRST' });

    const row = page.getByRole('list', { name: 'Attached files' }).getByRole('listitem').first();
    const mobileGeometry = await row.evaluate((element) => {
      const main = element.closest('main');
      const filenameAction = Array.from(element.querySelectorAll('button')).find((button) =>
        button.getAttribute('aria-label')?.startsWith('Preview ')
      );
      const actions = Array.from(element.querySelectorAll('button'))
        .filter((button) => /^(Download|Remove) /.test(button.getAttribute('aria-label') ?? ''))
        .map((button) => {
          const rect = button.getBoundingClientRect();
          return {
            name: button.getAttribute('aria-label'),
            left: rect.left,
            right: rect.right,
            width: rect.width,
          };
        });
      const filenameRect = filenameAction?.getBoundingClientRect();
      const mainRect = main?.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        mainClientWidth: main?.clientWidth ?? 0,
        mainScrollWidth: main?.scrollWidth ?? 0,
        mainLeft: mainRect?.left ?? 0,
        mainRight: mainRect?.right ?? 0,
        filenameWidth: filenameRect?.width ?? 0,
        actions,
      };
    });
    expect(mobileGeometry.viewportWidth).toBe(390);
    expect(mobileGeometry.documentScrollWidth).toBeLessThanOrEqual(390);
    expect(mobileGeometry.mainScrollWidth).toBeLessThanOrEqual(mobileGeometry.mainClientWidth);
    expect(mobileGeometry.filenameWidth).toBeGreaterThan(0);
    expect(mobileGeometry.actions).toHaveLength(2);
    expect(mobileGeometry.actions.map(({ name }) => name)).toEqual([
      `Download ${MOBILE_GEOMETRY_FILENAME}`,
      `Remove ${MOBILE_GEOMETRY_FILENAME}`,
    ]);
    for (const action of mobileGeometry.actions) {
      expect(action.width).toBeGreaterThan(0);
      expect(action.left).toBeGreaterThanOrEqual(0);
      expect(action.right).toBeLessThanOrEqual(390);
      expect(action.left).toBeGreaterThanOrEqual(mobileGeometry.mainLeft);
      expect(action.right).toBeLessThanOrEqual(mobileGeometry.mainRight);
    }

    const savedPatchPromise = page.waitForResponse((response) => {
      return (
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === `/api/v1/notes/${noteId}`
      );
    });
    await titleInput.fill(title);
    await contentEditor.fill(body);
    expect((await savedPatchPromise).status()).toBe(200);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expectUiInvariants(page, { step: 'after saving the promoted mobile Note content' });

    const persistedBeforeReload = await requireNote(api, noteId);
    expect(persistedBeforeReload.title).toBe(title);
    expect(persistedBeforeReload.content).toEqual(textDocument(body));
    expect(persistedBeforeReload.attachmentCount).toBe(1);
    const attachmentListBeforeReload = await api.listAttachments(noteId);
    expect(attachmentListBeforeReload.items.map((file) => file.originalFilename)).toEqual([
      MOBILE_GEOMETRY_FILENAME,
    ]);
    const notesBeforeReload = await api.listNotes({ page: 0, size: 50 });
    expect(notesBeforeReload.items).toHaveLength(1);
    expect(notesBeforeReload.items.filter((note) => note.id === noteId)).toHaveLength(1);
    expect(notesBeforeReload.items.find((note) => note.id === noteId)?.attachmentCount).toBe(1);
    expect(notesBeforeReload.counts).toEqual({ active: 1, archived: 0 });

    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(titleInput).toHaveValue(title);
    await expect(contentEditor).toHaveText(body);
    await expect(page.getByRole('heading', { name: 'Files 1' })).toBeVisible();
    await expectUiInvariants(page, {
      step: 'after reloading the promoted mobile Note',
      allowBodyFocus: true,
    });
    const downloadPromise = page.waitForEvent('download');
    await page
      .getByRole('button', { name: `Download ${MOBILE_GEOMETRY_FILENAME}`, exact: true })
      .click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error('The mobile attachment download did not produce a file');
    expect(download.suggestedFilename()).toBe(MOBILE_GEOMETRY_FILENAME);
    expect(await readFile(downloadPath)).toEqual(TEXT_FILE.buffer);
    // known defect #144: disabling Download can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after downloading the promoted mobile Note attachment',
      allowBodyFocus: true,
    });

    const remove = page.getByRole('button', {
      name: `Remove ${MOBILE_GEOMETRY_FILENAME}`,
      exact: true,
    });
    const attachedBeforeCancel = await api.listAttachments(noteId);
    expect(attachedBeforeCancel.items).toHaveLength(1);
    const detachedFile = attachedBeforeCancel.items[0];
    if (!detachedFile) throw new Error('The attached file did not have an attachment record');
    const noteBeforeCancel = await requireNote(api, noteId);
    await remove.click();
    const removalDialog = page.getByRole('alertdialog', { name: 'Remove this file?' });
    await expect(removalDialog).toBeVisible();
    await expectUiInvariants(page, { step: 'after opening the mobile attachment removal guard' });
    await removalDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(removalDialog).not.toBeVisible();
    await expect(remove).toBeVisible();
    await expectUiInvariants(page, { step: 'after cancelling mobile attachment removal' });
    expect(deleteRequests).toEqual([]);
    expect((await api.listAttachments(noteId)).items).toEqual(attachedBeforeCancel.items);
    expect((await requireNote(api, noteId)).attachmentCount).toBe(1);
    expect((await requireNote(api, noteId)).version).toBe(noteBeforeCancel.version);

    const versionForDetach = noteBeforeCancel.version;
    const detachResponsePromise = page.waitForResponse((response) => {
      return (
        response.request().method() === 'DELETE' &&
        new URL(response.url()).pathname === `/api/v1/notes/${noteId}/files/${detachedFile.fileId}`
      );
    });
    await remove.click();
    await expect(removalDialog).toBeVisible();
    await expectUiInvariants(page, { step: 'after reopening the mobile attachment removal guard' });
    await removalDialog.getByRole('button', { name: 'Remove file', exact: true }).click();
    const detachResponse = await detachResponsePromise;
    expect(detachResponse.status()).toBe(200);
    expect(((await detachResponse.json()) as NoteDetail).attachmentCount).toBe(0);
    expect(deleteRequests).toEqual([
      {
        pathname: `/api/v1/notes/${noteId}/files/${detachedFile.fileId}`,
        expectedVersion: String(versionForDetach),
      },
    ]);
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    // known defect #144: removing an attachment row can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after detaching the mobile Note attachment',
      allowBodyFocus: true,
    });
    const removedNote = await requireNote(api, noteId);
    expect(removedNote.attachmentCount).toBe(0);
    expect((await api.listAttachments(noteId)).items).toEqual([]);
    expect((await api.downloadAttachmentRaw(noteId, detachedFile.fileId)).status()).toBe(404);

    await page.reload();
    await expect(page).toHaveURL(new RegExp(`/notes/${noteId}$`));
    await expect(page.getByRole('heading', { name: 'Files 0' })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Attached files' }).getByRole('listitem')
    ).toHaveCount(0);
    await expectUiInvariants(page, {
      step: 'after reloading the detached mobile Note',
      allowBodyFocus: true,
    });
    const notesAfterReload = await api.listNotes({ page: 0, size: 50 });
    const matchingNotes = notesAfterReload.items.filter((note) => note.id === noteId);
    expect(notesAfterReload.items).toHaveLength(1);
    expect(matchingNotes).toHaveLength(1);
    expect(matchingNotes[0]?.attachmentCount).toBe(0);
    expect(notesAfterReload.counts).toEqual({ active: 1, archived: 0 });
    await page.getByRole('button', { name: 'Back to Notes', exact: true }).click();
    await expect(page).toHaveURL(/\/notes\/?$/);
    await expect(page.getByRole('link', { name: title })).toBeVisible();
    // known defect #144: Back to Notes can leave focus on body.
    await expectUiInvariants(page, {
      step: 'after returning to Notes from the mobile Note',
      allowBodyFocus: true,
    });
  }
);
