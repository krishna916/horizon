import { expect, test } from '@playwright/test';
import { pressAndExpectFocus } from '../support/keyboard';
import { expectUiInvariants } from '../support/ui-invariants';

test('passes a page with a visible and focused control', async ({ page }) => {
  await page.setContent('<!DOCTYPE html><button id="ready">Ready</button>');
  await page.locator('#ready').focus();

  await expectUiInvariants(page, { step: 'clean fixture' });
});

test('reports horizontal document overflow on a standalone page', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #oversized { width: calc(100vw + 20px); height: 20px; }
    </style>
    <button id="ready">Ready</button>
    <div id="oversized"></div>
  `);
  await page.locator('#ready').focus();

  await expect(expectUiInvariants(page, { step: 'overflow fixture' })).rejects.toThrow(
    /document overflow: x=(?!0px).*y=0px/
  );
});

test('allows vertical document overflow on a standalone page', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #oversized { height: calc(100vh + 20px); }
    </style>
    <button id="ready">Ready</button>
    <div id="oversized"></div>
  `);
  await page.locator('#ready').focus();

  await expectUiInvariants(page, { step: 'standalone vertical overflow fixture' });
});

test('reports vertical document overflow while the app shell is mounted', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #oversized { height: calc(100vh + 20px); }
    </style>
    <div data-testid="private-content">
      <button id="ready">Ready</button>
      <div id="oversized"></div>
    </div>
  `);
  await page.locator('#ready').focus();

  await expect(
    expectUiInvariants(page, { step: 'shell vertical overflow fixture' })
  ).rejects.toThrow(/document overflow: x=0px, y=(?!0px)/);
});

test('still reports a visible overlap between controls in the same layer', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      button { position: fixed; width: 100px; height: 50px; }
      #first { left: 30px; top: 30px; z-index: 1; }
      #second { left: 70px; top: 40px; z-index: 2; }
    </style>
    <button id="first">First control</button>
    <button id="second">Second control</button>
  `);
  await page.locator('#first').focus();

  await expect(expectUiInvariants(page, { step: 'overlap fixture' })).rejects.toThrow(/overlap:/);
});

test('passes when a corner button partially overlaps a large link', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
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
    <button id="corner-button">More actions</button>
  `);
  await page.locator('#corner-button').focus();

  await expectUiInvariants(page, { step: 'partial corner overlap fixture' });
});

test('passes when a sticky header control covers a scrolling control underneath', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #scroll-container {
        width: 240px;
        height: 140px;
        margin: 20px;
        overflow: auto;
      }
      #sticky-header {
        position: sticky;
        top: 0;
        z-index: 2;
        height: 40px;
        background: white;
      }
      #sticky-header button { display: block; width: 100%; height: 40px; }
      #spacer { height: 40px; }
      #under { height: 40px; }
      #tail { height: 300px; }
    </style>
    <div id="scroll-container">
      <header id="sticky-header"><button id="archive">Archive</button></header>
      <div id="spacer"></div>
      <button id="under">Attach files</button>
      <div id="tail"></div>
    </div>
  `);
  await page.locator('#archive').focus();
  await page.locator('#scroll-container').evaluate((element) => {
    element.scrollTop = 70;
  });

  await expectUiInvariants(page, { step: 'sticky scroll-under fixture' });
});

test('skips overlap for a control clipped by a scroll container under a fixed header', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #shell { position: fixed; inset: 0; overflow: hidden; }
      #header {
        position: fixed;
        inset: 0 0 auto;
        height: 72px;
        z-index: 2;
      }
      #search {
        position: absolute;
        left: 0;
        top: 15px;
        width: 160px;
        height: 40px;
      }
      #main {
        position: absolute;
        left: 0;
        top: 72px;
        width: 240px;
        height: 140px;
        overflow: auto;
      }
      #spacer { height: 80px; }
      #clipped { display: block; width: 160px; height: 40px; }
      #tail { height: 300px; }
    </style>
    <div id="shell">
      <header id="header"><input id="search" aria-label="Search" /></header>
      <main id="main">
        <div id="spacer"></div>
        <button id="clipped">Preview photo.webp</button>
        <div id="tail"></div>
      </main>
    </div>
  `);
  await page.locator('#main').evaluate((element) => {
    element.scrollTop = 120;
  });
  await page.locator('#search').focus();

  await expectUiInvariants(page, { step: 'clipped overlap fixture' });
});

test('measures a control with a fixed ancestor against the viewport', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #scroll-container {
        position: fixed;
        left: 0;
        top: 0;
        width: 100px;
        height: 80px;
        overflow: hidden;
      }
      #fixed-ancestor { position: fixed; left: 300px; top: 30px; }
    </style>
    <div id="scroll-container">
      <div id="fixed-ancestor"><button id="ready">Visible in viewport</button></div>
    </div>
  `);
  await page.locator('#ready').focus();

  await expectUiInvariants(page, { step: 'fixed ancestor viewport fixture' });
});

