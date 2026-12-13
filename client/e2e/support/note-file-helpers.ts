import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import type { createApi, NoteDetail } from './api';

export function uniqueTitle(label: string): string {
  return `${label} ${randomUUID()}`;
}

export function textDocument(text: string): Record<string, unknown> {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

export function imageFileIds(document: unknown): string[] {
  const found: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const node = value as Record<string, unknown>;
    if (node.type === 'image' && typeof node.attrs === 'object' && node.attrs !== null) {
      const fileId = (node.attrs as Record<string, unknown>).fileId;
      if (typeof fileId === 'string') found.push(fileId);
    }
    visit(node.content);
  };
  visit(document);
  return found;
}

export function instantNanoseconds(value: string): bigint {
  const match = /^(.*?)(?:\.(\d+))?Z$/.exec(value);
  if (!match) throw new Error(`Expected an ISO-8601 UTC instant, received ${value}`);
  const milliseconds = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(milliseconds)) throw new Error(`Invalid instant ${value}`);
  return BigInt(milliseconds) * 1_000_000n + BigInt((match[2] ?? '').padEnd(9, '0'));
}

export async function requireNote(
  api: ReturnType<typeof createApi>,
  id: number
): Promise<NoteDetail> {
  const result = await api.getNote(id);
  expect(result.status).toBe(200);
  if (!result.note) throw new Error(`Note ${id} was not returned`);
  return result.note;
}
