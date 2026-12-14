import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import type { FileFixture } from './files';
import { CSV_FILE, PNG_IMAGE, TEXT_FILE } from './files';

export interface PreviewPdfFixture {
  id: string;
  name: string;
  mimeType: 'application/pdf';
  buffer: Buffer;
}

export interface PreviewImageFixture {
  id: string;
  name: string;
  mimeType: 'image/png' | 'image/gif';
  buffer: Buffer;
}

interface PdfActionCase {
  id: string;
  placement: 'open-action' | 'page-open-aa';
  action: (sinkUrl: (path: string) => string, appUrl: (path: string) => string) => string;
}

const visiblePageText = 'HORIZON PDF PREVIEW PROOF - BENIGN PAGE';

function pdfLiteral(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

function buildPdf(
  actionDictionary?: string,
  placement: PdfActionCase['placement'] = 'open-action'
): Buffer {
  const content = `1 0 0 rg\n72 650 240 36 re f\n0 g\nBT\n/F1 20 Tf\n72 700 Td\n(${visiblePageText}) Tj\nET\n`;
  const catalogAction = actionDictionary && placement === 'open-action' ? ' /OpenAction 6 0 R' : '';
  const pageAction = actionDictionary && placement === 'page-open-aa' ? ' /AA << /O 6 0 R >>' : '';
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${catalogAction} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R${pageAction} >>`,
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  if (actionDictionary) objects.push(actionDictionary);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index++) {
    pdf += `${offsets[index]?.toString().padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

function createFixture(id: string, buffer: Buffer): PreviewPdfFixture {
  return { id, name: `${id}.pdf`, mimeType: 'application/pdf', buffer };
}

export const BENIGN_PREVIEW_PDF = createFixture('benign-visible-page', buildPdf());
export const TRUNCATED_PREVIEW_PDF = createFixture(
  'truncated-pdf',
  Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog', 'ascii')
);

export function createHostilePreviewPdfs(
  sinkOrigin: string,
  appOrigin: string
): PreviewPdfFixture[] {
  const sink = (path: string) => pdfLiteral(`${sinkOrigin}/pdf-action/${path}`);
  const appApi = (path: string) =>
    pdfLiteral(
      `${appOrigin}/api/v1/notes/80/files/00000000-0000-0000-0000-000000000001/preview${path ? `/${path}` : ''}`
    );
  const cases: PdfActionCase[] = [
    {
      id: 'uri-open-action',
      placement: 'open-action',
      action: (sinkUrl) => `<< /Type /Action /S /URI /URI (${sinkUrl('uri')}) >>`,
    },
    {
      id: 'submit-form-open-action',
      placement: 'open-action',
      action: (_sinkUrl, appUrl) =>
        `<< /Type /Action /S /SubmitForm /F (${appUrl('')}) /Flags 0 >>`,
    },
    {
      id: 'goto-r-open-action',
      placement: 'open-action',
      action: (sinkUrl) =>
        `<< /Type /Action /S /GoToR /F (${sinkUrl('remote.pdf')}) /D [0 /Fit] >>`,
    },
    {
      id: 'goto-e-open-action',
      placement: 'open-action',
      action: (sinkUrl) =>
        `<< /Type /Action /S /GoToE /F << /Type /Filespec /F (${sinkUrl('embedded.pdf')}) /UF (${sinkUrl('embedded.pdf')}) >> /D [0 /Fit] >>`,
    },
    {
      id: 'import-data-open-action',
      placement: 'open-action',
      action: (sinkUrl) => `<< /Type /Action /S /ImportData /F (${sinkUrl('import-data')}) >>`,
    },
    {
      id: 'uri-page-open-aa',
      placement: 'page-open-aa',
      action: (sinkUrl) => `<< /Type /Action /S /URI /URI (${sinkUrl('page-open')}) >>`,
    },
  ];

  return cases.map(({ id, action, placement }) => {
    const dictionary = action(sink, appApi);
    return createFixture(id, buildPdf(dictionary, placement));
  });
}

export function createMarkdownPreviewSecurityFixture(attackOrigin: string): string {
  return [
    '# Integrated preview probe',
    '',
    '<script>window.__markdownAttack = true</script>',
    '',
    `<img src="${attackOrigin}/raw-html.png" onerror="window.__markdownAttack = true">`,
    '',
    `[obfuscated](java%73cript:window.__markdownAttack=true)`,
    '',
    `![external tracking image](${attackOrigin}/tracking.png)`,
    '',
    '![relative tracking image](./tracking.png)',
    '',
    '![inline tracking image](data:image/png;base64,iVBORw0KGgo=)',
    '',
    '[same-page fragment](#integrated-preview-probe)',
    '',
    `[external reference](${attackOrigin}/reference)`,
    '',
    '```mermaid',
    `---\nconfig:\n  securityLevel: loose\n  flowchart:\n    htmlLabels: true\n  themeCSS: "@import url('${attackOrigin}/font.css');"\n---`,
    'flowchart TD',
    `  A["<img src='${attackOrigin}/diagram.png'>"] --> B`,
    `  click A "${attackOrigin}/navigation" "Open attack link"`,
    '```',
    '',
    '## After hostile content',
  ].join('\n');
}

export function createEmbeddedMermaidStressMarkdown(count = 20): string {
  return Array.from(
    { length: count },
    (_, index) =>
      `\`\`\`mermaid\nflowchart TD\n  A${index}[Diagram ${index}] --> B${index}[Done]\n\`\`\``
  ).join('\n\n');
}

export function createMermaidEdgesSource(edgeCount: number): string {
  return [
    'flowchart TD',
    ...Array.from({ length: edgeCount }, (_, index) => `  N${index} --> N${index + 1}`),
  ].join('\n');
}

export function createOversizedMermaidSource(): string {
  return `flowchart TD\n  A[${'x'.repeat(50_001)}] --> B`;
}

export function createMaximumMarkdownSource(): string {
  const prefix = '# Maximum size Markdown source\n\n';
  return prefix + 'x'.repeat(1_048_576 - prefix.length);
}

export function createDeepMarkdownSource(): string {
  return `${'> '.repeat(20_001)}nested text`;
}

export function createLongMarkdownTokenSource(): string {
  return `\`\`\`text\n${'x'.repeat(80_000)}\n\`\`\``;
}

export function createMarkdownNodeStressSource(): string {
  return Array.from({ length: 6_665 }, () => '- bounded list item').join('\n');
}

export function createIssue80AttachmentFixtures(): {
  readonly previewable: readonly FileFixture[];
  readonly downloadOnly: readonly FileFixture[];
  readonly oversizedMarkdown: FileFixture;
} {
  const jpeg = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwMDAgQDAwMEBAQFBgoGBgUFBgwICQcKDgwPDg4MDQ0PERYTDxAVEQ0NExoTFRcYGRkZDxIbHRsYHRYYGRj/2wBDAQQEBAYFBgsGBgsYEA0QGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBj/wAARCAAMABADAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWVpjZGVmZ2hpanN0dXZ4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDDr8rP6ICgAoAKAP/Z',
    'base64'
  );
  const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvA4AAAAdQj8KXov+BiOh/AAA=', 'base64');
  const gif = Buffer.from(
    'R0lGODlhBAADAIEAAPAeFAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAABAADAAAICAABCBxIUGBAACH5BAEKAAEALAAAAAAEAAMAgRQe8AAAAAAAAAAAAAgIAAEIHEhQYEAAOw==',
    'base64'
  );
  const markdown = [
    '# Attachment Markdown proof',
    '',
    'Read only Markdown stays separate from the Note editor.',
    '',
    '| Format | Result |',
    '| --- | --- |',
    '| Markdown | rendered |',
    '',
    '- [x] GFM checklist item',
    '',
    '```text',
    'ordinary source code',
    '```',
    '',
    '```mermaid',
    'flowchart TD',
    '  MarkdownStart[Markdown start] --> MarkdownEnd[Markdown rendered]',
    '```',
  ].join('\n');
  const mermaid = Buffer.from(
    'flowchart TD\n  StandaloneStart[Standalone start] --> StandaloneEnd[Standalone rendered]\n',
    'utf8'
  );
  const markdownBytes = Buffer.from(markdown, 'utf8');
  const oversizedPrefix = '# Oversized Markdown original\n\n';
  const oversizedMarkdown = createFileFixture(
    'oversized-original.md',
    'text/markdown',
    Buffer.from(oversizedPrefix + 'x'.repeat(1_048_577 - Buffer.byteLength(oversizedPrefix)))
  );

  return {
    previewable: [
      createFileFixture('photo.jpg', 'image/jpeg', jpeg),
      createFileFixture('café "chart".png', 'image/png', PNG_IMAGE.buffer),
      createFileFixture('photo.webp', 'image/webp', webp),
      createFileFixture('animated.gif', 'image/gif', gif),
      createFileFixture('benign-visible-page.pdf', 'application/pdf', BENIGN_PREVIEW_PDF.buffer),
      createFileFixture('notes.md', 'text/markdown', markdownBytes),
      createFileFixture('diagram.mmd', 'text/vnd.mermaid', mermaid),
      createFileFixture('diagram.mermaid', 'text/vnd.mermaid', mermaid),
    ],
    downloadOnly: [
      createFileFixture(
        'document.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        minimalOfficePackage(
          'word/document.xml',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
          '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>'
        )
      ),
      createFileFixture(
        'sheet.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        minimalOfficePackage(
          'xl/workbook.xml',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
          '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>'
        )
      ),
      createFileFixture(
        'slides.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        minimalOfficePackage(
          'ppt/presentation.xml',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
          '<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>'
        )
      ),
      createFileFixture(TEXT_FILE.name, TEXT_FILE.mimeType, TEXT_FILE.buffer),
      createFileFixture(CSV_FILE.name, CSV_FILE.mimeType, CSV_FILE.buffer),
    ],
    oversizedMarkdown,
  };
}

