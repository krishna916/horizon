---
name: e2e-coverage
description: Use when starting, implementing, finishing or reviewing any Horizon story, epic child issue or bug fix that changes user-facing behaviour — to turn the issue's acceptance criteria into catalogued, ID-tagged tests at the right level (real-backend Playwright vs any level) and keep the coverage gate green. Also use when asked whether a criterion or workflow is covered, when writing or moving Playwright e2e tests, when adding a cross-feature journey, when updating client/e2e/catalog or baseline.json, or when an issue's acceptance criteria changed. Use it even if the user only says "start #80", "add tests for this fix" or "what's untested".
---

# E2E Coverage

Horizon proves user workflows with a committed **catalogue** of required behaviour and tests that carry the catalogue's IDs. A static gate compares the two. This skill is the routine that keeps them in step, so every story ends with its criteria tested at the level they need and visible in one report.

The system exists because two things went wrong before it: faked-API Playwright tests stayed green while the real backend broke, and nobody could see which acceptance criteria had no test at all. Keep both failure modes in mind; most rules below exist to prevent one of them.

## Before anything: is the framework installed?

The harness, catalogue and gate are delivered by issue **#103**. Check for `client/e2e/catalog/` and `client/scripts/e2e-coverage/`.

- **Present** → follow the routines below.
- **Missing** → say so plainly. You can still extract criteria and draft the story YAML (show it in your reply or write it under `client/e2e/catalog/stories/` if the user wants), and plan tests by level. Do not build the harness, configs or scripts as a side effect of a feature story — that is #103's scope.

## Core concepts

| Concept | Rule |
|---|---|
| **Catalogue** | `client/e2e/catalog/stories/<issue>.yaml` (one per story or bug) and `client/e2e/catalog/journeys.yaml` (cross-feature flows). Format: `references/catalog-format.md`. |
| **IDs** | `AC-<issue>.<n>` for acceptance criteria, `BUG-<issue>.<n>` for bug regressions, `J-<UPPER-KEBAB>` for journeys. Assigned once, **never renumbered or reused** — tests and reports point at them, so renumbering silently re-points coverage. Removed criteria become `status: retired`. |
| **Levels** | `e2e` = needs a test under `client/e2e/real/` (real Spring + Postgres + SeaweedFS). `any` = a test at any level counts (real or faked Playwright, Vitest, Spring test). Journeys are always `e2e`. |
| **Waiver** | `waiver: "<reason>"` on an `e2e` criterion lets lower-level tests count. It still needs at least one test; with none it is a gap. Waivers are visible in the report and reviewed in the PR. |
| **Markers** | Playwright: `test('…', { tag: ['@AC-71.2'] }, …)`. Vitest / JUnit: `// @covers AC-71.4, AC-71.5` on the line directly above the test. Markers on skipped / fixme / `@Disabled` tests don't count. |
| **Gate** | `npm run e2e:coverage -- --gate` (from `client/`, also part of `npm run verify`). Fails on a new gap, a stale baseline entry, or an unknown/retired ID. |
| **Baseline** | `client/e2e/catalog/baseline.json` lists gaps that existed when the catalogue was first imported. It may only shrink. |

## Deciding the level

A criterion is **`e2e`** if proving it needs any of:

- persistence that must survive reload or navigation;
- authentication or session behaviour (login, logout, expiry, cross-tab, account switch);
- ownership / visibility between users;
- real file upload, storage or download;
- a backend contract the UI depends on (validation messages, status codes, ordering, counts);
- a cross-module effect (e.g. Tags shared by Tasks and Notes).

- an error the real backend produces on demand — a concurrent edit gives `409`, an oversized body gives `413`, another user's resource gives `404`, invalid input gives `400` with its message. If you can cause it through the real API, test it for real: the faked version can silently drift from what the server actually returns.

Otherwise it is **`any`** — typically pure UI state, client-side races and ordering of responses, failures you'd have to fake (5xx, held, dropped or out-of-order responses), formatting, keyboard and accessibility details. Those are things a faked test can produce deterministically and a real backend can't.

When a criterion mixes both (e.g. "save errors are visible and recoverable; failed data is never reported as saved"), split the reasoning: if the user-visible promise depends on the server actually persisting or rejecting, it's `e2e`; if it's about how the UI reacts to a failure you have to inject, it's `any`. Flag borderline calls to the user instead of deciding silently — the user approves levels.

## Routine 1 — Story start (or "add #N to the catalogue")

