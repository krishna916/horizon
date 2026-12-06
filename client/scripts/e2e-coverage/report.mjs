function locations(markers) {
  return markers.map((marker) => `${marker.file}:${marker.line}`).join('<br>') || '—';
}

/** Renders the coverage matrix as Markdown, grouped by catalogue source file. */
export function renderMarkdown(statuses, { baseline = { gaps: [] } } = {}) {
  const baselined = new Set(baseline.gaps);
  const count = (state) => statuses.filter((status) => status.status === state).length;
  const gaps = statuses.filter((status) => status.status === 'gap');
  const baselinedGaps = gaps.filter((status) => baselined.has(status.id)).length;

  const lines = [
    '## E2E acceptance-criteria coverage',
    '',
    `${count('covered')} covered · ${count('waived')} waived · ${gaps.length} gaps (${baselinedGaps} baselined)`,
  ];

  const groups = new Map();
  for (const status of statuses) {
    if (!groups.has(status.source)) groups.set(status.source, []);
    groups.get(status.source).push(status);
  }

  for (const [source, group] of groups) {
    lines.push(
      '',
      `### ${source}`,
      '',
      '| ID | Level | Status | Real e2e | Other |',
      '| --- | --- | --- | --- | --- |'
    );
    for (const status of group) {
      const level =
        status.effectiveLevel === status.level
          ? status.level
          : `${status.level} → ${status.effectiveLevel}`;
      const state =
        status.status === 'gap' && baselined.has(status.id) ? 'gap (baselined)' : status.status;
      lines.push(
        `| ${status.id} | ${level} | ${state} | ${locations(status.real)} | ${locations(status.other)} |`
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