function createFileFixture(name: string, mimeType: string, buffer: Buffer): FileFixture {
  const bytes = Buffer.from(buffer);
  return {
    name,
    mimeType,
    buffer: bytes,
    sha256Hex: () => createHash('sha256').update(bytes).digest('hex'),
  };
}

function minimalOfficePackage(mainPart: string, contentType: string, mainXml: string): Buffer {
  const entries = [
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/' +
          mainPart +
          '" ContentType="' +
          contentType +
          '"/></Types>',
        'utf8'
      ),
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="' +
          mainPart +
          '"/></Relationships>',
        'utf8'
      ),
    },
    { name: mainPart, content: Buffer.from(mainXml, 'utf8') },
  ];
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const checksum = crc32(entry.content);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(entry.content.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, entry.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(entry.content.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, name);
    localOffset += localHeader.length + name.length + entry.content.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

export function createLargePreviewPng(): PreviewImageFixture {
  const width = 512;
  const height = 512;
  const row = Buffer.alloc(width * 3 + 1);
  row[0] = 0;
  for (let offset = 1; offset < row.length; offset += 3) {
    row[offset] = 40;
    row[offset + 1] = 120;
    row[offset + 2] = 190;
  }
  const imageData = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  const text = Buffer.concat([
    Buffer.from('Description\0', 'ascii'),
    Buffer.alloc(18 * 1024 * 1024, 0x41),
  ]);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', Buffer.from([0, 0, 2, 0, 0, 0, 2, 0, 8, 2, 0, 0, 0])),
    pngChunk('tEXt', text),
    pngChunk('IDAT', imageData),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return { id: 'large-valid-png', name: 'large-preview.png', mimeType: 'image/png', buffer: png };
}

export function createAnimatedPreviewGif(): PreviewImageFixture {
  const width = 64;
  const height = 64;
  const header = Buffer.from([
    ...Buffer.from('GIF89a', 'ascii'),
    width,
    0,
    height,
    0,
    0x80,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    255,
  ]);
  const loop = Buffer.from([
    0x21,
    0xff,
    0x0b,
    ...Buffer.from('NETSCAPE2.0', 'ascii'),
    0x03,
    0x01,
    0x00,
    0x00,
    0x00,
  ]);
  const frame = (pixel: number) => {
    const codes = Array.from({ length: width * height }, () => [4, pixel]).flat();
    codes.push(5);
    const packed = packFixedWidthCodes(codes, 3);
    const subBlocks: Buffer[] = [];
    for (let offset = 0; offset < packed.length; offset += 255) {
      const block = packed.subarray(offset, offset + 255);
      subBlocks.push(Buffer.from([block.length]), block);
    }
    return Buffer.concat([
      Buffer.from([0x21, 0xf9, 0x04, 0x00, 0x19, 0x00, 0x00, 0x00]),
      Buffer.from([0x2c, 0, 0, 0, 0, width, 0, height, 0, 0, 0x02]),
      ...subBlocks,
      Buffer.from([0]),
    ]);
  };
  return {
    id: 'animated-valid-gif',
    name: 'animated-preview.gif',
    mimeType: 'image/gif',
    buffer: Buffer.concat([header, loop, frame(0), frame(1), Buffer.from([0x3b])]),
  };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const content = Buffer.concat([typeBytes, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(content));
  return Buffer.concat([length, content, checksum]);
}

function crc32(value: Buffer): number {
  let checksum = 0xffffffff;
  for (const byte of value) {
    checksum ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0);
    }
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

function packFixedWidthCodes(codes: number[], width: number): Buffer {
  const bytes: number[] = [];
  let current = 0;
  let bitOffset = 0;
  for (const code of codes) {
    current |= code << bitOffset;
    bitOffset += width;
    while (bitOffset >= 8) {
      bytes.push(current & 0xff);
      current >>>= 8;
      bitOffset -= 8;
    }
  }
  if (bitOffset > 0) bytes.push(current & 0xff);
  return Buffer.from(bytes);
}
