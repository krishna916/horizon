import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Cookie } from '@playwright/test';

const runId =
  process.env.E2E_RUN_ID ?? `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
let sequence = 0;

export interface RegisteredUser {
  email: string;
  password: string;
  sessionCookie: Cookie;
}

/** Unique per run, worker process and call, so tests never share or reuse a user. */
export function nextEmail(label?: string): string {
  const workerIndex = process.env.TEST_WORKER_INDEX ?? '0';
  sequence += 1;
  const suffix = label ? `-${label.replace(/[^a-z0-9]/gi, '').toLowerCase()}` : '';
  return `e2e-${runId}-${workerIndex}-${sequence}${suffix}@horizon.test`;
}

/** Registers a fresh user through the public API and returns its session cookie. */
export async function registerUser(
  request: APIRequestContext,
  opts: { label?: string } = {}
): Promise<RegisteredUser> {
  const email = nextEmail(opts.label);
  const password = `Pw-${randomUUID()}`;
  const response = await request.post('/api/v1/auth/register', { data: { email, password } });
  if (response.status() !== 201) {
    throw new Error(
      `Registering ${email} failed: HTTP ${response.status()} ${await response.text()}`
    );
  }
  const { cookies } = await request.storageState();
  const sessionCookie = cookies.find((cookie) => cookie.name === 'SESSION');
  if (!sessionCookie) throw new Error(`Registering ${email} did not return a SESSION cookie`);
  return { email, password, sessionCookie };
}

/** Logs in through the public API and returns the SESSION cookie from the response. */
export async function loginUser(
  request: APIRequestContext,
  email: string,
  password: string
): Promise<Cookie> {
  const response = await request.post('/api/v1/auth/login', { data: { email, password } });
  if (response.status() !== 200) {
    throw new Error(
      `Logging in ${email} failed: HTTP ${response.status()} ${await response.text()}`
    );
  }
  const { cookies } = await request.storageState();
  const sessionCookie = cookies.find((cookie) => cookie.name === 'SESSION');
  if (!sessionCookie) throw new Error(`Logging in ${email} did not return a SESSION cookie`);
  return sessionCookie;
}
