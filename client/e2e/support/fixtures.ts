import { test as base } from '@playwright/test';
import { createApi } from './api';
import { registerUser } from './users';

export interface Owner {
  email: string;
  password: string;
}

/** Every test gets a freshly registered user; its session is attached to the browser context. */
export const test = base.extend<{ owner: Owner; api: ReturnType<typeof createApi> }>({
  owner: async ({ request, context }, provide) => {
    const { email, password, sessionCookie } = await registerUser(request);
    await context.addCookies([sessionCookie]);
    await provide({ email, password });
  },
  api: async ({ request, owner }, provide) => {
    void owner;
    await provide(createApi(request));
  },
});

export { expect } from '@playwright/test';
