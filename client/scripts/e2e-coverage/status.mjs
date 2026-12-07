/**
 * Computes coverage per live catalogue entry.
 * covered: e2e needs a real marker, any accepts either; waived: waiver plus a marker of
 * either kind; everything else is a gap. Retired entries and skipped markers are ignored.
 */
export function computeStatus(entries, markers) {
  const live = markers.filter((marker) => !marker.skipped);
  return entries
    .filter((entry) => !entry.retired)
    .map((entry) => {
      const mine = live.filter((marker) => marker.id === entry.id);
      const real = mine.filter((marker) => marker.kind === 'real');
      const other = mine.filter((marker) => marker.kind !== 'real');
      const waived = Boolean(entry.waiver);
      const effectiveLevel = waived ? 'any' : entry.level;
      let status = 'gap';
      if (waived && mine.length > 0) status = 'waived';
      else if (!waived && entry.level === 'e2e' && real.length > 0) status = 'covered';
      else if (!waived && entry.level === 'any' && mine.length > 0) status = 'covered';
      return {
        id: entry.id,
        level: entry.level,
        effectiveLevel,
        status,
        source: entry.source,
        real,
        other,
      };
    });
}
