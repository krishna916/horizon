import { createHash } from 'node:crypto';

export interface FileFixture {
  name: string;
  mimeType: string;
  buffer: Buffer;
  sha256Hex(): string;
}

function createFileFixture(name: string, mimeType: string, encodedContent: string): FileFixture {
  const buffer = Buffer.from(encodedContent, 'base64');
  return {
    name,
    mimeType,
    buffer,
    sha256Hex: () => createHash('sha256').update(buffer).digest('hex'),
  };
}

export const TEXT_FILE = createFileFixture(
  'notes-e2e.txt',
  'text/plain',
  Buffer.from('Notes attachment fixture: UTF-8 text.').toString('base64')
);

export const CSV_FILE = createFileFixture(
  'notes-e2e.csv',
  'text/csv',
  Buffer.from('name,value\nfirst,1\nsecond,2\n', 'utf8').toString('base64')
);

export const PNG_IMAGE = createFileFixture(
  'notes-e2e.png',
  'image/png',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
);

export const SECOND_PNG_IMAGE = createFileFixture(
  'notes-e2e-second.png',
  'image/png',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/5ncLrgAAAABJRU5ErkJggg=='
);
