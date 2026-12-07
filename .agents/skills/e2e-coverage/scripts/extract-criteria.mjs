#!/usr/bin/env node
// Draft a catalogue story YAML from a GitHub issue.
// Usage: gh issue view <n> --json number,title,body | node extract-criteria.mjs [--date YYYY-MM-DD]
// Output is a DRAFT: levels are left as `TODO` for the agent to propose and the user to approve.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HEADING = /^#{1,6}\s+(.*)$/;
const CHECKBOX = /^\s*[-*]\s+\[[ xX]\]\s+(.*)$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
// A policy sentence counts only when it explicitly asks for tests.
const TEST_REQUEST = /^(test\b|tests?\s+(cover|must|should)|include (test|tests|test coverage)\b|add (frontend |backend )?tests?\b|verify\b.*\btests?\b)/i;

export function extractCriteria({ number, title, body }, { date } = {}) {
  const lines = (body ?? '').replace(/\r\n/g, '\n').split('\n');
  const isBug = /^\s*\[bug\]/i.test(title ?? '');
  const prefix = isBug ? 'BUG' : 'AC';
  const epic = /\*\*Parent epic:\*\*\s*#(\d+)/i.exec(body ?? '')?.[1];

  const criteria = [];
  let section = null; // 'ac' | 'policy' | null
  for (const line of lines) {
    const heading = HEADING.exec(line);
    if (heading) {
      const text = heading[1].trim();
      if (/^acceptance criteria\b/i.test(text)) section = 'ac';
      else if (/^approved\b.*\bpolicy\b/i.test(text)) section = 'policy';
      else section = null;
      continue;
    }
    if (section === 'ac') {
      const item = CHECKBOX.exec(line);
      if (item) criteria.push({ source: 'ac', text: clean(item[1]) });
    } else if (section === 'policy') {
      const bullet = BULLET.exec(line);
      if (!bullet) continue;
      const text = clean(bullet[1]);
      if (TEST_REQUEST.test(text)) criteria.push({ source: 'policy', text });
    }
  }

  return {
    issue: Number(number),
    title,
    epic: epic ? Number(epic) : undefined,
    snapshotAt: date ?? new Date().toISOString().slice(0, 10),
    criteria: criteria.map((c, i) => ({ id: `${prefix}-${number}.${i + 1}`, ...c })),
  };
}

function clean(text) {
  return text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

export function toYaml(story) {
  const out = [
    `issue: ${story.issue}`,
    `title: ${JSON.stringify(story.title)}`,
    ...(story.epic ? [`epic: ${story.epic}`] : []),
    `snapshotAt: ${story.snapshotAt}`,
  ];
  if (story.criteria.length === 0) {
    out.push('criteria: []  # nothing extracted — read the issue and add criteria by hand');
    return out.join('\n') + '\n';
  }
  out.push('criteria:');
  for (const c of story.criteria) {
    out.push(`  - id: ${c.id}`);
    if (c.source === 'policy') out.push('    source: policy');
    out.push(`    text: ${JSON.stringify(c.text)}`);
    out.push('    level: TODO  # e2e | any — propose, then get user approval');
  }
  return out.join('\n') + '\n';
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const dateIdx = process.argv.indexOf('--date');
  const date = dateIdx > -1 ? process.argv[dateIdx + 1] : undefined;
  const input = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(toYaml(extractCriteria(input, { date })));
}
