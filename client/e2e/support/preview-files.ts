import { Buffer } from 'node:buffer';
import { deflateSync } from 'node:zlib';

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