1. Fetch the issue: `gh issue view <n> --json number,title,body`.
2. Run the extractor to get a draft:
   `gh issue view <n> --json number,title,body | node .agents/skills/e2e-coverage/scripts/extract-criteria.mjs > /tmp/<n>.yaml`
   It pulls the **Acceptance criteria** checklist and the sentences in **"Approved … policy"** sections that explicitly ask for tests. Read the issue yourself too: the extractor is a starting point, not the judge. Scope bullets, Definition-of-Done and "Decisions approved in planning" sections are not criteria — they shape how you write the tests, not what gets an ID.

   **Granularity** (IDs can't be renumbered, so get this right on import): one ID per checklist item; one ID per policy test sentence or list. Split a single item into two IDs **only when its parts need different levels** — e.g. a session-expiry list whose in-flight race must be faked becomes `AC-71.8` (session behaviour, `e2e`) and `AC-71.9` (in-flight race, `any`). Don't split for neatness.
3. Propose a `level` for every criterion using the rule above, with a one-line reason for anything borderline. Criteria that are themselves about tests ("component tests and at least one integrated create→detail browser flow pass") stay in the catalogue: give them the level of the strongest test they demand (a browser flow through the real app → `e2e`).
4. For a bug issue use `BUG-<n>.<k>` IDs; consider whether the bug is really a cross-feature flow that belongs in `journeys.yaml`.
5. **Show the user** the criteria with proposed levels (a compact table: ID · short text · level · reason) and wait for approval before writing or committing the YAML. Levels are a product judgement the user owns.
6. Write `client/e2e/catalog/stories/<n>.yaml`. Don't add new IDs to `baseline.json` — new work must be covered, not baselined. `--write-baseline` snapshots *every* current gap, so it is run once, for the initial import only; a story catalogued before that run must have its tests in the same change, or its IDs must be removed from the generated baseline by hand.

## UI scenario checklist

Required for every feature or bug fix that changes user-facing UI (root `AGENTS.md`, rule 9). The test list in the implementation plan says, for each item, which real Playwright test (`client/e2e/real/`) covers it, or why the item doesn't apply. Use the guards in the [testing-frontend skill](../testing-frontend/SKILL.md#ui-focus-and-accessibility-guards).

1. **Happy path** end to end against the real backend.
2. **Empty, loading and error states**, including an API failure. A faked spec in `client/e2e/mocked/` is fine for a failure the real backend can't produce (see [Deciding the level](#deciding-the-level)).
3. **Long and unusual content**: long titles, many items.
4. **Keyboard only**: every action works, with the exact focus target after each step (G4), and Escape closes only the top layer.
5. **Focus after a control disappears or is disabled**: focus never falls to the page body (G1).
6. **Stacked layers**: drawer, overlay, dialog and popup combinations (G3 layer matrix).
7. **Sizes**: widths 390, 768 and 1280, and heights 360, 600 and 900 (G2).
8. **Themes**: light and dark, with every new screen added to the axe spec, which checks contrast at rest and while each control is hovered and focused (#153).
9. **Unsaved changes**: the guard on navigation, sign-out and close.
10. **Reload, back/forward and deep link** keep the right state.
11. **Second tab**: session and data changes made in another tab.
12. **Exploratory look** in a real browser before the PR (see [Exploratory look](#exploratory-look-before-a-ui-pr)).

When a new guard lands (for example dialog placement, #152, or hover and focus contrast, #153), its issue adds it to this list.

## G9: test-design review

Before writing test code, put the proposed test list in the implementation plan, with the UI scenario checklist mapping above. A reviewer who did not write that list must check it against this checklist:

- Does it cover every [UI scenario checklist](#ui-scenario-checklist) item, or give a reason an item doesn't apply?
- Does it cover the combined states and interactions in the request?
- Are the keyboard focus targets exact and settled by the design or an existing assertion?
- Which behaviours require the real browser and backend rather than a mocked or unit test?
- For each known bug, is there a G7 `test.fail()` check linked to its issue, with setup that passes and only the final assertion failing?

Record the review findings and how each was resolved in the plan before implementation proceeds. This review is required (#136); no tooling enforces it. The UI guard mechanics are in the [testing-frontend skill](../testing-frontend/SKILL.md#ui-focus-and-accessibility-guards).

## Routine 2 — Implementing

For each criterion, write the test at its level and tag it:

- **`e2e`** → `client/e2e/real/<area>-<topic>.spec.ts`. Use the fixtures from `client/e2e/support/fixtures.ts` (`owner` = freshly registered user with session; `api` = seed helpers that call the real API). Seed through the API, never SQL, never test-only endpoints. Each test owns its user, so no cleanup and no shared state.
- **`any`** → whatever level proves it most cheaply and reliably: a Vitest test next to the component/hook, a Spring test, or a faked Playwright spec in `client/e2e/mocked/` for UI-level failure injection.
- A test may cover several IDs; a criterion may have several tests.
- If an `e2e` criterion genuinely can't be produced against the real stack (e.g. needs a crash mid-request), propose a `waiver` with the reason and cover it at a lower level — don't quietly tag a faked test to it.

Detailed conventions for the real and faked suites: `references/test-placement.md`.

## G8: task-scoped verification

Before calling a task done, run `npm run verify:task` from `client/` with `./start.sh` running from the repository root. The runner checks backend readiness first and stops on the first failed step. It runs `check:key-presses`, the full mocked suite, selected real specs, then changed or new mocked and real specs again with `--repeat-each=3`. It prints the real spec selection and reason before running that suite. The runner uses no retries and changes no timeouts.

Selection comes from `git diff --name-only origin/master...HEAD`, staged/unstaged changes, untracked files, and optional CLI spec names or paths. `client/src/note/**` selects `notes-*`; `client/src/task/**` selects `tasks-*`; layout and session paths select `responsive-shell`, `cross-tab-session`, and `shell-layer-matrix`; every `client/src/**` change also selects `a11y-axe`. A changed real spec selects itself. Other changed paths under `client/` and any `server/` change select the full real suite. A docs-only change with no CLI args selects no real spec and passes after readiness, the key-press check, and the mocked suite. If `client/` or `server/` files changed but no real spec was selected (for example, only a deleted spec), it fails and asks for spec names. The helper, axe, and focus rules are in the [testing-frontend skill](../testing-frontend/SKILL.md#ui-focus-and-accessibility-guards).

## Exploratory look before a UI PR

Automated tests only check what someone thought to write. Before opening a PR that changes user-facing UI, and after G8 passes:

1. With `./start.sh` running, open each new or changed screen in a real browser (the built-in browser pane is enough for the local app). Codex can't reach the local app from its sandbox, so Claude does this step.
2. Look at it at narrow, short and wide windows (390×800, 1280×360, 1280×900), in light and dark themes, using the keyboard only, and with stacked windows open. Watch for misplaced or clipped elements, jumps, faint text (including on hover and focus), and anything confusing. Take a screenshot of each screen.
3. Turn every finding into a real Playwright test when a guard can express it; otherwise file a GitHub issue with the screenshot. Don't leave a finding only in chat.
4. Summarise what you looked at and found in the PR description.

This step finds problems; it doesn't replace any automated test.

## Routine 3 — Story finish (before PR)

From `client/`:

1. `npm run e2e:coverage -- --gate` → must pass. Read the story's rows in the report.
2. `npm run test:e2e:real` (needs `./start.sh` running) and `npm run test:e2e`.
3. `playwright-real` is a **required check** on `master` (repository ruleset, #103), along with the other CI jobs, and runs with no retries. A red or flaky real test blocks the merge: fix it, don't retry it away.
4. Put a **Coverage** section in the PR description: the story's IDs with status (covered / waived) and the test file for each, plus any waiver reasons. Reviewers use it to check the mapping without reading every spec.
5. For a UI change, add a **UI scenarios** table: each [UI scenario checklist](#ui-scenario-checklist) item with its test file, or `n/a` and the reason, plus the [exploratory look](#exploratory-look-before-a-ui-pr) summary.

## Routine 4 — Bug fix

First check the issue's state and history (`gh issue view <n> --json state,closedAt`, linked PRs, `git log --grep '#<n>'`): a bug may already be fixed.

**Not fixed yet:**
1. Add `BUG-<n>.<k>` criteria to `stories/<n>.yaml` (or a journey) describing the behaviour that broke, with a level.
2. Write the failing test first, tagged with that ID (pairs with test-driven development), watch it fail, then fix.

**Already fixed** (a regression net is still wanted):
1. Catalogue the `BUG-<n>.<k>` criteria the same way.
2. Find the tests the fix shipped with and map each to the IDs it genuinely proves; tag them.
3. For each `e2e`-level ID with only faked or unit proof, add the missing real-backend test. It will pass on today's code — that's expected; its job is to fail if the bug comes back.
4. If the user's wording suggests the bug has reappeared, ask — that's a new regression and a new issue, with a failing test first.

Either way: if an existing criterion should have caught it but its test was faked or too shallow, say so — that usually means its level was wrong. Bugs that live between features (sign-out × unsaved edits × session) usually deserve a journey too.

## Routine 5 — Refresh after an issue changed

Re-run the extractor and diff against the committed YAML. Keep existing IDs and their text history in git; append new criteria with the next free number; mark removed ones `status: retired`. Show the diff to the user before committing.

## Answering "is X covered?"

Run `npm run e2e:coverage` (add `-- --format json` for scripting) and answer from the report, quoting the ID, its level, its status and the covering tests. If the gate isn't installed yet, search for the ID markers with grep and say the answer is unverified by the gate.

## Red flags

| Thought | Reality |
|---|---|
| "A faked test already covers this persistence criterion." | Faked tests can't prove persistence, ownership or sessions — that's the exact gap this system exists for. Level `e2e` needs `e2e/real/`. |
| "I'll renumber the IDs so they're tidy." | Never. Tests and history point at them. Append and retire. |
| "Add it to the baseline to get the gate green." | The baseline is only for the initial import. New gaps get a test or an approved waiver. |
| "I'll tag this test with a nearby ID, it's close enough." | A marker is a claim that the test proves the criterion. If it doesn't, the report lies. |
| "The extractor's output is the catalogue." | It's a draft. Read the issue and check nothing was missed or misread. |
| "I'll decide the levels and move on." | Propose them; the user approves. |
| "It's an error path, so a faked test is fine." | Only if the real backend can't produce it. A real 409/404/400 is cheap to cause and catches contract drift. |
| "Real e2e for everything to be safe." | ENG-001 keeps e2e a small suite of high-value workflows. Use the level rule. |
| "I'll build the harness while I'm here." | If #103 isn't merged, the framework is out of scope for a feature story. |
