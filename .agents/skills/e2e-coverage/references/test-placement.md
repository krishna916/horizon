# Where tests go and how they are written

## Real-backend suite — `client/e2e/real/`

- Config: `client/playwright.real.config.ts`, run with `npm run test:e2e:real`.
- Stack: browser → Vite (port 5175) → Spring (:8081) → PostgreSQL + SeaweedFS.
  - Locally it reuses the developer's running `./start.sh` stack and dev DB; it never touches the developer's own account.
  - In CI the `playwright-real` job starts fresh compose containers and the Spring jar.
- Fixtures (`client/e2e/support/fixtures.ts`):
  - `owner` — a freshly registered `e2e-<runId>-<worker>-<n>@horizon.test` user whose `SESSION` cookie is already on the page's context.
  - `api` — typed helpers bound to that user (`createTask`, and more as backfill adds them) that call the real REST API.
  - For a second user (ownership checks), call `registerUser(ctx.request)` from `support/users.ts` in a new browser context.
- Seed data through `api`, never SQL and never test-only backend endpoints. Ownership = authorization keeps each test's data private, so tests run fully parallel with no cleanup.
- Interception that only delays a real request (`page.route` → wait → `route.continue()`, see `e2e/support/network.ts`) is allowed when a criterion is about what the UI shows *before* a response arrives; `route.fulfill()`/`route.abort()` are never used in the real suite. Session expiry is simulated with `expireSession` (real server-side logout), never a test-only endpoint.
- Assert what the user sees (roles, labels, text) and, where it proves the criterion, the HTTP result (e.g. `404` for another user's resource).
- Use web-first assertions; no fixed sleeps. A test that needs retries to pass is a bug to fix.
- Shared real-suite setup warms the app shell and Notes routes before workers start; add route families to the named list in `e2e/support/global-setup.ts` as later slices backfill Tasks and Tags.
- Markers are read statically. A skip decided at runtime (`test.skip(cond, ...)` inside a test body or `beforeEach`) cannot be seen by the coverage script, so such a test still counts as covering. Prefer the declaration forms (`test.skip(`, `test.describe.skip(`, `skipIf`) when a test is disabled, and do not leave runtime-skipped tests carrying criterion tags.
- Tags go in the options object of the test or `test.describe` they belong to; a describe-level tag covers every test in the block. A tag or `// @covers` that binds to nothing fails the gate.
- Prove persistence by reloading or navigating away and back, not by trusting the optimistic UI.

## Faked suite — `client/e2e/mocked/`

- Config: `client/playwright.config.ts`, run with `npm run test:e2e` (Vite only, port 5174).
- APIs are faked with `page.route`. Remember to stub `/api/v1/users/me` (see the `testing-frontend` skill).
- Use it for what a real backend can't produce on demand: a 5xx or dropped request, a request held mid-flight, out-of-order responses, a conflict timed between two specific requests. Errors the real server produces on demand (a 409 from a concurrent API edit, 404 for another user's resource, 400/413 validation) belong in the real suite for any `e2e` criterion.
- Counts only toward `any`-level criteria.

## Vitest — `client/src/**/*.test.ts(x)`

- Component, hook and save-coordinator logic; client-side races; formatting.
- Mark with `// @covers <ID>` directly above `it(` / `test(`.

## Spring — `server/src/test/**`

- Domain rules, repository queries, controller validation and status codes, worker/recovery behaviour.
- Mark with `// @covers <ID>` directly above the `@Test` method (annotations may sit between).
- See the `testing-spring-integration` skill for Testcontainers, sessions and timezone setup.