test('reports a control with a fixed ancestor outside the viewport', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #scroll-container {
        position: fixed;
        left: 0;
        top: 0;
        width: 100px;
        height: 80px;
        overflow: hidden;
      }
      #fixed-ancestor { position: fixed; left: 300px; top: 900px; }
    </style>
    <div id="scroll-container">
      <div id="fixed-ancestor"><button id="ready">Outside viewport</button></div>
    </div>
  `);
  await page.locator('#ready').focus();

  await expect(
    expectUiInvariants(page, { step: 'offscreen fixed ancestor fixture' })
  ).rejects.toThrow(/unreachable: .* outside viewport by /);
});

test('measures a modal control against the viewport instead of its DOM scroll container', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #scroll-container {
        position: fixed;
        left: 0;
        top: 0;
        width: 100px;
        height: 80px;
        overflow: hidden;
      }
      dialog {
        position: absolute;
        left: calc((100vw - 180px) / 2);
        top: calc((100vh - 100px) / 2);
        box-sizing: border-box;
        width: 180px;
        height: 100px;
        margin: 0;
      }
    </style>
    <div id="scroll-container">
      <dialog aria-label="Modal">
        <button id="inside">Visible modal control</button>
      </dialog>
    </div>
  `);
  await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
  await page.locator('#inside').focus();

  await expectUiInvariants(page, { step: 'modal viewport fixture' });
});

test('reports a modal control outside the viewport', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      dialog {
        position: fixed;
        left: calc((100vw - 180px) / 2);
        top: calc((100vh - 100px) / 2);
        box-sizing: border-box;
        width: 180px;
        height: 100px;
        margin: 0;
      }
      #inside { position: fixed; left: 20px; top: 900px; }
    </style>
    <dialog aria-label="Offscreen modal"><button id="inside">Offscreen control</button></dialog>
  `);
  await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
  await page.locator('#inside').focus();

  await expect(expectUiInvariants(page, { step: 'offscreen modal fixture' })).rejects.toThrow(
    /unreachable: .* outside viewport by /
  );
});

test('allows body focus inside an open modal when explicitly permitted', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #guard {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: calc((100vh - 200px) / 2);
        width: 300px;
        height: 200px;
        background: white;
      }
    </style>
    <div id="guard" role="alertdialog" data-state="open" aria-label="Discard draft">
      <button id="inside">Keep editing</button>
    </div>
  `);

  await expectUiInvariants(page, {
    step: 'body focus permitted inside modal fixture',
    allowBodyFocus: true,
  });
});

test('still rejects outside focus in an open modal when body focus is permitted', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #guard {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: calc((100vh - 200px) / 2);
        width: 300px;
        height: 200px;
        background: white;
      }
    </style>
    <button id="outside">Outside control</button>
    <div id="guard" role="alertdialog" data-state="open" aria-label="Discard draft">
      <button id="inside">Keep editing</button>
    </div>
  `);
  await page.locator('#outside').focus();

  await expect(
    expectUiInvariants(page, {
      step: 'outside focus despite body allowance fixture',
      allowBodyFocus: true,
    })
  ).rejects.toThrow(/focus outside topmost modal/);
});

test('passes a control taller than its scroll container when part is reachable', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #scroll-container {
        position: fixed;
        left: 20px;
        top: 20px;
        width: 120px;
        height: 100px;
        overflow: auto;
      }
      #oversized { width: 80px; height: 1200px; }
    </style>
    <div id="scroll-container"><button id="oversized">Oversized control</button></div>
  `);
  await page.locator('#oversized').focus();

  await expectUiInvariants(page, { step: 'partly reachable oversized control fixture' });
});

test('skips the animation-frame settle when the page clock is controlled', async ({ page }) => {
  await page.clock.install();
  const pauseAt = await page.evaluate(() => Date.now() + 1_000);
  await page.clock.pauseAt(pauseAt);
  await page.setContent('<!DOCTYPE html><button id="ready">Ready</button>');
  await page.locator('#ready').focus();

  await expectUiInvariants(page, { step: 'clock-controlled fixture', clockControlled: true });
});

test('still reports violations when the page clock is controlled', async ({ page }) => {
  await page.clock.install();
  const pauseAt = await page.evaluate(() => Date.now() + 1_000);
  await page.clock.pauseAt(pauseAt);
  await page.setContent('<!DOCTYPE html><button id="ready">Ready</button>');
  await page.locator('#ready').focus();
  await page.locator('#ready').evaluate((button: HTMLButtonElement) => button.blur());

  await expect(
    expectUiInvariants(page, { step: 'clock-controlled body focus fixture', clockControlled: true })
  ).rejects.toThrow(/focus on body/);
});

