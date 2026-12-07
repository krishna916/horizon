const BASELINE_PATH = 'e2e/catalog/baseline.json';

/**
 * Ratchet gate: new gaps fail, baseline entries that are no longer gaps fail (the baseline
 * may only shrink), and markers pointing at unknown or retired IDs fail with file:line.
 */
export function evaluateGate({ statuses, markers, catalogIds, baseline }) {
  const failures = [];
  const baselined = new Set(baseline.gaps);
  const live = new Set(catalogIds);
  const byId = new Map(statuses.map((status) => [status.id, status]));

  for (const status of statuses) {
    if (status.status === 'gap' && !baselined.has(status.id)) {
      failures.push(
        `New coverage gap: ${status.id} (${status.level}) — add a real e2e test or a waiver`
      );
    }
  }

  for (const id of baseline.gaps) {
    if (byId.get(id)?.status !== 'gap') {
      failures.push(`Baseline is stale: remove ${id} from ${BASELINE_PATH}`);
    }
  }

  for (const marker of markers) {
    if (!live.has(marker.id)) {
      failures.push(`Unknown or retired ID ${marker.id} at ${marker.file}:${marker.line}`);
    }
  }

  return { ok: failures.length === 0, failures };
}
