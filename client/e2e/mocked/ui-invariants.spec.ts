import { expect, test } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

test('passes a page with a visible and focused control', async ({ page }) => {
  await page.setContent('<button id="ready" autofocus>Ready</button>');

  await expectUiInvariants(page, { step: 'clean fixture' });
});

test('reports document overflow on both axes', async ({ page }) => {
  await page.setContent(`
    <style>
      html, body { margin: 0; }
      #oversized { width: calc(100vw + 20px); height: calc(100vh + 20px); }
    </style>
    <button id="ready" autofocus>Ready</button>
    <div id="oversized"></div>
  `);

  await expect(expectUiInvariants(page, { step: 'overflow fixture' })).rejects.toThrow(
    /document overflow: x=.*y=/
  );
});

test('reports overlapping exposed controls when one covers the other', async ({ page }) => {
  await page.setContent(`
    <style>
      button { position: fixed; width: 100px; height: 50px; }
      #first { left: 30px; top: 30px; z-index: 1; }
      #second { left: 70px; top: 40px; z-index: 2; }
    </style>
    <button id="first" autofocus>First control</button>
    <button id="second">Second control</button>
  `);

  await expect(expectUiInvariants(page, { step: 'overlap fixture' })).rejects.toThrow(/overlap:/);
});

test('passes when a corner button partially overlaps a large link', async ({ page }) => {
  await page.setContent(`
    <style>
      html, body { margin: 0; }
      #large-link {
        position: fixed;
        left: 20px;
        top: 20px;
        width: 300px;
        height: 160px;
        z-index: 1;
      }
      #corner-button {
        position: fixed;
        left: 290px;
        top: 150px;
        width: 80px;
        height: 40px;
        z-index: 2;
      }
    </style>
    <a id="large-link" href="#">Large note card</a>
    <button id="corner-button" autofocus>More actions</button>
  `);

  await expectUiInvariants(page, { step: 'partial corner overlap fixture' });
});

test('reports a control clipped outside its scroll container and viewport', async ({ page }) => {
  await page.setContent(`
    <style>
      html, body { margin: 0; }
      #scroll-container {
        position: relative;
        width: 180px;
        height: 100px;
        overflow: auto;
      }
      #content { width: 180px; height: 300px; }
      #clipped { position: fixed; left: 20px; top: 900px; }
    </style>
    <div id="scroll-container">
      <div id="content"></div>
      <button id="clipped" autofocus>Clipped control</button>
    </div>
  `);

  await expect(expectUiInvariants(page, { step: 'clipped control fixture' })).rejects.toThrow(
    /unreachable: .* outside .* by /
  );
});

test('reports focus remaining on the body after an action', async ({ page }) => {
  await page.setContent('<button id="ready" autofocus>Ready</button>');
  await page.locator('#ready').evaluate((button: HTMLButtonElement) => button.blur());

  await expect(expectUiInvariants(page, { step: 'body focus fixture' })).rejects.toThrow(
    /focus on body/
  );
});

test('treats an open Radix alertdialog as the focus-owning modal', async ({ page }) => {
  await page.setContent(`
    <style>
      #guard {
        position: fixed;
        left: 200px;
        top: 100px;
        display: flex;
        width: 300px;
        height: 200px;
        align-items: center;
        justify-content: center;
        background: white;
      }
    </style>
    <button id="outside" autofocus>Outside control</button>
    <div id="guard" role="alertdialog" data-state="open" aria-label="Discard draft">
      <button id="inside">Keep editing</button>
    </div>
  `);

  await expect(expectUiInvariants(page, { step: 'Radix alertdialog fixture' })).rejects.toThrow(
    /focus outside topmost modal/
  );
});

test('passes when focus is inside an open Radix alertdialog', async ({ page }) => {
  await page.setContent(`
    <style>
      #guard {
        position: fixed;
        left: 200px;
        top: 100px;
        display: flex;
        width: 300px;
        height: 200px;
        align-items: center;
        justify-content: center;
        background: white;
      }
    </style>
    <button id="outside">Outside control</button>
    <div id="guard" role="alertdialog" data-state="open" aria-label="Discard draft">
      <button id="inside">Keep editing</button>
    </div>
  `);
  await page.locator('#inside').focus();

  await expectUiInvariants(page, { step: 'focused Radix alertdialog fixture' });
});

test('does not treat a dialog inside a Radix popper as a modal', async ({ page }) => {
  await page.setContent(`
    <button id="outside" autofocus>Outside control</button>
    <div data-radix-popper-content-wrapper>
      <div role="dialog" data-state="open" aria-label="Due date">
        <button id="date">Choose date</button>
      </div>
    </div>
  `);

  await expectUiInvariants(page, { step: 'Radix popper fixture' });
});

test('does not treat a non-modal open dialog as a modal', async ({ page }) => {
  await page.setContent(`
    <button id="outside" autofocus>Outside control</button>
    <dialog open aria-label="Edit link">
      <button id="apply">Apply link</button>
    </dialog>
  `);

  await expectUiInvariants(page, { step: 'non-modal dialog fixture' });
});

test('pressAndExpectFocus passes when a targeted key moves focus to the expected control', async ({
  page,
}) => {
  await page.setContent(`
    <button id="first">First</button>
    <button id="second">Second</button>
  `);
  await page.locator('#first').focus();

  await pressAndExpectFocus(page, 'Tab', page.locator('#second'), {
    target: page.locator('#first'),
    step: 'tab to second control',
  });
});

test('pressAndExpectFocus rejects when the key moves focus elsewhere', async ({ page }) => {
  await page.setContent(`
    <button id="first">First</button>
    <button id="second">Second</button>
  `);
  await page.locator('#first').focus();

  await expect(
    pressAndExpectFocus(page, 'Tab', page.locator('#first'), { step: 'wrong focus target' })
  ).rejects.toThrow();
});