test('reports a control clipped outside its scroll container and viewport', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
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
      <button id="clipped">Clipped control</button>
    </div>
  `);
  await page.locator('#clipped').focus();

  await expect(expectUiInvariants(page, { step: 'clipped control fixture' })).rejects.toThrow(
    /unreachable: .* outside .* by /
  );
});

test('reports a control clipped by an overflow-hidden ancestor as unreachable', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #clip { position: relative; width: 180px; height: 80px; overflow: hidden; margin: 20px; }
      #spacer { height: 120px; }
      #ready { display: block; height: 40px; }
    </style>
    <div id="clip"><div id="spacer"></div><button id="ready">Clipped control</button></div>
  `);
  await page.locator('#ready').focus();
  await page.locator('#clip').evaluate((element) => {
    element.scrollTop = 0;
  });

  await expect(
    expectUiInvariants(page, { step: 'overflow-hidden clipped control fixture' })
  ).rejects.toThrow(/unreachable: .* outside .* by /);
});

test('passes a control that can scroll into an overflow-auto ancestor', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      #scroll-container {
        position: relative;
        width: 180px;
        height: 80px;
        overflow: auto;
        margin: 20px;
      }
      #spacer { height: 120px; }
      #ready { display: block; height: 40px; }
    </style>
    <div id="scroll-container"><div id="spacer"></div><button id="ready">Scrollable control</button></div>
  `);
  await page.locator('#ready').focus();
  await page.locator('#scroll-container').evaluate((element) => {
    element.scrollTop = 0;
  });

  await expectUiInvariants(page, { step: 'overflow-auto reachable control fixture' });
});

test('reports focus remaining on the body after an action', async ({ page }) => {
  await page.setContent('<!DOCTYPE html><button id="ready">Ready</button>');
  await page.locator('#ready').focus();
  await page.locator('#ready').evaluate((button: HTMLButtonElement) => button.blur());

  await expect(expectUiInvariants(page, { step: 'body focus fixture' })).rejects.toThrow(
    /focus on body/
  );
});

test('treats an open Radix alertdialog as the focus-owning modal', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #guard {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: calc((100vh - 200px) / 2);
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
  await page.locator('#outside').focus();

  await expect(expectUiInvariants(page, { step: 'Radix alertdialog fixture' })).rejects.toThrow(
    /focus outside topmost modal/
  );
});

test('passes when focus is inside an open Radix alertdialog', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <style>
      #guard {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: calc((100vh - 200px) / 2);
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

test(
  'passes an exposed modal that is centred and inside the viewport',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: calc((100vh - 200px) / 2);
        box-sizing: border-box;
        width: 300px;
        height: 200px;
        margin: 0;
      }
    </style>
    <dialog aria-label="Centred modal"><button id="inside">Continue</button></dialog>
  `);
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator('#inside').focus();

    await expectUiInvariants(page, { step: 'centred modal placement fixture' });
  }
);

test(
  'reports a horizontally off-centre exposed modal',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: 80px;
        top: calc((100vh - 200px) / 2);
        box-sizing: border-box;
        width: 300px;
        height: 200px;
        margin: 0;
      }
    </style>
    <dialog aria-label="Horizontal modal"><button id="inside">Continue</button></dialog>
  `);
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator('#inside').focus();

    await expect(
      expectUiInvariants(page, { step: 'horizontal modal offset fixture' })
    ).rejects.toThrow(/modal off-centre: dialog\[aria-label=Horizontal modal\].*box=/);
  }
);

test(
  'reports a vertically off-centre exposed modal when its horizontal centre is correct',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: 40px;
        box-sizing: border-box;
        width: 300px;
        height: 200px;
        margin: 0;
      }
    </style>
    <dialog aria-label="Vertical modal"><button id="inside">Continue</button></dialog>
  `);
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator('#inside').focus();

    await expect(
      expectUiInvariants(page, { step: 'vertical modal offset fixture' })
    ).rejects.toThrow(/modal off-centre: dialog\[aria-label=Vertical modal\].*box=/);
  }
);

test(
  'reports an exposed modal that overflows the viewport',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: -10px;
        top: calc((100vh - 200px) / 2);
        box-sizing: border-box;
        width: calc(100vw + 20px);
        height: 200px;
        margin: 0;
      }
    </style>
    <dialog aria-label="Overflowing modal"><button id="inside">Continue</button></dialog>
  `);
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator('#inside').focus();

    await expect(
      expectUiInvariants(page, { step: 'overflowing modal placement fixture' })
    ).rejects.toThrow(/modal outside viewport: dialog\[aria-label=Overflowing modal\].*box=/);
  }
);

test(
  'reports an exposed modal whose top is above the viewport',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: calc((100vw - 300px) / 2);
        top: -1px;
        box-sizing: border-box;
        width: 300px;
        height: 200px;
        margin: 0;
      }
    </style>
    <dialog aria-label="Negative top modal"><button id="inside">Continue</button></dialog>
  `);
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator('#inside').focus();

    await expect(expectUiInvariants(page, { step: 'negative top modal fixture' })).rejects.toThrow(
      /modal outside viewport: dialog\[aria-label=Negative top modal\].*top=-1/
    );
  }
);

