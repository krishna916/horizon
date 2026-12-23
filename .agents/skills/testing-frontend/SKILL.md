---
name: testing-frontend
description: Use when writing, modifying, or debugging frontend unit, integration, or E2E tests (Vitest, Playwright), especially when mocking TanStack Router, stubbing auth sessions, handling network redirects, or locating UI components.
---

# Testing Frontend

## Overview
Guidelines and recipes for mocking routing, managing authentication redirects, and selecting DOM elements in React client tests using Vitest and Playwright.

## When to Use
- Writing Vitest component/hook tests for components that depend on `@tanstack/react-router`.
- Writing Playwright E2E tests that need mock responses for user state or auth endpoints.
- Resolving DOM querying or interaction failures in integration/E2E test files.

## Core Patterns

### 1. Mocking TanStack Router in Vitest
In Vitest component tests, rendering components that contain a `<Link>` component without a full `<RouterProvider>` context will throw a routing exception. Always stub `Link` when mocking `@tanstack/react-router`.

#### Vitest Router Mock Recipe
```typescript
import { vi } from 'vitest';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => vi.fn().mockReturnValue({}),
  useSearch: () => vi.fn().mockReturnValue({}),
  // Always mock Link as a simple anchor to prevent routing context errors
  Link: ({ children, to, className }: { children: React.ReactNode; to: string; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));
```

---

### 2. Mocking Authentication in Playwright E2E Tests
To test features in a frontend-only workspace or without a running backend environment, mock the identity and credentials APIs. This prevents the routing layers from redirecting the browser to the login screen.

#### Playwright Auth Mock Recipe
```typescript
import { test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Mock current user API to pretend we are logged in
  await page.route('**/api/v1/users/me', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 1,
        email: 'user@example.com',
      }),
    });
  });
});
```

---

### 3. Resilient Playwright Locators
Avoid using unstable visual labels, text strings, or raw styling selectors that are prone to copy or UI changes.

- **Prefer IDs and attributes:**
  - Target input fields using name-based selectors (e.g., `page.locator('input[name="email"]')`) or robust HTML IDs (e.g., `page.locator('#agree-checkbox')`).
- **Checkbox Interactions:**
  - Locate the checkbox input (by ID or label) and check/uncheck it using Playwright's native `.check()` or `.uncheck()` method instead of clicking.

---

### 4. Real-backend vs faked E2E — follow `e2e-coverage`
New or changed e2e work is driven by the `e2e-coverage` skill: it decides whether a behaviour needs a real-backend Playwright test (`client/e2e/real/`, real Spring + Postgres + SeaweedFS, fresh user per test) or can be proven with faked APIs (`client/e2e/mocked/`, the `page.route` recipes above) or unit tests, and it tags every test with its catalogue ID (`@AC-71.2`, `// @covers AC-71.4`). The auth mock above applies only to the faked suite.

### UI focus and accessibility guards

For real Playwright UI tests, apply the shared layout and focus checks from `client/e2e/support/ui-invariants.ts`:

- **G1 — UI invariants:** Call `expectUiInvariants(page)` after every user action and awaited UI state change, once the step's existing readiness assertion has settled. Keep focus strict after actions in the current page. Use `allowBodyFocus: true` only after no-action steps such as `goto`, reload/history navigation, viewport changes, work in another page or context, session changes, or `setInputFiles`. After `page.clock.install()`, pass `clockControlled: true` to every helper call so it skips the animation-frame settle.
- **G2 — geometry heights:** Run the responsive geometry matrix at 360, 600, and 900 pixels tall.
- **G3 — layered shell states:** Use `client/e2e/real/shell-layer-matrix.spec.ts` for the table-driven drawer, Task overlay, dirty guards, and popup combinations. Check invariants after setup and after the action in each cell.
- **G4 — keyboard focus:** Use `pressAndExpectFocus(page, key, expectedTarget)` for every keyboard press when the exact next target is known. The only raw-press exemptions are the exact comment immediately above the press: `// g4-exempt: reachability scan` or `// g4-exempt: known defect #<n>`. Put any explanation on a separate comment line above the marker. `npm run check:key-presses` checks real specs, and `npm run verify` runs it.
- **G6 — hook transitions:** Use table-driven `it.each` cases for layout and session hook transitions; keep each row's phase, owner, storage, and second-tab conditions explicit.
- **G7 — known defects:** Keep the ordinary assertion strict. For a confirmed defect, add a separate `test.fail()` regression linked to its issue; setup must follow a path that already passes, and the only failing assertion must be the final defect check. Do not add AC tags to these expected-failure tests or weaken nearby assertions.
- **axe:** Call `expectNoAxeViolations(page, { step, exclusions })` on settled screens. Each exclusion must name an author-written `selector`, the exact axe `rules` it applies to, and a tracked `issue` number. Add each new screen to `client/e2e/real/a11y-axe.spec.ts` in both light and dark themes.

The catalogue workflow is in the [e2e-coverage skill](../e2e-coverage/SKILL.md); its [G9 test-design review](../e2e-coverage/SKILL.md#g9-test-design-review) and [G8 task verification](../e2e-coverage/SKILL.md#g8-task-scoped-verification) procedures are documented there.

---

## Common Mistakes & Red Flags

| Excuse / Mistake | Reality |
| :--- | :--- |
| Importing `importOriginal` to mock router | The actual router components (like `Link`) will still call hooks internally and throw routing context errors. Always stub them. |
| Using `.click()` on checkboxes | Checkboxes can have complex styling overlays. Playwright's `.check()` handles visibility and state check reliably. |
| Not mocking `/api/v1/users/me` | The router's root `beforeLoad` check will fail and automatically redirect the page to `/login`. |
