# Issue #100 — Responsive shell and integrated mobile Notes evidence

## Scope and baseline

- Branch: `feature/100-responsive-shell`
- Baseline revision: `86389467a9de84028f2b88d0c3da8b503f9030d5`
- Baseline master reference: `18c1d263b3bede91a239eeccbb1c664d80ec446b`
- Fixture: fresh authenticated owner from `client/e2e/support/fixtures.ts`; synthetic Note text and a real TXT attachment upload.
- Browser: Chromium with 390×844 viewport, touch emulation for the mobile regression.
- The baseline browser run used the pinned revision, the real stack started with `./start.sh`, and `TZ=UTC`.
- Issue-body reconciliation: the extractor returned six numbered criteria (AC-100.1–6) and two unnumbered #79/#80 deferral sections. The issue body was last edited 2026-12-13, before design approval. The catalogue retains the approved design §5's regrouped AC-100.1–11 IDs and levels; the pre-approval extractor output was not used to change them.

## Baseline measurements

These are measurements from the Issue #100 pinned-baseline run. The 390px result independently reproduces the reported #99 256/134/0 layout: a 256px sidebar, 134px main viewport, and 0px filename column. It is this run's measurement, not a copied estimate.

| Viewport | Root font | Document client / scroll (body scroll) | Main client / scroll (left) | Sidebar bounds | Filename column client / scroll | Clipped visible descendants |
| -------- | --------- | -------------------------------------- | --------------------------- | -------------- | ------------------------------- | --------------------------- |
| 390×844  | 16px      | 390 / 390 (390)                        | 134 / 291 (256)             | 0–256          | 0 / 22                          | 2                           |
| 768×900  | 16px      | 768 / 768 (768)                        | 512 / 512 (256)             | 0–256          | 320 / 320                       | 0                           |
| 1024×900 | 16px      | 1024 / 1024 (1024)                     | 768 / 768 (256)             | 0–256          | 576 / 576                       | 0                           |
| 1440×900 | 18px      | 1440 / 1440 (1440)                     | 1152 / 1152 (288)           | 0–288          | 592 / 592                       | 0                           |

