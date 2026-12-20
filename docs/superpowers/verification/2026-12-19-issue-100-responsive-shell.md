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

- Prior E100-03 candidate evidence: at `7c4079f`, the full mocked suite had 159 passed + 1 pre-existing skip, the full real suite had 139 passed, and real responsive-shell + tasks-detail + tasks-edit passed 12/12 in three consecutive runs. At `1258ea4`, `npm run verify` exited 0 (Vitest 1428/1428), the full mocked suite had 159 passed + 1 pre-existing skip, and the same three real specs passed 12/12. The 47 geometry/browser attachments below were captured before E100-03 at `f96f708`; they are retained as the recorded measurements, not presented as a post-E100-03 capture.
- Viewport and root font measurements: 390×844 (touch emulation, DPR 1): root 16px / 1rem = 16px. 768×900 and 1024×900: root 16px. 1440×900: root 18px (the app's existing `index.css` rule above 1024px). Shell widths are fixed CSS px per D100-03, so they do not follow root font.
- Document/main/sidebar/drawer/filename geometry at 390, 768, 1024, and 1440 CSS px: | Viewport | Shell | Document client/scroll | Main client/scroll | Filename column | Clipped |
  |---|---|---|---|---|---|
  | 390×844 | no sidebar; header 390; drawer 280 when open | 390/390 | 390/390 | 222px | 0 |
  | 768×900 | tablet Compact rail 64 | 768/768 | 704/704 | 512px | 0 |
  | 1024×900 | tablet Compact rail 64 | 1024/1024 | 960/960 | 616px | 0 |
  | 1440×900 | desktop Expanded sidebar 256 | 1440/1440 | 1184/1184 | 592px | 0 |

Source: [./2026-12-19-issue-100-evidence/after/issue-100-after-mobile-geometry.json](./2026-12-19-issue-100-evidence/after/issue-100-after-mobile-geometry.json), [./2026-12-19-issue-100-evidence/after/issue-100-after-desktop-tablet-geometry.json](./2026-12-19-issue-100-evidence/after/issue-100-after-desktop-tablet-geometry.json), [./2026-12-19-issue-100-evidence/after/responsive-shell-geometry.json](./2026-12-19-issue-100-evidence/after/responsive-shell-geometry.json).

- Sanitized after screenshots and repository paths: All 47 attachments from the pre-E100-03 real run are in [`after/`](./2026-12-19-issue-100-evidence/after/). Key screenshots: [note files 390×844](./2026-12-19-issue-100-evidence/after/issue-100-after-note-files-390x844.png), [note editor 390×844](./2026-12-19-issue-100-evidence/after/issue-100-after-note-editor-390x844.png), [mobile drawer](./2026-12-19-issue-100-evidence/after/responsive-shell-mobile-drawer.png), [mobile touch drawer](./2026-12-19-issue-100-evidence/after/responsive-shell-mobile-touch-drawer.png), [desktop](./2026-12-19-issue-100-evidence/after/responsive-shell-desktop.png), [PDF fallback 390](./2026-12-19-issue-100-evidence/after/issue-100-after-mobile-preview-pdf.png), plus 768/1024/1440 editor and Files captures. The profile email is masked in screenshots; fixtures are synthetic test owners.
- Mobile toolbar, picker, filename, Download, Remove, preview, and Retry reachability: `npm run test:e2e:real -- e2e/real/notes-attachments.spec.ts e2e/real/responsive-shell.spec.ts e2e/real/notes-attachment-previews.spec.ts` — 22/22 passed. Picker opened and focused; Download/Remove/preview, removal dialog, link popover and all five download-only modals within bounds; Retry not applicable on the success path (failure Retry covered in the mocked suite).
- Difference from baseline: At 390×844 the baseline had a 256px sidebar, main client 134 / scroll 291 (horizontal overflow in the scroll host), filename column 0px and 2 clipped controls. After: no in-flow sidebar, main 390/390, filename column 222px, 0 clipped controls. Document width was already 390 in both (PC-1: it hid the defect). Main still scrolls vertically (scrollHeight 898 > clientHeight 787), which is intended. At 768/1024 the workspace grew by 192px (Compact rail replaces the 256px sidebar); at 1440 the sidebar is 256px instead of the baseline's rem-derived 288px.

## Browser and quality evidence

| Evidence                                    | Command/result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Baseline 390×844 real geometry regression   | Expected red: failed main scroll-host fit (291px content / 134px client), zero filename width, and two clipped descendants; document width, picker, and named-control reachability checks passed                                                                                                                                                                                                                                                                                                    |
| Baseline 768/1024/1440 geometry sample      | Baseline JSON records filename columns 320/576/592px; the after-capture records 512/616/592px. Both samples fit document/main widths with no clipped descendants; the after-capture test passed.                                                                                                                                                                                                                                                                                                    |
| Initial mocked and real Notes suite results | Real 7 passed / 1 expected AC-100.2 failure; mocked 8/8 passed                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Real spec discovery                         | `npx playwright test --list -c playwright.real.config.ts e2e/real/notes-attachments.spec.ts` — PASS; 8 tests listed, not executed                                                                                                                                                                                                                                                                                                                                                                   |
| Frontend typecheck                          | `npm run typecheck` — PASS                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Frontend lint                               | `npm run lint` — PASS, four warnings in untouched files, zero errors                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Formatting                                  | `npx prettier --check e2e/real/notes-attachments.spec.ts e2e/catalog/stories/100.yaml ../docs/superpowers/verification/2026-12-19-issue-100-responsive-shell.md` — PASS                                                                                                                                                                                                                                                                                                                             |
| Coverage harness unit test                  | `npm run e2e:coverage:test` — PASS, 1 test                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Current coverage gate                       | `npm run e2e:coverage -- --gate` — **176 covered, 0 waived, 0 gaps, 0 baselined**; AC-100.1–11 and all existing catalogue rows covered                                                                                                                                                                                                                                                                                                                                                              |
| Task 12 offline verification                | `npm run typecheck` PASS; `npm run lint` PASS (4 existing warnings in untouched files); Prettier PASS on the three real specs and this report; real Playwright `--list` PASS, 22 tests across 3 specs; `git diff --check` PASS; `baseline.json` unchanged                                                                                                                                                                                                                                           |
| Previous full verification (pre-E100-03)    | At `f96f708`: `npm run verify` exit 0 (Vitest 1425/1425, build OK, lint 0 errors / 4 existing warnings); coverage 176 covered / 0 waived / 0 gaps; mocked Playwright 159 passed / 1 pre-existing conditional skip; real Playwright 139 passed; backend `TZ=UTC ./mvnw test` 794 tests / 0 failures / 0 errors / 1 skipped. These results are not evidence for the E100-03 candidate.                                                                                                                |
| E100-03 offline verification                | RED: 4 intended regression failures. Follow-up RED: focus-retention assertion, then outside-focus Escape assertion failed before their respective fixes. GREEN: focused tests 34/34; full Vitest 120 files / 1428 tests passed; typecheck passed; lint passed with 4 existing warnings; Prettier passed; coverage gate 176 covered / 0 waived / 0 gaps; coverage harness 1/1; real-spec discovery listed 8 tests; `git diff --check` passed.                                                        |
| E100-03 browser verification                | At `7c4079f`: full mocked 159 passed + 1 pre-existing skip; full real 139 passed; responsive-shell + tasks-detail + tasks-edit 12/12 in three consecutive runs. At `1258ea4`: full mocked 159 passed + 1 pre-existing skip; the three real specs 12/12.                                                                                                                                                                                                                                             |
| Hosted CI and SonarCloud on final revision  | Last code commit `473fe55` (later commits only change this report): hosted CI [run 50598555179](https://github.com/krishna916/horizon/actions/runs/50598555179) succeeded on all five jobs (frontend, backend, playwright, playwright-real, sonarcloud). The SonarCloud quality gate passed with 96.0% coverage on new code and 0% duplication. Its 7 remaining code smells were accepted by the owner and explained on the PR. The earlier head `1258ea4` also passed hosted CI (run 50568922519). |

Do not report a physical-device or screen-reader test from these touch-emulated Chromium runs. Do not report native PDF rendering unless the run exercises the native renderer; record an explicit fallback if that is what the browser shows.

Claude browser rerun commands, from `client/`:

```bash
npm run test:e2e
npm run test:e2e:real -- e2e/real/responsive-shell.spec.ts e2e/real/tasks-detail.spec.ts e2e/real/tasks-edit.spec.ts
```

## Task 11 — Responsive shell and guard evidence

Claude reported the following browser and unit results for E100-03 candidates `7c4079f` and `1258ea4`:

- `client/e2e/real/responsive-shell.spec.ts`: **8/8 passed in three consecutive runs**. It proves `measures every shell band and preserves independent desktop and tablet preferences`, `supports touch and keyboard navigation, short-height scrolling, focus and transient dismissal`, `browses every destination from the rail and drawer and preserves canonical Notes and Task routes`, `preserves Task draft, focus, caret and scroll through 844/845 workspace transitions`, `keeps the real Task guard focused during resize, cancels then confirms drawer navigation, and cancels sign out without mutation`, `keeps the native Note guard in the top layer while an in-flight save blocks drawer navigation and resize`, `retains the same-owner Note draft through session reverify`, and `isolates layout preferences by real owner and removes the open drawer on expiry or owner change`.
- `client/e2e/real/tasks-detail.spec.ts` and `client/e2e/real/tasks-edit.spec.ts`: **4/4 passed**.
- Full mocked Playwright suite: **159 passed, 1 pre-existing conditional skip**. The responsive-shell logout test, `announces one effective logout failure and keeps retry available across layout and drawer changes`, passed.
- Full Vitest suite: **1425/1425 passed**.

For E100-03, `npm run verify` passed on `1258ea4` (Vitest **1428/1428**); full mocked Playwright passed **159 + 1 pre-existing skip**; responsive-shell + tasks-detail + tasks-edit passed **12/12**. At `7c4079f`, the full real suite passed **139** and the same three real specs passed **12/12 in three consecutive runs**. Offline typecheck, lint (four existing warnings, no errors), Prettier, coverage gate (**176 covered, 0 waived, 0 gaps**), coverage harness (1/1), and real-spec discovery also passed. These are pre-E100-04 results.

Two Task guard defects were found and fixed during Task 11a. First, making the Task overlay non-modal for every active guard caused the existing Task edit guard's **Keep editing** action to be blocked; non-modal behavior was limited to the measured layout-transition handoff. Second, during that handoff, a pointer interaction with the guard's **Keep editing** action could be treated as an outside interaction by the Task overlay, request overlay-close navigation, and block again.

E100-03 adds an owner-approved fix batch: the non-modal Task overlay now suppresses Escape and outside dismissal during the guard handoff; the guard handles Escape as **Keep editing**. When the non-modal overlay receives a pointerdown outside itself, it prevents the native focus change and restores focus inside the open alertdialog if needed. Its top-layer Escape handler delegates to the guard's de-duplicated **Keep editing** action, including when focus is outside the dialog. The Vitest regression simulates the pointerdown focus fallback and a body-target Escape; the real browser test asserts focus remains in the guard after the backdrop click. Modality changes restore the prior edited field and caret without remembering a closing guard button as the opener. The snapshot remains available while the guard owns focus. Same-owner session verification retains the last verified layout; owner changes and expiry still hide it. Drawer mode selection restores focus to the selected in-flow mode button when the header trigger disappears. The alertdialog test targets only `[role="alertdialog"][data-state="open"]` during the non-modal handoff. The shell sidebar and its inner navigation now have distinct landmark names.

New Vitest regressions are `TaskSplitView.test.tsx` — `keeps a resized Task overlay open when dismissing the guard backdrop and Escape keeps editing`; the existing `restores the Task detail and edit focus when keeping a draft after resizing into overlay` now checks the caret; `useShellLayout.test.tsx` — `keeps the last verified tablet mode during same-owner verification and hides on owner change or expiry`; and `AppNavigationDrawer.test.tsx` — `restores focus to the selected in-flow mode control when drawer mode selection removes its trigger`. The real `responsive-shell.spec.ts` guard/resize assertions passed 12/12 on `1258ea4`; the E100-04 drawer-open transition check is covered in the E100-04/05/06 verification below.

### E100-04, E100-05 and E100-06 verification

- **Commits:** `a27e42e` (E100-06, the toolbar fix for #131), `577af9e` (E100-04 CodeRabbit batch and E100-05 review remediation R1–R5) and `473fe55` (SonarCloud S6481, no behaviour change). The remediation plan is [2026-12-20-pr-133-review-remediation.md](../plans/2026-12-20-pr-133-review-remediation.md).
- **Real browser at `577af9e`:**
  - responsive-shell + notes-attachments + tasks-detail + tasks-edit: **84/84 with `--repeat-each=3`**;
  - full real suite: **144 passed**.
- **Mocked at `577af9e`:** full suite **159 passed + 1 pre-existing conditional skip**.
- **Coverage gate:** **176 covered, 0 waived, 0 gaps**.
- **Vitest:** `npm run verify` passed 1446/1446 in 3 of 4 full runs plus 5 runs of `src/note` + `src/components`. One full run failed `NoteImageEditor.test.tsx` › "lets Escape cancel" (focus landed in the editor). That test and its focus path are unchanged on this branch; it is tracked as #135.
- **At `473fe55`:**
  - `npm run verify`: Vitest 1446/1446, lint 0 errors / 4 existing warnings;
  - mocked responsive-shell + task-detail: 4/4;
  - real responsive-shell: 12/12;
  - hosted CI {CI}: all five jobs green.
- **Defects found and fixed by the new browser tests** (from red runs, not jsdom):
  - in-flow sidebar sections overlapped at 1280×360;
  - absolutely positioned sr-only rail labels extended the document to 600px in a 360px viewport (the aside is now the containing block);
  - a Task overlay created by a resize became modal over the open navigation drawer and hid it (the overlay now stays non-modal until the drawer closes, and Escape closes the drawer first);
  - table toolbar commands stayed disabled inside a table, and Bold stayed `aria-pressed="false"` (#131).
- **New real tests:**
  - short-height sidebar reachability at 1280×360 (Expanded and Compact) and 1024×360 (Compact);
  - keyboard mode-change focus on desktop and tablet;
  - drawer-open Task workspace crossing 845→844;
  - 390×844 reachability of every toolbar command, including table commands.
- **Not recaptured:** the 47 `after/` attachments are still the `f96f708` capture; they were not re-run for E100-04/05/06.

### E100-07 verification (Sol re-review F133-07..09)

- **F133-07:** the write-failure preference merge.
  - **RED:** with writes failing and reads working, both band orders (desktop→tablet→desktop and the reverse) lost the first band's unsaved choice, and the recovery case lost the desktop preference.
  - **Fix:** `writeSidebarPreferences` now reports success, and the hook keeps this owner's unsaved band choices when merging with storage.
  - **GREEN:** `useShellLayout.test.tsx` 20/20; full Vitest 1451/1451.
- **F133-08:** the existing real `@AC-100.2` link-popup/drawer test is extended to cover:
  - the popup is non-modal;
  - focus stays inside the drawer while it is open;
  - closing with Close and with Escape returns focus to "Open navigation", not the link input;
  - the editor text, bold text and URL are unchanged, and no guard dialog appears.
- **Browser:** real notes-attachments + responsive-shell passed 72/72 with `--repeat-each=3`; the full mocked suite passed 159 plus 1 pre-existing skip.
- **Coverage gate:** 176 covered, 0 waived, 0 gaps.
- **F133-09:** see #135 below.

## Catalogue review and transferred mobile journeys

The offline coverage gate reports **176 covered, 0 waived, 0 gaps, and 0 baselined** across the full catalogue. It reports no unknown IDs. The Issue #100 row mapping is:

| ID        | Level | Covering file(s)                                                                                                        | Status                                                                                                                                       |
| --------- | ----- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-100.1  | any   | `e2e/real/responsive-shell.spec.ts`; `e2e/real/notes-attachments.spec.ts`                                               | Baseline and after geometry artifacts recorded (`f96f708`); desktop/tablet Notes geometry test carries `@AC-100.1`; passed at `577af9e`      |
| AC-100.2  | any   | `e2e/real/notes-attachments.spec.ts`; `e2e/real/responsive-shell.spec.ts`; `e2e/mocked/notes-attachments.spec.ts`       | 390px geometry, first-file journeys and full toolbar reachability passed at `577af9e` (3 consecutive runs)                                   |
| AC-100.3  | e2e   | `e2e/real/notes-attachments.spec.ts`                                                                                    | Covered by real first-file create/download/versioned-detach flow                                                                             |
| AC-100.4  | any   | `e2e/mocked/notes-attachments.spec.ts`; `src/note/attachments/NoteFilesSection.test.tsx`                                | Covered by mocked recovery/focus tests and component tests                                                                                   |
| AC-100.5  | e2e   | `e2e/real/responsive-shell.spec.ts`                                                                                     | Covered by real navigation, session, logout and guard tests                                                                                  |
| AC-100.6  | any   | `e2e/real/responsive-shell.spec.ts`; `e2e/mocked/responsive-shell.spec.ts`; shell, drawer, and Task split Vitest suites | Short-height, keyboard mode-change, drawer/overlay and guard checks passed at `577af9e` (3 consecutive runs) and `473fe55`                   |
| AC-100.7  | e2e   | `e2e/real/responsive-shell.spec.ts`                                                                                     | Met: hosted CI [run 50598555179](https://github.com/krishna916/horizon/actions/runs/50598555179) succeeded on the last code commit `473fe55` |
| AC-100.8  | e2e   | `e2e/real/notes-inline-images.spec.ts`                                                                                  | Covered by real first-inline-image create/reload/removal journey                                                                             |
| AC-100.9  | any   | `e2e/mocked/notes-inline-images.spec.ts`                                                                                | Covered by mocked progress, failure, retry and mobile interaction tests                                                                      |
| AC-100.10 | e2e   | `e2e/real/notes-attachment-previews.spec.ts`                                                                            | Covered by real integrated previews and original-download flows                                                                              |
| AC-100.11 | any   | `e2e/mocked/notes-attachment-previews.spec.ts`                                                                          | Covered by mocked loading, failure/retry, close, focus and long-name tests                                                                   |

The gate also confirms that all existing Issue #78, #79, #80 and older catalogue criteria remain covered. The baseline file is unchanged. There are no new skipped tests or waivers. The one pre-existing conditional skip is the headed Google Chrome native-PDF proof in `e2e/mocked/notes-attachment-previews.spec.ts`; the default headless project intentionally does not claim native PDF evidence.

Transferred journeys retained:

| Source                  | Integrated mobile proof                                                                                                                                                                                                                                      | Prior Claude result                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| #78 Files               | `notes-attachments.spec.ts` — `390px first-file note preserves bytes and versioned detach`; the real flow uploads before title/body, compares original bytes, reloads persisted counts, and cancels/confirms versioned detach.                               | Real notes-attachments spec 11/11 twice; mocked suite included in the later full-suite run.      |
| #79 Inline images       | `notes-inline-images.spec.ts` — `390px first inline image creates note and survives reload until confirmed removal`; mock coverage includes progress, failure, uncertainty, retry, focus, and removal.                                                       | Real 4/4 twice; mocked inline-image spec 22/22 three consecutive runs.                           |
| #80 Attachment previews | `notes-attachment-previews.spec.ts` — `owned previews render actual formats and preserve editor context` plus `originals download unchanged through row and modal`; covers mobile previewable and download-only fixtures and preserves 768/1440 theme cases. | Real preview spec 3/3 twice; full mocked run passed, with the one pre-existing conditional skip. |

## Decisions and known out-of-scope findings

- **E100-01:** Only the affected mocked Task viewport widths were retargeted to preserve the prior workspace condition under the 64px tablet rail: 1100→900 for overlay checks and 1133→909 for the exact 845px split assertion. Existing assertions and other setup were retained.
- **E100-02 / #131:** The Bold toolbar button stayed `aria-pressed="false"` after applying Bold; this predates #100. It was first ruled out of scope, then fixed in this PR under E100-06 (below).
- **E100-03:** The owner approved the independent-review fixes B1–B5, A1–A2, and landmark names on 2026-12-20. The recorded `7c4079f` and `1258ea4` browser results are listed above. AC-100.7 stays open until hosted CI succeeds on the final PR SHA.
- **E100-04:** Owner approved the CodeRabbit fix batch on 2026-12-20. It shipped in `577af9e`, verified above.
- **E100-05:** Owner approved the remediation plan for the independent review F133-01..06 (RD-1 to RD-5) on 2026-12-20. R1–R5 shipped in `577af9e`; this report update is R6.
- **E100-06:** Owner approved fixing #131 inside #100 on 2026-12-20, because the RD-4 table-command reachability check depended on it. It amends E100-02 and shipped in `a27e42e` ("Fixes #131").
- **#134:** App-wide light-theme `--ring` contrast below 3:1 and the missing named z-index scale were deferred to #134.
- **#135:** The flaky `NoteImageEditor` Escape-cancel focus test is tracked in #135. **Baseline attribution (F133-09, 2026-12-20):** a bounded comparison ran with the same dependencies in temporary detached worktrees, removed afterwards. The set was fixed in advance: 5 full `npx vitest run` passes and 20 runs of `src/note/images/NoteImageEditor.test.tsx` alone, on each revision.
  - **Planning baseline `8638946`, before any #100 code:** full runs 4 passed and 1 failed, the failure being this exact test, "leaves the document intact after a definite server failure and lets Escape cancel"; the file alone passed 20/20.
  - **Candidate `0877c67`:** full runs 5/5 passed; the file alone passed 19/20 (1 failure).
  - **Conclusion:** the same test fails intermittently on the baseline, so the flake predates this PR. Codex was running unit tests on the same machine during the comparison, so machine load was not controlled.
  - **No change to the test:** no test was skipped and no timeout was raised; the expected focus assertion is unchanged.
- **#132:** The pre-existing mocked Mermaid pointer-focus test is flaky on the untouched baseline (2 failures in 4 runs). It was not changed for #100 and remains out of scope.
- The 390×844 Chromium run uses touch emulation, not a physical device or screen reader. Its PDF presentation is `existing-browser-fallback`; native PDF rendering is not claimed. Hosted CI [run 50598555179](https://github.com/krishna916/horizon/actions/runs/50598555179) and SonarCloud passed on the last code commit `473fe55`.
- The prepared ENG-002 frontend convention and ADR-004 amendment are retained in **Prepared documentation text (A100-03)** below. Neither ENG-002 copy was edited.

## After-capture instructions

Run from `client/` on the final candidate with the real stack available:

```bash
npm run test:e2e:real -- e2e/real/notes-attachments.spec.ts e2e/real/responsive-shell.spec.ts e2e/real/notes-attachment-previews.spec.ts
```

Playwright writes the JSON and PNG attachments under `client/test-results/**/attachments/`. Copy these Issue #100 attachments into `docs/superpowers/verification/2026-12-19-issue-100-evidence/after/`:

- `issue-100-after-mobile-geometry.json`, `issue-100-after-note-editor-390x844.png`, and `issue-100-after-note-files-390x844.png`.
- `issue-100-after-desktop-tablet-geometry.json` and the `issue-100-after-note-editor-{768,1024,1440}x900.png` / `issue-100-after-note-files-{768,1024,1440}x900.png` screenshots.
- `responsive-shell-geometry.json`, `responsive-shell-mobile.png`, `responsive-shell-desktop.png`, `responsive-shell-mobile-drawer.png`, `responsive-shell-desktop-drawer.png`, and `responsive-shell-mobile-touch-drawer.{json,png}`.
- `issue-100-mobile-link-popover-geometry.json`, `issue-100-after-mobile-preview-*`, `issue-100-after-mobile-download-to-open-*`, and the existing light/dark `preview-{768,1440}-{light,dark}-*` attachments.
- `issue-100-mobile-pdf-presentation.json`, `issue-100-mobile-removal-dialog-geometry.json`, `issue-100-mobile-removal-dialog-390x844.png`, `issue-100-mobile-notes-card-list-geometry.json`, `issue-100-mobile-notes-list-390x844.png`, and `issue-100-mobile-toolbar-state-after-bold.json`.
- Playwright attachment names `issue-100-mobile-preview-{image,pdf,markdown,mermaid}` (copied into `after/` as matching `.json` files; the source attachment names have no extension).

The after-geometry JSON records actual viewport and color scheme, root font/rem pixels, document and main client/scroll dimensions and positions, sidebar/drawer bounds, filename width, visible and clipped controls, and local versus document scroll. It does not substitute these measurements with CSS class assertions.

## Prepared documentation text (A100-03)

Publication remains separate and requires owner authorization.

**ENG-002 frontend convention:** The application layer owns the shared authenticated responsive shell under `app/layout`. Keep one stable routed outlet and workspace scroll host across viewport changes. Use desktop, tablet, and mobile layout bands; persist only validated desktop and tablet layout choices in device-local storage scoped to the verified owner. Keep the mobile drawer transient, and keep route and feature state independent of shell layout. Features own only local responsive reflow and retain their established route, draft, guard, and mutation contracts.

**ADR-004 UI Foundations amendment:** Preserve the desktop-first principle while defining responsive shell modes at ≥1152 CSS px (expanded/compact/hidden), 768–1151 CSS px (compact/hidden), and ≤767 CSS px (hidden with a temporary drawer). Keep widths at 256 px for the expanded sidebar, 64 px for the compact rail, and a 280 px drawer capped to available viewport width. Persist only owner-scoped desktop and tablet choices locally; do not persist mobile drawer state. Keep feature-specific thresholds tied to measured workspace width, including the existing 845 px Tasks split/overlay threshold. Preserve stable routes, outlet state, keyboard access, focus safety, and the existing Notes direct-full-page exception. Do not introduce backend settings or feature lifecycle changes.
