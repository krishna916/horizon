const readinessUrl = 'http://localhost:8081/actuator/health/readiness';

/** Fails fast with an actionable message when the local backend stack is not running. */
export default async function globalSetup() {
  if (process.env.CI) return;
  try {
    const response = await fetch(readinessUrl, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`readiness returned HTTP ${response.status}`);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Horizon backend is not running on :8081 — start it with ./start.sh (${readinessUrl}: ${reason})`,
      { cause: error }
    );
  }
}