The mobile clipped descendants were **Archive** (x=388.8–493.1px) and **More actions for Issue 100 responsive geometry baseline** (x=501.1–533.1px); each reported two `div` clipping ancestors. All viewport samples had `devicePixelRatio: 1`. At 390px the main and header both begin at x=256px; the filename action button is only 2px wide even though its full accessible name is present. Download measured x=326–354px and Remove x=362–390px. The named Note title, editor, Back to Notes, Bold, Attach files, Preview, Download, and Remove controls were present, visible, enabled, focusable, and within measured main/viewport bounds (with the test's 0.5px rounding tolerance); the visible picker opened.

The meaningful mobile failures were `main.scrollWidth <= main.clientWidth` (291 ≤ 134 is false), positive filename-column width (0px), and no clipped visible descendants (2 were found). The document check passed at 390 ≤ 390, demonstrating why the root document metric alone was insufficient. The control-level reachability checks and visible picker assertion passed; they establish reachability, not successful Preview/Download/Remove activation in this geometry test. Existing #78 real attachment tests cover the file journey separately.

Baseline artifacts from the same real run: [390×844 geometry JSON](./2026-12-19-issue-100-evidence/baseline/issue-100-baseline-mobile-geometry.json), [768/1024/1440 geometry JSON](./2026-12-19-issue-100-evidence/baseline/issue-100-baseline-desktop-tablet-geometry.json), [editor screenshot](./2026-12-19-issue-100-evidence/baseline/issue-100-baseline-note-editor-390x844.png), and [Files screenshot](./2026-12-19-issue-100-evidence/baseline/issue-100-baseline-note-files-390x844.png). Screenshots were sanitized by masking the owner email and visually checked.

Initial focused suite results: real attachment spec **7 passed, 1 failed**. The one failure is the intended AC-100.2 baseline regression at the main scroll-host assertion (291 > 134); all existing #78 tests passed. Mocked attachment spec: **8/8 passed**.

Claude baseline commands:

```bash
# From the repository root: compare the pre-approval issue-body draft with the approved plan.
gh issue view 100 --json number,title,body | node .agents/skills/e2e-coverage/scripts/extract-criteria.mjs > /tmp/horizon-100-catalog.yaml

# From client/: attach 390×844 screenshots and geometry, capture 768/1024/1440 samples,
# and record the existing real attachment regressions from this spec.
npm run test:e2e:real -- e2e/real/notes-attachments.spec.ts

# From client/: record the initial deterministic attachment-failure regression results.
npm run test:e2e -- e2e/mocked/notes-attachments.spec.ts
```

The real regression attaches the viewport, document, main scroll host, sidebar, header, filename column, focused control bounds, clipping ancestors, and visible clipped descendants as JSON. It attaches sanitized mobile editor and Files screenshots in the same run. The filename action is measured after bringing each relevant control into view. The picker is opened through the visible **Attach files** control; if that control cannot be used, the helper seeds the real attachment through the existing authenticated API fixture so the remaining geometry can still be captured, while retaining the picker failure for the assertion.

## After implementation

- Final revision: PENDING
- Viewport and root font measurements: PENDING
- Document/main/sidebar/filename geometry at 390, 768, 1024, and 1440 CSS px: PENDING
- Sanitized after screenshots and artifact paths: PENDING
- Mobile toolbar, picker, filename, Download, Remove, preview, and Retry reachability: PENDING
- Difference from baseline: PENDING

## Browser and quality evidence

| Evidence                                    | Command/result                                                                                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline 390×844 real geometry regression   | Expected red: failed main scroll-host fit (291px content / 134px client), zero filename width, and two clipped descendants; document width, picker, and named-control reachability checks passed                       |
| Baseline 768/1024/1440 geometry sample      | Captured JSON satisfies the new invariants: document/main widths fit; filename columns are 320/576/592px; no clipped descendants. The untagged test now asserts these and control reachability; live rerun is pending. |
| Initial mocked and real Notes suite results | Real 7 passed / 1 expected AC-100.2 failure; mocked 8/8 passed                                                                                                                                                         |
| Real spec discovery                         | `npx playwright test --list -c playwright.real.config.ts e2e/real/notes-attachments.spec.ts` — PASS; 8 tests listed, not executed                                                                                      |
| Frontend typecheck                          | `npm run typecheck` — PASS                                                                                                                                                                                             |
| Frontend lint                               | `npm run lint` — PASS, four warnings in untouched files, zero errors                                                                                                                                                   |
| Formatting                                  | `npx prettier --check e2e/real/notes-attachments.spec.ts e2e/catalog/stories/100.yaml ../docs/superpowers/verification/2026-12-19-issue-100-responsive-shell.md` — PASS                                                |
| Coverage harness unit test                  | `npm run e2e:coverage:test` — PASS, 1 test                                                                                                                                                                             |
| Current coverage gate                       | `npm run e2e:coverage -- --gate` — expected incomplete: 167 covered, 0 waived, 9 gaps; AC-100.2 and AC-100.6 recognized, remaining Issue 100 criteria pending                                                          |
| Final local verification and coverage gate  | PENDING                                                                                                                                                                                                                |
| Hosted CI and SonarCloud on final revision  | PENDING                                                                                                                                                                                                                |

Do not report a physical-device or screen-reader test from these touch-emulated Chromium runs. Do not report native PDF rendering unless the run exercises the native renderer; record an explicit fallback if that is what the browser shows.

## Task 11 — Responsive shell and guard evidence

Claude reported the following browser and unit results for the Task 11a implementation:

- `client/e2e/real/responsive-shell.spec.ts`: **8/8 passed in three consecutive runs**. It proves `measures every shell band and preserves independent desktop and tablet preferences`, `supports touch and keyboard navigation, short-height scrolling, focus and transient dismissal`, `browses every destination from the rail and drawer and preserves canonical Notes and Task routes`, `preserves Task draft, focus, caret and scroll through 844/845 workspace transitions`, `keeps the real Task guard focused during resize, cancels then confirms drawer navigation, and cancels sign out without mutation`, `keeps the native Note guard in the top layer while an in-flight save blocks drawer navigation and resize`, `retains the same-owner Note draft through session reverify`, and `isolates layout preferences by real owner and removes the open drawer on expiry or owner change`.
- `client/e2e/real/tasks-detail.spec.ts` and `client/e2e/real/tasks-edit.spec.ts`: **4/4 passed**.
- Full mocked Playwright suite: **159 passed, 1 pre-existing conditional skip**. The responsive-shell logout test, `announces one effective logout failure and keeps retry available across layout and drawer changes`, passed.
- Full Vitest suite: **1425/1425 passed**.

Two Task guard defects were found and fixed during this work. First, making the Task overlay non-modal for every active guard caused the existing Task edit guard's **Keep editing** action to be blocked; non-modal behavior is now limited to the measured layout-transition handoff. Second, during that handoff, a pointer interaction with the guard's **Keep editing** action could be treated as an outside interaction by the Task overlay, request overlay-close navigation, and block again. The overlay now ignores outside interactions originating in an alertdialog. The regressions are `TaskSplitView.test.tsx` — `restores the Task detail and edit focus when keeping a draft after resizing into overlay` — and `TaskOverlay.test.tsx` — `does not dismiss through a Task draft guard during the modal handoff`.

## Prepared documentation text (A100-03)

Publication remains separate and requires owner authorization.

**ENG-002 frontend convention:** The application layer owns the shared authenticated responsive shell under `app/layout`. Keep one stable routed outlet and workspace scroll host across viewport changes. Use desktop, tablet, and mobile layout bands; persist only validated desktop and tablet layout choices in device-local storage scoped to the verified owner. Keep the mobile drawer transient, and keep route and feature state independent of shell layout. Features own only local responsive reflow and retain their established route, draft, guard, and mutation contracts.

**ADR-004 UI Foundations amendment:** Preserve the desktop-first principle while defining responsive shell modes at ≥1152 CSS px (expanded/compact/hidden), 768–1151 CSS px (compact/hidden), and ≤767 CSS px (hidden with a temporary drawer). Keep widths at 256 px for the expanded sidebar, 64 px for the compact rail, and a 280 px drawer capped to available viewport width. Persist only owner-scoped desktop and tablet choices locally; do not persist mobile drawer state. Keep feature-specific thresholds tied to measured workspace width, including the existing 845 px Tasks split/overlay threshold. Preserve stable routes, outlet state, keyboard access, focus safety, and the existing Notes direct-full-page exception. Do not introduce backend settings or feature lifecycle changes.
