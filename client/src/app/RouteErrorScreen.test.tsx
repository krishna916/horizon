import { fireEvent, render, screen } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import type { ErrorComponentProps } from '@tanstack/react-router';
import { afterEach, expect, test, vi } from 'vitest';
import { RouteErrorScreen } from '@/app/RouteErrorScreen';

const RAW_ERROR = 'Private render failure details';
const ERROR_DESCRIPTION =
  "Something went wrong. Changes on this page that weren't saved yet may be lost.";

function renderRouteError() {
  const error = new Error(RAW_ERROR);
  const rootRoute = createRootRoute({ component: Outlet });
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: () => (
      <main>
        <h1>Home</h1>
      </main>
    ),
  });
  const props: ErrorComponentProps = { error, reset: vi.fn() };
  const errorRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/error',
    component: () => <RouteErrorScreen {...props} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([homeRoute, errorRoute]),
    history: createMemoryHistory({ initialEntries: ['/error'] }),
  });
  render(<RouterProvider router={router} />);
  return { error, router };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// @covers BUG-171.3, BUG-171.4
test('renders the fixed recovery copy and actions without exposing the error', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { error } = renderRouteError();

  const heading = await screen.findByRole('heading', {
    name: "This page couldn't load",
    level: 1,
  });
  expect(heading).toBeInTheDocument();
  expect(heading).toHaveFocus();
  expect(screen.getByText(ERROR_DESCRIPTION, { exact: true })).toBeInTheDocument();
  const reload = screen.getByRole('button', { name: 'Reload page' });
  const goHome = screen.getByRole('button', { name: 'Go to Home' });
  expect(reload).toHaveAttribute('data-variant', 'default');
  expect(goHome).toHaveAttribute('data-variant', 'outline');
  expect(document.body).not.toHaveTextContent(RAW_ERROR);
  expect(consoleError).toHaveBeenCalledTimes(1);
  expect(consoleError).toHaveBeenCalledWith(error);
});

// @covers BUG-171.3
test('Reload page calls window.location.reload', async () => {
  renderRouteError();
  const reloadButton = await screen.findByRole('button', { name: 'Reload page' });
  const reload = vi.fn();
  const testWindow = Object.create(window) as Window;
  Object.defineProperty(testWindow, 'location', { value: { reload } });
  vi.stubGlobal('window', testWindow);

  fireEvent.click(reloadButton);

  expect(reload).toHaveBeenCalledTimes(1);
});

// @covers BUG-171.3
test('Go to Home navigates to the root route', async () => {
  const { router } = renderRouteError();

  fireEvent.click(await screen.findByRole('button', { name: 'Go to Home' }));

  expect(await screen.findByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  expect(router.state.location.pathname).toBe('/');
});

// @covers BUG-171.4
test('fills the viewport when rendered without the app shell', async () => {
  renderRouteError();

  const main = await screen.findByRole('main');
  expect(main).toHaveClass('w-full', 'min-h-dvh');
  expect(
    screen.queryByRole('complementary', { name: 'Navigation sidebar' })
  ).not.toBeInTheDocument();
});