test(
  'passes a modal capped to viewport height with internal scrolling',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: calc((100vw - 320px) / 2);
        top: 0;
        box-sizing: border-box;
        width: 320px;
        height: 100vh;
        max-height: 100vh;
        margin: 0;
        overflow-y: auto;
      }
      #content { height: 1500px; }
    </style>
    <dialog aria-label="Scrollable modal">
      <div id="content"><button id="inside">Continue</button></div>
    </dialog>
  `);
    const dialog = page.locator('dialog');
    await dialog.evaluate((element: HTMLDialogElement) => element.showModal());
    await page.locator('#inside').focus();
    const cappedAndScrollable = await dialog.evaluate(
      (element) =>
        element.getBoundingClientRect().top === 0 &&
        element.getBoundingClientRect().height === window.innerHeight &&
        element.scrollHeight > element.clientHeight &&
        window.getComputedStyle(element).overflowY === 'auto'
    );
    expect(cappedAndScrollable).toBe(true);

    await expectUiInvariants(page, { step: 'viewport-capped modal fixture' });
  }
);

test(
  'passes an anchored exposed modal that is inside the viewport',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      dialog {
        position: fixed;
        left: 12px;
        top: 12px;
        box-sizing: border-box;
        width: 300px;
        height: 200px;
        margin: 0;
      }
    </style>
    <dialog data-layer-placement="anchored" aria-label="Anchored modal">
      <button id="inside">Continue</button>
    </dialog>
  `);
    await page.locator('dialog').evaluate((dialog: HTMLDialogElement) => dialog.showModal());
    await page.locator('#inside').focus();

    await expectUiInvariants(page, { step: 'anchored modal placement fixture' });
  }
);

test(
  'reports an anchored exposed modal that overflows the viewport',
  { tag: ['@AC-152.1'] },
  async ({ page }) => {
    await page.setContent(`<!DOCTYPE html>
    <style>
      html, body { margin: 0; }
      [role="dialog"] {
        position: fixed;
        left: 12px;
        top: 12px;
        box-sizing: border-box;
        width: calc(100vw + 200px);
        height: 200px;
      }
    </style>
    <div
      role="dialog"
      aria-modal="true"
      data-state="open"
      data-layer-placement="anchored"
      aria-label="Anchored overflowing modal"
    >
      <button id="inside">Continue</button>
    </div>
  `);
    const dialog = page.getByRole('dialog', { name: 'Anchored overflowing modal' });
    await page.locator('#inside').focus();
    const matchesOpenModalSelectorAndOverflows = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        element.matches('[role="dialog"][aria-modal="true"], [role="dialog"][data-state="open"]') &&
        element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
        !element.closest('[inert], [aria-hidden="true"]') &&
        rect.right > window.innerWidth
      );
    });
    expect(matchesOpenModalSelectorAndOverflows).toBe(true);

    await expect(
      expectUiInvariants(page, { step: 'anchored overflowing modal fixture' })
    ).rejects.toThrow(
      /modal outside viewport: div\[role=dialog\]\[aria-label=Anchored overflowing modal\].*box=/
    );
  }
);

test('does not treat a dialog inside a Radix popper as a modal', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <button id="outside">Outside control</button>
    <div data-radix-popper-content-wrapper>
      <div role="dialog" data-state="open" aria-label="Due date">
        <button id="date">Choose date</button>
      </div>
    </div>
  `);
  await page.locator('#outside').focus();

  await expectUiInvariants(page, { step: 'Radix popper fixture' });
});

test('does not treat a non-modal open dialog as a modal', async ({ page }) => {
  await page.setContent(`<!DOCTYPE html>
    <button id="outside">Outside control</button>
    <dialog open aria-label="Edit link">
      <button id="apply">Apply link</button>
    </dialog>
  `);
  await page.locator('#outside').focus();

  await expectUiInvariants(page, { step: 'non-modal dialog fixture' });
});

test('pressAndExpectFocus passes when a targeted key moves focus to the expected control', async ({
  page,
}) => {
  await page.setContent(`<!DOCTYPE html>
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
  await page.setContent(`<!DOCTYPE html>
    <button id="first">First</button>
    <button id="second">Second</button>
  `);
  await page.locator('#first').focus();

  await expect(
    pressAndExpectFocus(page, 'Tab', page.locator('#first'), { step: 'wrong focus target' })
  ).rejects.toThrow();
});
