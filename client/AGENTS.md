# Frontend Agent Guidelines (client/)

Vite-based single page application targeting **React 19** and **TailwindCSS v4**.

_Refer to the [Frontend Architecture Summary in ARCHITECTURE_OVERVIEW.md](../docs/ai/ARCHITECTURE_OVERVIEW.md#L310) for core frontend architecture standards._

## Core Tech Stack & Libraries

- **Routing:** `TanStack Router` (via `@tanstack/react-router` and `@tanstack/router-plugin/vite`).
- **Data Fetching & Server State:** `TanStack Query` (`@tanstack/react-query`) with query cache as the single source of truth for server state.
- **HTTP Client:** `Axios` (all API requests flow through module-owned clients).
- **Forms & Validation:** `React Hook Form` and `Zod`.
- **Rich Text Editing:** `TipTap` (`@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`).
- **Styling:** `TailwindCSS v4` and `shadcn/ui` with `style: "radix-vega"`, `baseColor: "zinc"`.
- **React Compiler:** Enabled via `@rolldown/plugin-babel` + `reactCompilerPreset()`.

## Commands

Run these from the `client/` directory:

```bash
npm install
npm run dev                             # dev server on http://localhost:5173
npx @tanstack/router-cli generate       # generate routing tree manually (run if tsc fails)
npm run build                           # tsc -b && vite build
npm run lint                            # ESLint
npm run format                          # prettier --write .
npm run format:check                    # prettier --check .
npm run typecheck                       # tsc -b (type check only)
```

> **ESLint accessibility rules:** This project uses `eslint-plugin-jsx-a11y-x`, which supports ESLint v10.
> Run the standard `npm install` command; no peer dependency override is needed.

## Conventions

- **Feature-Oriented Structure:** Mirrors backend domains (e.g., `features/task/`, `features/note/`). Each feature owns its components, routes, forms, API clients, types, and queries.
- **shadcn/ui Components:** Add via `npx shadcn@latest add <component>`. Do not modify files in `components/ui/` manually.
- **Utility:** Use `cn()` from `@/lib/utils` for conditional class composition. Use CVA for component variants.
- **Path Alias:** `@/` maps to `./src/` (configured in `vite.config.ts` and `tsconfig.json`).
- **Direct Named Imports for React:** Always import React features directly as named imports from `'react'`. Namespace imports (`import * as React`) are prohibited by ESLint. Always separate types with `import type` (e.g., `import { useState } from 'react'; import type { ReactNode } from 'react';`).
- **Named Exports Only:** Do not use `export default` in files under `src/`. Always use named exports. (Vite/ESlint/TS config files at the project root are exempt).
- **React Fast Refresh:** When a file exports both React components and hooks/constants/route configs, React Fast Refresh will emit a warning.
  - For TanStack Router routes, `react-refresh/only-export-components` is disabled via ESLint configuration.
  - For custom hooks/providers (like `theme-provider.tsx`), add `/* eslint-disable react-refresh/only-export-components */` at the top of the file.

## Testing Conventions

- **Vitest Unit/Integration Tests**: Run `npm run test` (which executes `vitest run`). Ensure all frontend component and hook tests are passing before committing.
- **Playwright E2E Tests**: Run `npm run test:e2e` (which executes `playwright test`).
- **REQUIRED SKILL:** Use the [testing-frontend skill](../.agents/skills/testing-frontend/SKILL.md) for mock route hooks, Playwright authentication mocks, resilient selectors, and the UI focus, geometry, layer, keyboard, transition, known-defect, and axe guards.
- **REQUIRED SKILL:** Use the [e2e-coverage skill](../.agents/skills/e2e-coverage/SKILL.md) for catalogue coverage, the [UI scenario checklist](../.agents/skills/e2e-coverage/SKILL.md#ui-scenario-checklist) every UI change must cover in real Playwright tests, the G9 test-design review, G8 `npm run verify:task` before calling a task done, and the exploratory look before a UI PR.
